import type { ProjectLoadReporter, TreeNode } from '../../types/project'

const ROOT_DIRECTORY_ORDER = ['chapters', 'elements', 'prompts', 'plans', '.novel']

/**
 * 慢存储的判定线：全量扫描时单次操作的平均耗时达到这个数（毫秒）就算慢存储。
 * 安卓上经系统「选择文件夹」选中的真实目录每次操作约 55–110 毫秒（Chrome 走系统文档接口），
 * 桌面本地目录与浏览器私有存储在 2 毫秒以内。
 */
export const SLOW_STORAGE_OPERATION_MS = 20

type ScanContext = {
  onProgress?: ProjectLoadReporter
  tally: { files: number; directories: number }
  /** 扫描经手的句柄与耗时记录：全量扫描时新建，补扫新出现的子目录时沿用缓存那一份 */
  sink: { handles: Map<string, FileSystemHandle>; measurement: { elapsedMs: number; operations: number } }
}

/**
 * 一个项目目录的缓存（按根目录句柄保存）。快存储上目录树每次重扫都重新读磁盘，这里只留
 * 耗时记录与变更记录作判定依据；慢存储上目录树留用，应用自己的改动只补扫受影响的目录。
 */
type ProjectTreeCache = {
  root: FileSystemDirectoryHandle
  /** 最近一次与磁盘核对（全量扫描加之后的补扫）得到的文件树 */
  tree: TreeNode[]
  /** 路径 → 句柄，来自磁盘列举或应用自己的创建 */
  handles: Map<string, FileSystemHandle>
  /** 应用写入、删除过条目、还没重新列过的目录（相对路径，根目录为空串） */
  dirtyDirectories: Set<string>
  /** 路径 → 该路径最近一次被应用改动时的变更序号 */
  mutations: Map<string, number>
  /** 最近一次全量扫描开始时的变更序号 */
  fullScanTick: number
  /** 最近一次全量扫描的单次操作平均耗时（毫秒） */
  averageOperationMs: number
}

const caches = new WeakMap<FileSystemDirectoryHandle, ProjectTreeCache>()
/** 进行中的补扫（只有慢存储上的默认重扫会补扫，全量扫描不登记） */
const inFlights = new WeakMap<FileSystemDirectoryHandle, { promise: Promise<TreeNode[]> }>()

/** 变更序号：应用每改动一个路径加一；全量扫描开始时也加一，并把当时的值记进缓存 */
let tick = 0

/** 全量扫描整个项目并存入缓存：打开、修复、新建项目后的首次读取，以及需要磁盘真相的重扫。 */
export async function scanProjectTree(
  rootHandle: FileSystemDirectoryHandle,
  onProgress?: ProjectLoadReporter,
): Promise<TreeNode[]> {
  const startedWith = new Set(caches.get(rootHandle)?.dirtyDirectories)
  // 全量扫描会撞见外部改动：所有路径的内容戳都随之变化，按内容算出的结果一律重算
  tick += 1
  const scanTick = tick
  const sink = { handles: new Map<string, FileSystemHandle>(), measurement: { elapsedMs: 0, operations: 0 } }
  const tree = await scanDirectory(rootHandle, '', { onProgress, tally: { files: 0, directories: 0 }, sink })
  const previous = caches.get(rootHandle)

  caches.set(rootHandle, {
    root: rootHandle,
    tree,
    handles: sink.handles,
    // 扫描期间发生的改动不一定进了这次结果，留给下一次补扫
    dirtyDirectories: new Set([...(previous?.dirtyDirectories ?? [])].filter((path) => !startedWith.has(path))),
    mutations: previous?.mutations ?? new Map(),
    fullScanTick: scanTick,
    averageOperationMs: sink.measurement.operations > 0 ? sink.measurement.elapsedMs / sink.measurement.operations : 0,
  })

  return tree
}

/**
 * 重扫项目目录，返回文件树的副本。
 *
 * 快存储上每次都重新读磁盘，与没有缓存时一致。慢存储上留用已有的树：应用自己的改动只补扫
 * 受影响的目录（一次列举）；外部改动要等 `fresh` 或重新打开项目才看到。
 */
