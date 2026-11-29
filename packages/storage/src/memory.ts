import {
  StorageError,
  isStorageError,
  isWithin,
  notFound,
  normalizePath,
  splitEntryPath,
  splitPath,
  typeMismatch,
  unsupported,
} from './errors'
import { copyEntries, createNotifier } from './shared'
import type {
  Directory,
  FileEntry,
  FileStat,
  MemoryDirectoryOptions,
  MemoryStorageOptions,
  MutationListener,
  ProjectEntry,
  Storage,
  WalkEntry,
  WalkOptions,
} from './types'

type MemoryFile = { kind: 'file'; name: string; data: Uint8Array; lastModified: number }
type MemoryDirectory = { kind: 'directory'; name: string; entries: Map<string, MemoryNode> }
type MemoryNode = MemoryFile | MemoryDirectory

/** 同一片内存存储上的目录共享的属性。 */
type Traits = { slow: boolean; accessible: boolean }

/** 目录自身在上一级里的位置；顶层目录没有。`parentAlive` 用来判断上一级还在不在。 */
type Container = { parent: MemoryDirectory; name: string; parentAlive: () => boolean }

function isDirectory(node: MemoryNode): node is MemoryDirectory {
  return node.kind === 'directory'
}

/** 逐级建出目录；路径中段是文件时报 `type-mismatch`。 */
function ensureDirectoryNode(root: MemoryDirectory, segments: string[]): MemoryDirectory {
  let current = root
  for (const [index, segment] of segments.entries()) {
    const existing = current.entries.get(segment)
    if (existing) {
      if (!isDirectory(existing)) {
        throw typeMismatch(segments.slice(0, index + 1).join('/'))
      }
      current = existing
      continue
    }
    const created: MemoryDirectory = { kind: 'directory', name: segment, entries: new Map() }
    current.entries.set(segment, created)
    current = created
  }
  return current
}

/** 取出路径上的条目：不存在返回 null；路径中段是文件报 `type-mismatch`（与浏览器一致）。 */
function resolve(root: MemoryDirectory, path: string): MemoryNode | null {
  const segments = splitEntryPath(path)
  let current: MemoryNode = root
  for (const [index, segment] of segments.entries()) {
    if (!isDirectory(current)) {
      throw typeMismatch(segments.slice(0, index).join('/'))
    }
    const next = current.entries.get(segment)
    if (!next) {
      return null
    }
    current = next
  }
  return current
}

function toEntry(node: MemoryNode): FileEntry {
  return { name: node.name, kind: node.kind }
}

function toStat(node: MemoryNode): FileStat {
  return node.kind === 'file'
    ? { name: node.name, kind: 'file', size: node.data.byteLength, lastModified: node.lastModified }
    : { name: node.name, kind: 'directory' }
}

