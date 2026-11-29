/**
 * 浏览器目录句柄的替身，只给存储包自己的测试用（不从入口导出）。
 *
 * 一棵内存里的目录树，按浏览器 File System Access 的行为工作：
 * - 每次取句柄都返回新的句柄对象；被删掉的条目此后一律报「找不到」（与真实文件系统一致）
 * - 记录每次操作（取目录、取文件、列举、删除、写入流），用来断言操作序列
 * - 能造出桌面版与手机版 Chrome 两种删除行为、没有删除能力的环境、权限查询与请求的各种结果、
 *   大小写不敏感的文件系统
 * - 可以按操作类型与路径注入故障
 */

export type FakeOpType =
  | 'getDirectoryHandle'
  | 'getFileHandle'
  | 'getFile'
  | 'values'
  | 'removeEntry'
  | 'createWritable'
  | 'seek'
  | 'write'
  | 'close'
  | 'remove'
  | 'queryPermission'
  | 'requestPermission'

export type FakeOp = {
  type: FakeOpType
  /** 操作的目标路径；列目录与删除自身记的是目录句柄自己的路径。 */
  path: string
  options?: Record<string, unknown>
  /** 只有定位（seek）带：定位到的位置。 */
  position?: number
}

/**
 * 删除行为：
 * - `desktop`（默认）：一次性递归删除正常
 * - `phone`：手机版 Chrome，一次性递归删除非空目录报类型不匹配（单文件、空文件夹正常）
 * - `always-fails`：模拟竞态，一次性递归删除连已不存在的条目也报类型不匹配
 * - `none`：环境没有删除目录自身的能力
 */
export type FakeRemoveBehavior = 'desktop' | 'phone' | 'always-fails' | 'none'

type PermissionResult = PermissionState | (() => PermissionState | Promise<PermissionState>)

export type FakeBehavior = {
  remove?: FakeRemoveBehavior
  /** 个别环境：不带参数的删除自身不接受目录。 */
  plainRemoveRejectsDirectory?: boolean
  /**
   * 权限查询与请求的结果；`false` 表示环境里根本没有这两个方法；
   * 某一项省略表示没有那一个方法。默认两个都有、都已授权。
   */
  permission?: false | { query?: PermissionResult; request?: PermissionResult }
  /** 大小写不敏感的文件系统（如 macOS 的默认设置）：找条目时不分大小写。 */
  caseInsensitive?: boolean
}

/** 注入的故障：命中时抛出 `error`（同一个对象，原样抛出）。`times` 省略表示一直生效。 */
export type FakeFault = { type: FakeOpType | '*'; path?: string; error: Error; times?: number }

type FakeFileNode = { kind: 'file'; name: string; data: Uint8Array<ArrayBuffer>; lastModified: number; removed?: boolean }
type FakeDirectoryNode = {
  kind: 'directory'
  name: string
  entries: Map<string, FakeNode>
  parent: FakeDirectoryNode | null
  removed?: boolean
}
type FakeNode = FakeFileNode | FakeDirectoryNode

type FakeShared = { ops: FakeOp[]; behavior: FakeBehavior; faults: FakeFault[] }