export function rescanProjectTree(
  rootHandle: FileSystemDirectoryHandle,
  options: { fresh?: boolean } = {},
): Promise<TreeNode[]> {
  const cache = caches.get(rootHandle)
  const fresh = options.fresh === true
  const reuse = cache !== undefined && !fresh && isProjectStorageSlow(rootHandle)

  if (reuse) {
    const running = inFlights.get(rootHandle)
    // 进行中的补扫可能没算上这次调用之前刚完成的改动：等它结束，再按当时的状态决定
    if (running) {
      return running.promise.then(() => rescanProjectTree(rootHandle, options))
    }
    if (cache.dirtyDirectories.size === 0) {
      return Promise.resolve(cloneTree(cache.tree))
    }

    const entry = { promise: Promise.resolve([] as TreeNode[]) }
    entry.promise = patchDirtyDirectories(cache).finally(() => {
      if (inFlights.get(rootHandle) === entry) {
        inFlights.delete(rootHandle)
      }
    })
    inFlights.set(rootHandle, entry)
    return entry.promise
  }

  // 全量扫描：快存储每次都读磁盘，慢存储上要求磁盘真相时才扫。不与他人合用——
  // 先开始的扫描不保证算上这次调用之前刚完成的改动
  return scanProjectTree(rootHandle).then(cloneTree)
}

/** 应用往项目里写了一个文件：记下变更序号；它此前不在树里（新文件）时，把所在目录标为待补扫。 */
export function recordProjectWrite(rootHandle: FileSystemDirectoryHandle, path: string, handle: FileSystemFileHandle) {
  const cache = caches.get(rootHandle)
  if (!cache) return

  tick += 1
  cache.mutations.set(path, tick)
  cache.handles.set(path, handle)

  // 改写已有的文件不改变任何目录的列表
  const existing = findNode(cache.tree, path)
  if (!existing || existing.kind !== 'file') {
    cache.dirtyDirectories.add(parentDirectoryOf(path))
  }
}

/** 应用删了项目里的一个路径（文件、目录）：记下变更序号，所在目录标为待补扫，句柄一并丢弃。 */
export function recordProjectRemoval(rootHandle: FileSystemDirectoryHandle, path: string) {
  const cache = caches.get(rootHandle)
  if (!cache) return

  tick += 1
  cache.mutations.set(path, tick)
  cache.handles.delete(path)
  for (const cachedPath of [...cache.handles.keys()]) {
    if (cachedPath.startsWith(`${path}/`)) {
      cache.handles.delete(cachedPath)
    }
  }
  cache.dirtyDirectories.add(parentDirectoryOf(path))
}

/**
 * 应用在项目里新建了一个目录（不经写入接口，如技能导入）：它还不在树里时，把上一级标为待补扫——
 * 补扫时它作为新目录整棵扫出来。
 */
export function recordProjectDirectoryCreated(rootHandle: FileSystemDirectoryHandle, path: string) {
  const cache = caches.get(rootHandle)
  if (!cache) return

  const existing = findNode(cache.tree, path)
  if (!existing || existing.kind !== 'directory') {
    cache.dirtyDirectories.add(parentDirectoryOf(path))
  }
}

/** 该项目是否在慢存储上（打开或上次全量扫描时量得）。 */
export function isProjectStorageSlow(rootHandle: FileSystemDirectoryHandle): boolean {
  const cache = caches.get(rootHandle)
  return cache !== undefined && cache.averageOperationMs >= SLOW_STORAGE_OPERATION_MS
}

/**
 * 路径的内容戳：应用改过这个路径、或它之后发生过全量扫描（外部改动只在这时被发现），戳就会变。
 * 调用方据此判断手里按内容算出的结果还能不能用。
 */
export function getProjectContentStamp(rootHandle: FileSystemDirectoryHandle, path: string): number {
  const cache = caches.get(rootHandle)
  if (!cache) return 0
  return Math.max(cache.mutations.get(path) ?? 0, cache.fullScanTick)
}

/** 缓存里已有的目录句柄；快存储上不启用，照旧逐级查找。 */
export function getCachedDirectoryHandle(rootHandle: FileSystemDirectoryHandle, path: string) {
  if (!isProjectStorageSlow(rootHandle)) return undefined
  const handle = caches.get(rootHandle)?.handles.get(path)
  return handle?.kind === 'directory' ? (handle as FileSystemDirectoryHandle) : undefined
}

