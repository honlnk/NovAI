import {
  StorageError,
  isWithin,
  notFound,
  normalizePath,
  splitEntryPath,
  splitPath,
  unsupported,
} from '../errors'
import { copyEntries, createNotifier } from '../shared'
import type {
  CopyOptions,
  Directory,
  FileEntry,
  FileStat,
  MutationListener,
  RemoveOptions,
  TextFile,
  WalkEntry,
  WalkOptions,
} from '../types'
import { rethrow, toStorageError, type PermittableDirectoryHandle } from './platform'

/**
 * 慢存储的判定线：列举目录时单步的平均耗时（毫秒）达到它就算慢存储。
 * 安卓上经系统「选择文件夹」选中的真实目录每次操作约 55–110 毫秒（Chrome 走系统文档接口），
 * 桌面本地目录与浏览器私有存储在 2 毫秒以内。
 */
const SLOW_STORAGE_OPERATION_MS = 20

/** 快慢判定取最近多少步的平均。 */
const TIMING_SAMPLES = 256

type PlatformDirectory = PermittableDirectoryHandle
type PlatformFile = FileSystemFileHandle

/** 句柄 → 目录对象。同一个句柄总是得到同一个对象，留用的句柄、计时与订阅才能跨调用延续。 */
const bound = new WeakMap<FileSystemDirectoryHandle, Directory>()

/** 目录对象 → 它背后的句柄，只给过渡出口 `toBrowserHandle` 用。 */
const roots = new WeakMap<Directory, FileSystemDirectoryHandle>()

/**
 * 把一个浏览器目录句柄包成目录对象。同一个句柄得到的是同一个对象。
 * 引擎在第 1 期经接缝模块调用它；第 2 期起只有存储包内部（选择器、登记簿）经手句柄。
 */
export function createDirectoryFromHandle(handle: FileSystemDirectoryHandle): Directory {
  let directory = bound.get(handle)
  if (!directory) {
    directory = bindDirectory(handle as PlatformDirectory)
    bound.set(handle, directory)
    roots.set(directory, handle)
  }
  return directory
}

/**
 * 过渡出口（只在第 1 期存在）：取回目录对象背后的浏览器句柄。
 * 第 1 期的项目快照里放的还是句柄，项目根是从目录对象得来的，项目文件层要用它交进快照。
 */
export function toBrowserHandle(directory: Directory): FileSystemDirectoryHandle {
  const handle = roots.get(directory)
  if (!handle) {
    throw unsupported('这个目录对象不是浏览器后端的，取不出浏览器句柄')
  }
  return handle
}

function fileStat(file: File): FileStat {
  return { name: file.name, kind: 'file', size: file.size, lastModified: file.lastModified }
}