function bind(node: MemoryDirectory, container: Container | null, traits: Traits): Directory {
  const notifier = createNotifier()
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  let selfRemoved = false

  /** 目录被删掉（自己删了自己，或被上一级删掉）之后，对它的一切动作都按不存在处理。 */
  const isAlive = () =>
    !selfRemoved
    && (container === null
      || (container.parent.entries.get(container.name) === node && container.parentAlive()))
  const requireAlive = () => {
    if (!isAlive()) {
      throw new StorageError('not-found', `目录已被删除：${node.name}`)
    }
  }

  const writeFile = async (path: string, data: Uint8Array): Promise<void> => {
    const segments = splitEntryPath(path)
    const existing = resolve(node, path)
    if (existing && isDirectory(existing)) {
      throw typeMismatch(path)
    }
    const name = segments[segments.length - 1]
    const parent = ensureDirectoryNode(node, segments.slice(0, -1))
    parent.entries.set(name, { kind: 'file', name, data, lastModified: Date.now() })
    notifier.notify({ kind: 'write', path: normalizePath(path) })
  }

  async function* iterate(from: string, options: WalkOptions): AsyncGenerator<WalkEntry> {
    for (const entry of await directory.list(from)) {
      const path = from ? `${normalizePath(from)}/${entry.name}` : entry.name
      if (entry.kind === 'directory') {
        if (options.prune?.(path, entry)) {
          continue
        }
        yield { ...entry, path }
        yield* iterate(path, options)
        continue
      }
      const file = resolve(node, path) as MemoryFile
      yield {
        ...entry,
        path,
        ...(options.withStats ? { size: file.data.byteLength, lastModified: file.lastModified } : {}),
      }
    }
  }

  const directory: Directory = {
    name: node.name,

    async list(path = '') {
      requireAlive()
      const segments = splitPath(path)
      const target = segments.length === 0 ? node : resolve(node, path)
      if (!target) {
        throw notFound(path)
      }
      if (!isDirectory(target)) {
        throw typeMismatch(path)
      }
      return [...target.entries.values()].map(toEntry)
    },

    walk(path = '', options: WalkOptions = {}) {
      requireAlive()
      return iterate(path, options)
    },

    async stat(path) {
      requireAlive()
      const segments = splitPath(path)
      if (segments.length === 0) {
        return { name: node.name, kind: 'directory' }
      }
      try {
        const target = resolve(node, path)
        return target ? toStat(target) : null
      } catch (error) {
        // 路径中段是文件：这条路径上没有条目
        if (isStorageError(error) && error.code === 'type-mismatch') {
          return null
        }
        throw error
      }
    },

    async readText(path) {
      requireAlive()
      return decoder.decode(await directory.readBytes(path))
    },

    async readBytes(path) {
      requireAlive()
      const target = resolve(node, path)
      if (!target) {
        throw notFound(path)
      }
      if (isDirectory(target)) {
        throw typeMismatch(path)
      }
      return target.data.slice()
    },

    async readTextWithStat(path) {
      requireAlive()
      const target = resolve(node, path)
      if (!target) {
        throw notFound(path)
      }
      if (isDirectory(target)) {
        throw typeMismatch(path)
      }
      return {
        name: target.name,
        kind: 'file',
        size: target.data.byteLength,
        lastModified: target.lastModified,
        text: decoder.decode(target.data),
      }
    },

    async writeText(path, content) {
      requireAlive()
      await writeFile(path, encoder.encode(content))
    },

    async writeBytes(path, data) {
      requireAlive()
      await writeFile(path, data.slice())
    },

    async appendText(path, content) {
      requireAlive()
      const existing = resolve(node, path)
      if (!existing) {
        await writeFile(path, encoder.encode(content))
        return
      }
      if (isDirectory(existing)) {
        throw typeMismatch(path)
      }
      const extra = encoder.encode(content)
      const data = new Uint8Array(existing.data.byteLength + extra.byteLength)
      data.set(existing.data)
      data.set(extra, existing.data.byteLength)
      existing.data = data
      existing.lastModified = Date.now()
      notifier.notify({ kind: 'write', path: normalizePath(path) })
    },

    async move(from, to) {
      requireAlive()
      const sourcePath = normalizePath(from)
      const targetPath = normalizePath(to)
      const source = resolve(node, from)
      if (!source) {
        throw notFound(from)
      }
      if (isWithin(targetPath, sourcePath)) {
        throw new StorageError('invalid-path', `不能把目录移到它自己里面：${from} → ${to}`)
      }
      if (isDirectory(source)) {
        await copyEntries(directory, directory, sourcePath, targetPath)
        await directory.remove(sourcePath, { recursive: true })
        return
      }
      await writeFile(targetPath, source.data)
      await directory.remove(sourcePath)
    },

    async copyFrom(source, from, to, options) {
      requireAlive()
      await copyEntries(directory, source, from, to, options)
    },

    async remove(path, options = {}) {
      requireAlive()
      const segments = splitEntryPath(path)
      const name = segments[segments.length - 1]
      const parentPath = segments.slice(0, -1).join('/')
      const parent = segments.length === 1 ? node : resolve(node, parentPath)
      if (parent && !isDirectory(parent)) {
        throw typeMismatch(parentPath)
      }
      const target = parent?.entries.get(name)
      if (!parent || !target) {
        throw notFound(path)
      }
      if (isDirectory(target) && target.entries.size > 0 && !options.recursive) {
        throw typeMismatch(path)
      }
      parent.entries.delete(name)
      notifier.notify({ kind: 'remove', path: normalizePath(path) })
    },

    async ensureDirectory(path) {
      requireAlive()
      const segments = splitPath(path)
      if (segments.length === 0) {
        return
      }
      ensureDirectoryNode(node, segments)
      notifier.notify({ kind: 'create-directory', path: normalizePath(path) })
    },

    async ensureSubdirectory(path) {
      requireAlive()
      const segments = splitEntryPath(path)
      const child = ensureDirectoryNode(node, segments)
      const parent = segments.length === 1 ? node : ensureDirectoryNode(node, segments.slice(0, -1))
      notifier.notify({ kind: 'create-directory', path: normalizePath(path) })
      return bind(child, { parent, name: child.name, parentAlive: isAlive }, traits)
    },

    async removeSelf() {
      requireAlive()
      if (!container) {
        throw unsupported('这个目录没有上一级，删不掉它自身')
      }
      container.parent.entries.delete(container.name)
      selfRemoved = true
    },

    async checkAccess() {
      requireAlive()
      return traits.accessible
    },

    async requestAccess() {
      requireAlive()
      return traits.accessible
    },

    isSlow() {
      requireAlive()
      return traits.slow
    },

    onMutation(listener: MutationListener) {
      return notifier.subscribe(listener)
    },
  }

  return directory
}