/** 缓存里已有的文件句柄；快存储上不启用。 */
export function getCachedFileHandle(rootHandle: FileSystemDirectoryHandle, path: string) {
  if (!isProjectStorageSlow(rootHandle)) return undefined
  const handle = caches.get(rootHandle)?.handles.get(path)
  return handle?.kind === 'file' ? (handle as FileSystemFileHandle) : undefined
}

/** 丢弃留用的句柄——它已经读不到条目（外部删除），调用方改回逐级查找。 */
export function dropCachedProjectHandle(rootHandle: FileSystemDirectoryHandle, path: string) {
  caches.get(rootHandle)?.handles.delete(path.replace(/\/+$/, ''))
}

/** 文件树的深拷贝：缓存里的树会被补扫就地改动，交出去的必须是独立副本。 */
export function cloneTree(nodes: TreeNode[]): TreeNode[] {
  return nodes.map((node) =>
    node.kind === 'directory' ? { ...node, children: cloneTree(node.children ?? []) } : { ...node },
  )
}

/* ---------- 补扫 ---------- */

async function patchDirtyDirectories(cache: ProjectTreeCache): Promise<TreeNode[]> {
  const pending = [...cache.dirtyDirectories].sort()
  cache.dirtyDirectories.clear()

  // 上一级排在前面：父目录先列，新出现的子目录随后单独列
  for (const directoryPath of pending) {
    await relistDirectory(cache, directoryPath)
  }

  // 补扫期间又有改动：接着补，直到没有新的待补目录
  if (cache.dirtyDirectories.size > 0) {
    return patchDirtyDirectories(cache)
  }
  return cloneTree(cache.tree)
}

/** 重新列一个目录并替换它在树里的直接子项。 */
async function relistDirectory(cache: ProjectTreeCache, directoryPath: string): Promise<void> {
  const node = directoryPath === '' ? null : findNode(cache.tree, directoryPath)
  if (directoryPath !== '' && node?.kind !== 'directory') {
    // 这个目录已经不在树里（比如随上一步删除一起没了）：改列它的上一级
    cache.dirtyDirectories.add(parentDirectoryOf(directoryPath))
    return
  }

  let directoryHandle: FileSystemDirectoryHandle
  let listed: FileSystemHandle[]
  try {
    directoryHandle = await resolveDirectory(cache, directoryPath)
    listed = await listEntries(directoryHandle)
  } catch {
    if (directoryPath === '') throw new Error('项目根目录无法访问')
    // 读不到这个目录（留用的句柄随外部删除失效）：把它从树里摘掉，改列上一级——
    // 目录还在就作为新目录整棵重扫，不在就此消失
    cache.handles.delete(directoryPath)
    removeFromTree(cache.tree, directoryPath)
    cache.dirtyDirectories.add(parentDirectoryOf(directoryPath))
    return
  }

  const previousChildren = node ? node.children ?? [] : cache.tree
  const nextChildren: TreeNode[] = []
  const kept = new Set<string>()

  for (const entry of listed) {
    const path = directoryPath === '' ? entry.name : `${directoryPath}/${entry.name}`
    kept.add(path)
    cache.handles.set(path, entry)

    if (!isDirectoryHandle(entry)) {
      nextChildren.push({ name: entry.name, path, kind: 'file' })
      continue
    }

    // 还在的子目录沿用缓存的子树（它自己若有改动，在待补列表里另行处理）；新出现的子目录整棵扫出来
    const existing = previousChildren.find((child) => child.path === path && child.kind === 'directory')
    nextChildren.push(
      existing ?? {
        name: entry.name,
        path,
        kind: 'directory',
        children: await scanDirectory(entry, path, {
          tally: { files: 0, directories: 0 },
          sink: { handles: cache.handles, measurement: { elapsedMs: 0, operations: 0 } },
        }),
      },
    )
  }

  // 消失的条目连同它下面的句柄一并丢弃
  for (const child of previousChildren) {
    if (kept.has(child.path)) continue
    for (const path of [...cache.handles.keys()]) {
      if (path === child.path || path.startsWith(`${child.path}/`)) {
        cache.handles.delete(path)
      }
    }
  }

  const children = sortTree(nextChildren)
  if (node) {
    node.children = children
  } else {
    cache.tree = children
  }
}