export type FakeDirectory = FileSystemDirectoryHandle & {
  /** 根目录在内存里的节点（测试辅助函数用）。 */
  __node: FakeDirectoryNode
  /** 操作日志。 */
  __ops: FakeOp[]
  /** 注入的故障表。 */
  __faults: FakeFault[]
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function join(path: string, name: string): string {
  return path ? `${path}/${name}` : name
}

/** 记一次操作，返回它目标的路径（给故障注入对路径用）。 */
function record(shared: FakeShared, type: FakeOpType, path: string, options?: object): string {
  shared.ops.push({ type, path, ...(options ? { options: { ...options } as Record<string, unknown> } : {}) })
  return path
}

/** 命中故障表就抛出注入的错误。 */
function fail(shared: FakeShared, type: FakeOpType, path: string): void {
  const fault = shared.faults.find(
    (candidate) =>
      (candidate.type === '*' || candidate.type === type)
      && (candidate.path === undefined || candidate.path === path),
  )
  if (!fault) {
    return
  }
  if (fault.times !== undefined) {
    fault.times -= 1
    if (fault.times <= 0) {
      shared.faults.splice(shared.faults.indexOf(fault), 1)
    }
  }
  throw fault.error
}

function assertNotRemoved(node: FakeNode): void {
  if (node.removed) {
    throw new DOMException(`Not found: ${node.name}`, 'NotFoundError')
  }
}

function markRemoved(node: FakeNode): void {
  node.removed = true
  if (node.kind === 'directory') {
    for (const child of node.entries.values()) {
      markRemoved(child)
    }
  }
}

function lookup(node: FakeDirectoryNode, name: string, caseInsensitive: boolean): FakeNode | undefined {
  if (!caseInsensitive) {
    return node.entries.get(name)
  }
  const lowered = name.toLowerCase()
  for (const [key, child] of node.entries) {
    if (key.toLowerCase() === lowered) {
      return child
    }
  }
  return undefined
}

/** 与浏览器一致：删除非空目录必须带递归；手机版 Chrome 即使带了也报类型不匹配。 */
function assertRemovable(node: FakeNode, recursive: boolean, behavior: FakeBehavior): void {
  if (node.kind !== 'directory' || node.entries.size === 0) {
    return
  }
  if (!recursive) {
    throw new DOMException('Directory not empty', 'InvalidModificationError')
  }
  if (behavior.remove === 'phone' || behavior.remove === 'always-fails') {
    throw new DOMException('Type mismatch', 'TypeMismatchError')
  }
}

async function toBytes(data: FileSystemWriteChunkType): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof data === 'string') {
    return encoder.encode(data)
  }
  if (data instanceof Blob) {
    return new Uint8Array(await data.arrayBuffer())
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer as ArrayBufferLike).slice()
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data)
  }
  // 带定位参数的写入：只取数据部分（定位由 seek 单独处理）
  return data.data ? toBytes(data.data) : new Uint8Array()
}

function fileHandle(node: FakeFileNode, path: string, shared: FakeShared): FileSystemFileHandle {
  return {
    kind: 'file',
    name: node.name,
    async getFile() {
      record(shared, 'getFile', path)
      assertNotRemoved(node)
      fail(shared, 'getFile', path)
      return new File([node.data], node.name, { lastModified: node.lastModified })
    },
    async createWritable(options?: { keepExistingData?: boolean }) {
      record(shared, 'createWritable', path, options)
      assertNotRemoved(node)
      // 不保留已有数据时从空文件写起；两种情况下写入位置都在开头，追加要先定位
      let buffer = options?.keepExistingData ? node.data.slice() : new Uint8Array()
      let position = 0
      return {
        async write(data: FileSystemWriteChunkType) {
          record(shared, 'write', path)
          fail(shared, 'write', path)
          const bytes = await toBytes(data)
          const next = new Uint8Array(Math.max(buffer.length, position + bytes.length))
          next.set(buffer)
          next.set(bytes, position)
          buffer = next
          position += bytes.length
        },
        async seek(offset: number) {
          shared.ops.push({ type: 'seek', path, position: offset })
          position = offset
        },
        async close() {
          record(shared, 'close', path)
          assertNotRemoved(node)
          node.data = buffer
          node.lastModified = Date.now()
        },
      } as FileSystemWritableFileStream
    },
  } as FileSystemFileHandle
}