/** 测试用的目录实现：整棵树在内存里，`slow` 与 `access` 用来造慢存储和没有权限的目录。 */
export function createMemoryDirectory(options: MemoryDirectoryOptions = {}): Directory {
  const root: MemoryDirectory = {
    kind: 'directory',
    name: options.name ?? 'memory',
    entries: new Map(),
  }
  const encoder = new TextEncoder()
  for (const [path, content] of Object.entries(options.files ?? {})) {
    const segments = splitEntryPath(path)
    const name = segments[segments.length - 1]
    const parent = ensureDirectoryNode(root, segments.slice(0, -1))
    parent.entries.set(name, {
      kind: 'file',
      name,
      data: typeof content === 'string' ? encoder.encode(content) : content.slice(),
      lastModified: Date.now(),
    })
  }
  return bind(root, null, { slow: options.slow === true, accessible: options.access !== false })
}

/** 测试用的环境级实现：登记簿在内存里，选择器由调用方注入。 */
export function createMemoryStorage(options: MemoryStorageOptions = {}): Storage {
  const projects = new Map<string, { entry: ProjectEntry; directory: Directory }>()

  return {
    kind: 'memory',

    checkAvailability() {
      return { usable: true }
    },

    async pickDirectory() {
      const directory = await options.pick?.()
      if (!directory) {
        throw new StorageError('cancelled', '已取消选择目录')
      }
      return directory
    },

    async rememberProject(entry, directory) {
      projects.set(entry.key, {
        entry: { key: entry.key, projectId: entry.projectId, fields: { ...entry.fields } },
        directory,
      })
    },

    async listProjects() {
      return [...projects.values()].map((record) => ({
        key: record.entry.key,
        projectId: record.entry.projectId,
        fields: { ...record.entry.fields },
      }))
    },

    async forgetProject(key) {
      projects.delete(key)
    },

    async openProject(entry, { requestAccess }) {
      const record = projects.get(entry.key)
      if (!record) {
        return null
      }
      const granted = requestAccess
        ? await record.directory.requestAccess()
        : await record.directory.checkAccess()
      return granted ? record.directory : null
    },
  }
}