async function resolveDirectory(cache: ProjectTreeCache, path: string): Promise<FileSystemDirectoryHandle> {
  if (path === '') return cache.root

  const cached = cache.handles.get(path)
  if (cached?.kind === 'directory') return cached as FileSystemDirectoryHandle

  // 扫描之后才出现的目录没有缓存句柄，从根逐级找
  let current = cache.root
  for (const segment of path.split('/').filter(Boolean)) {
    current = await current.getDirectoryHandle(segment)
  }
  return current
}

/* ---------- 列目录 ---------- */

async function listEntries(directory: FileSystemDirectoryHandle): Promise<FileSystemHandle[]> {
  const entries: FileSystemHandle[] = []
  const iterator = directory.values()[Symbol.asyncIterator]()

  for (;;) {
    const step = await iterator.next()
    if (step.done) break
    entries.push(step.value)
  }
  return entries
}

async function scanDirectory(
  directory: FileSystemDirectoryHandle,
  parentPath: string,
  context: ScanContext,
): Promise<TreeNode[]> {
  const entries: TreeNode[] = []
  const iterator = directory.values()[Symbol.asyncIterator]()

  for (;;) {
    const startedAt = performance.now()
    const step = await iterator.next()
    context.sink.measurement.elapsedMs += performance.now() - startedAt
    context.sink.measurement.operations += 1
    if (step.done) break

    const entry = step.value
    const path = parentPath === '' ? entry.name : `${parentPath}/${entry.name}`
    context.sink.handles.set(path, entry)

    if (isDirectoryHandle(entry)) {
      context.tally.directories += 1
      context.onProgress?.({ phase: 'scan', ...context.tally, currentPath: path })
      // 文件树在这里一次性递归展开，测试页后面就只负责展示和选择。
      entries.push({
        name: entry.name,
        path,
        kind: 'directory',
        children: await scanDirectory(entry, path, context),
      })
      continue
    }

    context.tally.files += 1
    context.onProgress?.({ phase: 'scan', ...context.tally, currentPath: parentPath })
    entries.push({
      name: entry.name,
      path,
      kind: 'file',
    })
  }

  return sortTree(entries)
}

function isDirectoryHandle(entry: FileSystemHandle): entry is FileSystemDirectoryHandle {
  return entry.kind === 'directory'
}

function sortTree(entries: TreeNode[]) {
  return entries.sort((left, right) => {
    const leftRootOrder = ROOT_DIRECTORY_ORDER.indexOf(left.name)
    const rightRootOrder = ROOT_DIRECTORY_ORDER.indexOf(right.name)

    if (leftRootOrder !== -1 || rightRootOrder !== -1) {
      if (leftRootOrder === -1) {
        return 1
      }

      if (rightRootOrder === -1) {
        return -1
      }

      if (leftRootOrder !== rightRootOrder) {
        return leftRootOrder - rightRootOrder
      }
    }

    if (left.kind !== right.kind) {
      return left.kind === 'directory' ? -1 : 1
    }

    return left.name.localeCompare(right.name, 'zh-Hans-CN')
  })
}

function findNode(nodes: TreeNode[], path: string): TreeNode | null {
  for (const node of nodes) {
    if (node.path === path) return node
    if (node.kind === 'directory') {
      const hit = findNode(node.children ?? [], path)
      if (hit) return hit
    }
  }
  return null
}

/** 从树里摘掉一个节点（连同它的子树），就地修改各层的数组。 */
function removeFromTree(nodes: TreeNode[], path: string): boolean {
  const index = nodes.findIndex((node) => node.path === path)
  if (index !== -1) {
    nodes.splice(index, 1)
    return true
  }
  return nodes.some((node) => node.kind === 'directory' && removeFromTree(node.children ?? [], path))
}

function parentDirectoryOf(path: string) {
  const index = path.lastIndexOf('/')
  return index === -1 ? '' : path.slice(0, index)
}