function bindDirectory(root: PlatformDirectory): Directory {
  /** 留用的句柄（路径 → 句柄）。来源：目录列举、慢存储上从根逐级找到的句柄、建目录时经过的每一级。 */
  const retained = new Map<string, FileSystemHandle>()
  /** 最近若干步列举的耗时，以及它们的和（判定快慢用）。 */
  const samples: number[] = []
  let sampleSum = 0
  const notifier = createNotifier()
  let selfRemoved = false

  const requireAlive = () => {
    if (selfRemoved) {
      throw new StorageError('not-found', `目录已被删除：${root.name}`)
    }
  }

  const isSlow = () => samples.length > 0 && sampleSum / samples.length >= SLOW_STORAGE_OPERATION_MS

  /** 丢弃留用的句柄：这个路径连同它下面的全部。 */
  const forget = (path: string) => {
    retained.delete(path)
    for (const key of retained.keys()) {
      if (key.startsWith(`${path}/`)) {
        retained.delete(key)
      }
    }
  }

  /** 从根逐级找目录。`create` 为真时缺哪级建哪级，并把经过的目录句柄记下来。 */
  async function walkToDirectory(segments: string[], create: boolean): Promise<PlatformDirectory> {
    let current = root
    let path = ''
    for (const segment of segments) {
      path = path ? `${path}/${segment}` : segment
      try {
        current = (await current.getDirectoryHandle(segment, create ? { create: true } : undefined)) as PlatformDirectory
      } catch (error) {
        rethrow(error)
      }
      if (create) {
        retained.set(path, current)
      }
    }
    return current
  }

  /** 按路径做文件动作之前，先拿到它所在的目录：慢存储上有留用的目录句柄就直接用，其余情况从根逐级找。 */
  async function parentForFileOp(parentSegments: string[]): Promise<PlatformDirectory> {
    const parentPath = parentSegments.join('/')
    if (parentSegments.length === 0) {
      return root
    }
    if (isSlow()) {
      const cached = retained.get(parentPath)
      if (cached?.kind === 'directory') {
        return cached as PlatformDirectory
      }
    }
    const found = await walkToDirectory(parentSegments, false)
    if (isSlow()) {
      retained.set(parentPath, found)
    }
    return found
  }

  /**
   * 取出文件对象。慢存储上先用留用的文件句柄；它读不到文件（外部删除后重建）时丢弃它，
   * 这一次就从根逐级找。快存储上照旧逐级查找。
   */
  async function openFile(segments: string[]): Promise<File> {
    const path = segments.join('/')
    if (isSlow()) {
      const cached = retained.get(path)
      if (cached?.kind === 'file') {
        try {
          return await (cached as PlatformFile).getFile()
        } catch (error) {
          const failure = toStorageError(error)
          if (!failure || failure.code !== 'not-found') {
            rethrow(error)
          }
          forget(path)
        }
      }
    }

    const parent = await walkToDirectory(segments.slice(0, -1), false)
    let fileHandle: PlatformFile
    try {
      fileHandle = (await parent.getFileHandle(segments[segments.length - 1])) as PlatformFile
    } catch (error) {
      rethrow(error)
    }
    if (isSlow()) {
      retained.set(path, fileHandle)
    }
    try {
      return await fileHandle.getFile()
    } catch (error) {
      rethrow(error)
    }
  }

  /** 取写入用的文件句柄，父目录缺哪级建哪级。慢存储上有留用的父目录句柄就直接用。 */
  async function writableHandle(segments: string[]): Promise<PlatformFile> {
    const name = segments[segments.length - 1]
    const parentSegments = segments.slice(0, -1)
    const parentPath = parentSegments.join('/')

    if (isSlow() && parentSegments.length > 0) {
      const cached = retained.get(parentPath)
      if (cached?.kind === 'directory') {
        try {
          return (await (cached as PlatformDirectory).getFileHandle(name, { create: true })) as PlatformFile
        } catch (error) {
          const failure = toStorageError(error)
          if (!failure || failure.code !== 'not-found') {
            rethrow(error)
          }
          // 留用的目录句柄已经读不到条目（目录被外部删掉）：丢弃它，从根逐级建
          forget(parentPath)
        }
      }
    }

    const parent = await walkToDirectory(parentSegments, true)
    try {
      return (await parent.getFileHandle(name, { create: true })) as PlatformFile
    } catch (error) {
      rethrow(error)
    }
  }

  /** 逐个取出一个目录句柄下的条目句柄。直接对这个句柄列举，不经过留用。 */
  async function listHandles(directory: PlatformDirectory, timed: boolean): Promise<FileSystemHandle[]> {
    const handles: FileSystemHandle[] = []
    // 个别环境的 `values()` 给的是同步可迭代对象，两种都接
    const iterable = directory.values() as unknown as AsyncIterable<FileSystemHandle> & Iterable<FileSystemHandle>
    const factory = iterable[Symbol.asyncIterator] ?? iterable[Symbol.iterator]
    const iterator = factory.call(iterable)

    for (;;) {
      const startedAt = timed ? performance.now() : 0
      let step: IteratorResult<FileSystemHandle>
      try {
        step = await iterator.next()
      } catch (error) {
        rethrow(error)
      }
      if (timed) {
        // 量的是单步，不是整个目录：条目多的目录不会把快存储误判成慢的
        recordStep(performance.now() - startedAt)
      }
      if (step.done) {
        break
      }
      handles.push(step.value)
    }
    return handles
  }

  /** 给列举的每一步计时：只保留最近的一段，持续取平均。 */
  function recordStep(elapsedMs: number) {
    if (samples.length === TIMING_SAMPLES) {
      sampleSum -= samples.shift() as number
    }
    samples.push(elapsedMs)
    sampleSum += elapsedMs
  }

  /** 列目录要先拿到目标目录的句柄：留用着就直接用（不分快慢），没有才从根逐级找。 */
  async function directoryForListing(segments: string[], path: string): Promise<PlatformDirectory> {
    if (segments.length === 0) {
      return root
    }
    const cached = retained.get(path)
    if (cached?.kind === 'directory') {
      return cached as PlatformDirectory
    }
    const found = await walkToDirectory(segments, false)
    retained.set(path, found)
    return found
  }

  /** 路径不是文件时再看它是不是目录；不是就返回 `null`。 */
  async function statDirectory(parent: PlatformDirectory, name: string, path: string): Promise<FileStat | null> {
    let directory: PlatformDirectory
    try {
      directory = (await parent.getDirectoryHandle(name)) as PlatformDirectory
    } catch (error) {
      const failure = toStorageError(error)
      if (failure && (failure.code === 'not-found' || failure.code === 'type-mismatch')) {
        forget(path)
        return null
      }
      rethrow(error)
    }
    retained.set(path, directory)
    return { name: directory.name, kind: 'directory' }
  }

  async function* iterate(from: string, options: WalkOptions): AsyncGenerator<WalkEntry> {
    const base = normalizePath(from)
    for (const entry of await directory.list(base)) {
      const path = base ? `${base}/${entry.name}` : entry.name
      if (entry.kind === 'directory') {
        if (options.prune?.(path, entry)) {
          continue
        }
        yield { ...entry, path }
        yield* iterate(path, options)
        continue
      }
      if (!options.withStats) {
        yield { ...entry, path }
        continue
      }
      const file = await openFile(path.split('/'))
      yield { ...entry, path, size: file.size, lastModified: file.lastModified }
    }
  }

  async function list(path: string): Promise<FileEntry[]> {
    requireAlive()
    const segments = splitPath(path)
    const target = segments.join('/')

    let handles: FileSystemHandle[]
    try {
      handles = await listHandles(await directoryForListing(segments, target), true)
    } catch (error) {
      // 留用的句柄已经读不到条目（外部删除）：丢弃它。这一次按不存在处理，下一次从根重新找
      if (toStorageError(error)?.code === 'not-found') {
        forget(target)
      }
      rethrow(error)
    }

    const seen = new Set<string>()
    const entries: FileEntry[] = []
    for (const handle of handles) {
      const entryPath = target ? `${target}/${handle.name}` : handle.name
      seen.add(entryPath)
      retained.set(entryPath, handle)
      entries.push({ name: handle.name, kind: handle.kind })
    }

    // 这一次没列到的直接子项已经不在了：连同它下面的句柄一起丢弃
    for (const key of [...retained.keys()]) {
      if (target !== '' && !key.startsWith(`${target}/`)) {
        continue
      }
      const rest = target === '' ? key : key.slice(target.length + 1)
      if (!rest.includes('/') && !seen.has(key)) {
        forget(key)
      }
    }

    return entries
  }

  async function stat(path: string): Promise<FileStat | null> {
    requireAlive()
    const segments = splitPath(path)
    const target = segments.join('/')

    if (segments.length === 0) {
      return { name: root.name, kind: 'directory' }
    }
    const name = segments[segments.length - 1]

    // 列举时记下的文件句柄就在手里：读一次文件对象拿大小与时间，不分快慢——都是一次操作，
    // 比从根逐级找便宜（遍历类调用方逐个文件问状态，总操作数与搬家前持平）
    let fromRoot = false
    const cached = retained.get(target)
    if (cached?.kind === 'file') {
      try {
        return fileStat(await (cached as PlatformFile).getFile())
      } catch (error) {
        const failure = toStorageError(error)
        if (failure && failure.code !== 'not-found') {
          throw failure
        }
        // 读不出文件对象（个别测试里的假句柄没有这一步）：按文件报，不带大小与时间
        if (!failure) {
          return { name: cached.name, kind: 'file' }
        }
        forget(target)
        fromRoot = true
      }
    } else if (cached?.kind === 'directory' && isSlow()) {
      // 慢存储上留用着这个路径的目录句柄：直接采信（快存储上目录照旧逐级确认）
      return { name: cached.name, kind: 'directory' }
    }

    const parentSegments = segments.slice(0, -1)
    let parent: PlatformDirectory
    try {
      parent = fromRoot
        ? await walkToDirectory(parentSegments, false)
        : await parentForFileOp(parentSegments)
    } catch (error) {
      // 它所在的目录不存在，或者路径中段是文件：这条路径上没有条目
      const failure = toStorageError(error)
      if (failure && (failure.code === 'not-found' || failure.code === 'type-mismatch')) {
        return null
      }
      rethrow(error)
    }

    let fileHandle: PlatformFile
    try {
      fileHandle = (await parent.getFileHandle(name)) as PlatformFile
    } catch (error) {
      const failure = toStorageError(error)
      // 不是文件：再看是不是目录。其余错误原样上抛
      if (!failure || (failure.code !== 'not-found' && failure.code !== 'type-mismatch')) {
        rethrow(error)
      }
      return statDirectory(parent, name, target)
    }

    try {
      const file = await fileHandle.getFile()
      if (isSlow()) {
        retained.set(target, fileHandle)
      }
      return fileStat(file)
    } catch (error) {
      const failure = toStorageError(error)
      // 文件句柄拿到了、只是读不出文件对象（个别测试里的假句柄没有这一步）：按文件报，不带大小与时间
      if (!failure) {
        return { name: fileHandle.name, kind: 'file' }
      }
      if (failure.code !== 'not-found') {
        throw failure
      }
      forget(target)
      return statDirectory(parent, name, target)
    }
  }

  async function writeFile(target: string, segments: string[], data: string | Uint8Array): Promise<void> {
    const fileHandle = await writableHandle(segments)
    retained.set(target, fileHandle)
    try {
      const writable = await fileHandle.createWritable()
      // 复制一份：写入流只接受独占的字节缓冲
      await writable.write(typeof data === 'string' ? data : data.slice())
      await writable.close()
    } catch (error) {
      rethrow(error)
    }
    notifier.notify({ kind: 'write', path: target })
  }

  /** 删除父目录下的一个条目。要求递归时，一次性递归删除失败就回退为逐项清空再删。 */
  async function removeChild(parent: PlatformDirectory, name: string, options: RemoveOptions): Promise<void> {
    try {
      await parent.removeEntry(name, options.recursive ? { recursive: true } : undefined)
    } catch (error) {
      const failure = toStorageError(error)
      if (!failure || failure.code === 'not-found' || !options.recursive) {
        rethrow(error)
      }
      // 一次性递归删除失败、又不是「不存在」（手机版 Chrome 对非空目录报类型不匹配）：回退为逐项清空再删
      let child: PlatformDirectory
      try {
        child = (await parent.getDirectoryHandle(name)) as PlatformDirectory
      } catch (childError) {
        rethrow(childError)
      }
      await clearDirectory(child)
      try {
        await parent.removeEntry(name)
      } catch (finalError) {
        rethrow(finalError)
      }
    }
  }

  /** 逐项清空一个目录（先列完再逐个删：边遍历边删会漏项或报错）。 */
  async function clearDirectory(directory: PlatformDirectory): Promise<void> {
    const children = await listHandles(directory, false)
    for (const child of children) {
      if (child.kind === 'directory') {
        await clearDirectory(child as PlatformDirectory)
      }
      try {
        await directory.removeEntry(child.name)
      } catch (error) {
        rethrow(error)
      }
    }
  }

  const directory: Directory = {
    get name(): string {
      return root.name
    },

    list(path = '') {
      return list(path)
    },

    walk(path = '', options: WalkOptions = {}) {
      // 异步生成器要等开始迭代才执行：路径检查与「目录已被删除」都在那时进行
      return iterate(path, options)
    },

    stat(path) {
      return stat(path)
    },

    async readText(path) {
      requireAlive()
      return (await openFile(splitEntryPath(path))).text()
    },

    async readBytes(path) {
      requireAlive()
      return new Uint8Array(await (await openFile(splitEntryPath(path))).arrayBuffer())
    },

    async readTextWithStat(path): Promise<TextFile> {
      requireAlive()
      const file = await openFile(splitEntryPath(path))
      return { ...fileStat(file), text: await file.text() }
    },

    async writeText(path, content) {
      requireAlive()
      const segments = splitEntryPath(path)
      await writeFile(segments.join('/'), segments, content)
    },

    async writeBytes(path, data) {
      requireAlive()
      const segments = splitEntryPath(path)
      await writeFile(segments.join('/'), segments, data)
    },

    async appendText(path, content) {
      requireAlive()
      const segments = splitEntryPath(path)
      const target = segments.join('/')
      const fileHandle = await writableHandle(segments)
      retained.set(target, fileHandle)
      try {
        // 保留已有数据、定位到文件末尾再写：不读出整文件再写回
        const file = await fileHandle.getFile()
        const writable = await fileHandle.createWritable({ keepExistingData: true })
        await writable.seek(file.size)
        await writable.write(content)
        await writable.close()
      } catch (error) {
        rethrow(error)
      }
      notifier.notify({ kind: 'write', path: target })
    },

    async move(from, to) {
      requireAlive()
      const sourceSegments = splitEntryPath(from)
      const sourcePath = sourceSegments.join('/')
      const targetSegments = splitEntryPath(to)
      const targetPath = targetSegments.join('/')

      // 移到自己里面：什么都不动
      if (isWithin(targetPath, sourcePath)) {
        throw new StorageError('invalid-path', `不能把目录移到它自己里面：${from} → ${to}`)
      }

      const source = await directory.stat(sourcePath)
      if (!source) {
        throw notFound(sourcePath)
      }

      // 不用浏览器原生的移动能力（手机上不可靠）：先写出新文件、再删旧文件
      if (source.kind === 'file') {
        await writeFile(targetPath, targetSegments, await directory.readBytes(sourcePath))
        await directory.remove(sourcePath)
        return
      }

      await copyEntries(directory, directory, sourcePath, targetPath)
      await directory.remove(sourcePath, { recursive: true })
    },

    async copyFrom(source, from, to, options) {
      requireAlive()
      await copyEntries(directory, source, from, to, options)
    },

    async remove(path, options: RemoveOptions = {}) {
      requireAlive()
      const segments = splitEntryPath(path)
      const target = segments.join('/')
      const parent = await parentForFileOp(segments.slice(0, -1))
      try {
        await removeChild(parent, segments[segments.length - 1], options)
      } catch (error) {
        if (toStorageError(error)?.code === 'not-found') {
          forget(target)
        }
        rethrow(error)
      }
      forget(target)
      notifier.notify({ kind: 'remove', path: target })
    },

    async ensureDirectory(path) {
      requireAlive()
      const segments = splitPath(path)
      if (segments.length === 0) {
        return
      }
      await walkToDirectory(segments, true)
      notifier.notify({ kind: 'create-directory', path: segments.join('/') })
    },

    async ensureSubdirectory(path) {
      requireAlive()
      const target = splitEntryPath(path).join('/')
      await directory.ensureDirectory(target)
      return createDirectoryFromHandle(retained.get(target) as PlatformDirectory)
    },

    async removeSelf() {
      requireAlive()
      const remove = root.remove?.bind(root)
      if (!remove) {
        throw unsupported('当前环境不支持删除目录自身')
      }
      try {
        await remove({ recursive: true })
      } catch (error) {
        const failure = toStorageError(error)
        if (!failure || failure.code === 'not-found') {
          rethrow(error)
        }
        // 一次性递归删除失败、又不是「不存在」（手机版 Chrome 对非空目录报类型不匹配）：先逐项清空，再删自身
        await clearDirectory(root)
        try {
          await remove()
        } catch {
          // 目录已清空，个别环境的 `remove()` 不接受目录：再试一次递归删除
          await remove({ recursive: true })
        }
      }
      selfRemoved = true
    },

    async checkAccess() {
      requireAlive()
      // 查询抛异常按未授权处理：手机浏览器冷启动后没有用户点击时会被直接拒绝，这不是真实失败
      if (typeof root.queryPermission !== 'function') {
        return false
      }
      return (await root.queryPermission({ mode: 'readwrite' }).catch(() => null)) === 'granted'
    },

    async requestAccess() {
      requireAlive()
      if (await directory.checkAccess()) {
        return true
      }
      if (typeof root.requestPermission !== 'function') {
        return false
      }
      return (await root.requestPermission({ mode: 'readwrite' }).catch(() => null)) === 'granted'
    },

    isSlow() {
      requireAlive()
      return isSlow()
    },

    onMutation(listener: MutationListener) {
      return notifier.subscribe(listener)
    },
  }

  return directory
}