function directoryHandle(node: FakeDirectoryNode, path: string, shared: FakeShared): FileSystemDirectoryHandle {
  const behavior = shared.behavior
  const caseInsensitive = behavior.caseInsensitive === true
  const permission = behavior.permission === undefined
    ? { query: 'granted' as PermissionResult, request: 'granted' as PermissionResult }
    : behavior.permission

  async function resolvePermission(result: PermissionResult, type: 'queryPermission' | 'requestPermission') {
    record(shared, type, path)
    return typeof result === 'function' ? result() : result
  }

  const handle: Record<string, unknown> = {
    kind: 'directory',
    name: node.name,

    async getDirectoryHandle(name: string, options?: FileSystemGetDirectoryOptions) {
      const target = record(shared, 'getDirectoryHandle', join(path, name), options)
      assertNotRemoved(node)
      fail(shared, 'getDirectoryHandle', target)
      const current = lookup(node, name, caseInsensitive)

      if (current?.kind === 'directory') {
        return directoryHandle(current, join(path, current.name), shared)
      }
      if (current) {
        throw new DOMException(`Not a directory: ${name}`, 'TypeMismatchError')
      }
      if (!options?.create) {
        throw new DOMException(`Not found: ${name}`, 'NotFoundError')
      }

      const created: FakeDirectoryNode = { kind: 'directory', name, entries: new Map(), parent: node }
      node.entries.set(name, created)
      return directoryHandle(created, join(path, name), shared)
    },

    async getFileHandle(name: string, options?: FileSystemGetFileOptions) {
      const target = record(shared, 'getFileHandle', join(path, name), options)
      assertNotRemoved(node)
      fail(shared, 'getFileHandle', target)
      const current = lookup(node, name, caseInsensitive)

      if (current?.kind === 'file') {
        return fileHandle(current, join(path, current.name), shared)
      }
      if (current) {
        throw new DOMException(`Not a file: ${name}`, 'TypeMismatchError')
      }
      if (!options?.create) {
        throw new DOMException(`Not found: ${name}`, 'NotFoundError')
      }

      const created: FakeFileNode = { kind: 'file', name, data: new Uint8Array(), lastModified: Date.now() }
      node.entries.set(name, created)
      return fileHandle(created, join(path, name), shared)
    },

    async removeEntry(name: string, options?: { recursive?: boolean }) {
      const target = record(shared, 'removeEntry', join(path, name), options)
      assertNotRemoved(node)
      fail(shared, 'removeEntry', target)
      if (behavior.remove === 'always-fails' && options?.recursive) {
        throw new DOMException('Type mismatch', 'TypeMismatchError')
      }
      const current = lookup(node, name, caseInsensitive)
      if (!current) {
        throw new DOMException(`Not found: ${name}`, 'NotFoundError')
      }
      assertRemovable(current, options?.recursive === true, behavior)
      node.entries.delete(current.name)
      markRemoved(current)
    },

    async *values() {
      record(shared, 'values', path)
      assertNotRemoved(node)
      fail(shared, 'values', path)
      // 列举取的是调用那一刻的快照：之后才写进来的条目不在这一次的结果里
      const snapshot = [...node.entries.values()]
      for (const child of snapshot) {
        yield child.kind === 'directory'
          ? directoryHandle(child, join(path, child.name), shared)
          : fileHandle(child, join(path, child.name), shared)
      }
    },
  }

  if (behavior.remove !== 'none') {
    handle.remove = async (options?: { recursive?: boolean }) => {
      record(shared, 'remove', path, options)
      fail(shared, 'remove', path)
      if (!node.parent) {
        throw new DOMException('Cannot remove the root directory', 'InvalidModificationError')
      }
      if (behavior.remove === 'always-fails' && options?.recursive) {
        throw new DOMException('Type mismatch', 'TypeMismatchError')
      }
      if (node.removed || node.parent.entries.get(node.name) !== node) {
        throw new DOMException(`Not found: ${node.name}`, 'NotFoundError')
      }
      assertRemovable(node, options?.recursive === true, behavior)
      if (behavior.plainRemoveRejectsDirectory && !options?.recursive) {
        throw new DOMException('Not a file', 'TypeMismatchError')
      }
      node.parent.entries.delete(node.name)
      markRemoved(node)
    }
  }

  if (permission !== false) {
    const query = permission.query
    const request = permission.request
    if (query !== undefined) {
      handle.queryPermission = async () => resolvePermission(query, 'queryPermission')
    }
    if (request !== undefined) {
      handle.requestPermission = async () => resolvePermission(request, 'requestPermission')
    }
  }

  return handle as unknown as FileSystemDirectoryHandle
}

/** 造一个根目录句柄。种子文件路径里的目录自动建出。 */
export function createFakeDirectory(options: {
  name?: string
  files?: Record<string, string | Uint8Array>
  behavior?: FakeBehavior
} = {}): FakeDirectory {
  const shared: FakeShared = { ops: [], behavior: options.behavior ?? {}, faults: [] }
  const rootNode: FakeDirectoryNode = {
    kind: 'directory',
    name: options.name ?? 'novel',
    entries: new Map(),
    parent: null,
  }
  const root = directoryHandle(rootNode, '', shared) as unknown as FakeDirectory
  root.__node = rootNode
  root.__ops = shared.ops
  root.__faults = shared.faults
  for (const [path, content] of Object.entries(options.files ?? {})) {
    writeFakeFile(root, path, content)
  }
  return root
}

/**
 * 绕过目录对象直接往内存文件系统里写一个文件（模拟外部改动），路径里的目录自动建出。
 * 原样覆盖已有文件：真实文件系统按路径认句柄，此前发出去的句柄读到的也是新内容。
 */
export function writeFakeFile(
  root: FakeDirectory,
  path: string,
  content: string | Uint8Array,
  lastModified = Date.now(),
): void {
  const segments = path.split('/').filter(Boolean)
  const fileName = segments.pop()
  if (!fileName) {
    throw new Error(`Invalid file path: ${path}`)
  }

  let current = root.__node
  for (const segment of segments) {
    const existing = current.entries.get(segment)
    if (existing?.kind === 'file') {
      throw new Error(`Not a directory: ${segment}`)
    }
    if (existing) {
      current = existing
      continue
    }
    const created: FakeDirectoryNode = { kind: 'directory', name: segment, entries: new Map(), parent: current }
    current.entries.set(segment, created)
    current = created
  }

  const data = typeof content === 'string' ? encoder.encode(content) : content.slice()
  const existing = current.entries.get(fileName)
  if (existing?.kind === 'file') {
    existing.data = data
    existing.lastModified = lastModified
    return
  }
  if (existing) {
    throw new Error(`Not a file: ${fileName}`)
  }
  current.entries.set(fileName, { kind: 'file', name: fileName, data, lastModified })
}

/** 绕过目录对象删掉一个条目（模拟外部改动）：此前发出去的句柄此后读不到内容。 */
export function removeFakeEntry(root: FakeDirectory, path: string): void {
  const segments = path.split('/').filter(Boolean)
  const fileName = segments.pop()
  if (!fileName) {
    throw new Error(`Invalid path: ${path}`)
  }

  let current = root.__node
  for (const segment of segments) {
    const existing = current.entries.get(segment)
    if (existing?.kind !== 'directory') {
      throw new Error(`Not a directory: ${segment}`)
    }
    current = existing
  }
  const removed = current.entries.get(fileName)
  current.entries.delete(fileName)
  if (removed) {
    markRemoved(removed)
  }
}

/** 直接读出内存文件系统里的一个文件（断言落盘内容用）。 */
export function readFakeFile(root: FakeDirectory, path: string): string {
  let current: FakeNode = root.__node
  for (const segment of path.split('/').filter(Boolean)) {
    if (current.kind !== 'directory') {
      throw new Error(`Not a directory: ${path}`)
    }
    const next = current.entries.get(segment)
    if (!next) {
      throw new Error(`Not found: ${path}`)
    }
    current = next
  }
  if (current.kind !== 'file') {
    throw new Error(`Not a file: ${path}`)
  }
  return decoder.decode(current.data)
}
