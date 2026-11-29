/**
 * 存储层契约（《存储层抽离施工计划》§4.1）。
 *
 * 上层拿到的是「已绑定的目录对象」，只用相对路径对它发动作，不再接触浏览器句柄。
 * 这里的类型不含任何平台类型：浏览器后端与内存实现各自实现同一套接口。
 */

/** 目录下的一个条目。 */
export type FileEntry = { name: string; kind: 'file' | 'directory' }

/** 路径状态。`name` 是磁盘上的真实文件名，供「大小写精确」这类规则使用。 */
export type FileStat = {
  name: string
  kind: 'file' | 'directory'
  size?: number
  lastModified?: number
}

/**
 * 读出来的一个文本文件：内容加上文件的状态。大小与修改时间必有——
 * 引擎的读后写校验靠它们判断「读过的文件有没有被改过」。
 */
export type TextFile = {
  name: string
  kind: 'file'
  size: number
  lastModified: number
  text: string
}

export type WalkEntry = FileEntry & {
  /** 相对目录对象根的路径。 */
  path: string
  size?: number
  lastModified?: number
}

export type WalkOptions = {
  /** 为 true 时文件条目带大小与修改时间。 */
  withStats?: boolean
  /** 对目录条目调用；返回 true 则这个目录连同它的内容都不出现。 */
  prune?: (path: string, entry: FileEntry) => boolean
}

export type CopyOptions = {
  /** 对来源里的每个条目调用（路径相对来源目录的根）；返回 true 则跳过。 */
  skip?: (path: string, entry: FileEntry) => boolean
}

export type RemoveOptions = {
  /** 删除非空目录必须带上。 */
  recursive?: boolean
}

/**
 * 经目录对象做出的改动。每个动作成功完成后同步发出一次，失败不发。
 * 路径相对发出通知的目录对象的根。
 */
export type DirectoryChange =
  | { kind: 'write'; path: string } // 写入、追加、移动或复制出一个文件
  | { kind: 'remove'; path: string } // 删掉一个文件，或一个目录连同它的内容
  | { kind: 'create-directory'; path: string } // 确保目录、移动或复制出一个目录

export type MutationListener = (change: DirectoryChange) => void

/**
 * 一个已绑定的目录：项目根，或技能导入的外部来源。
 *
 * 路径约定（§4.2）：按 `/` 切分并忽略空段；含 `..` 或是绝对路径报 `invalid-path`。
 * 除 `list`、`walk`、`ensureDirectory`、`ensureSubdirectory` 可以用空路径指目录自身外，
 * 其余动作的路径不能为空。
 */
export interface Directory {
  readonly name: string
  /** 不递归；目录不存在抛 `not-found`；顺序不保证。 */
  list(path?: string): Promise<FileEntry[]>
  /** 懒遍历；起始目录不存在时在开始迭代后抛 `not-found`。 */
  walk(path?: string, options?: WalkOptions): AsyncIterable<WalkEntry>
  /** 不存在返回 `null`。 */
  stat(path: string): Promise<FileStat | null>
  readText(path: string): Promise<string>
  readBytes(path: string): Promise<Uint8Array>
  /** 读文本并带回文件的状态，只读一次磁盘（`stat` 加 `readText` 要读两次）。 */
  readTextWithStat(path: string): Promise<TextFile>
  /** 自动创建父目录。 */
  writeText(path: string, content: string): Promise<void>
  writeBytes(path: string, data: Uint8Array): Promise<void>
  /** 文件不存在则创建。 */
  appendText(path: string, content: string): Promise<void>
  /** 先写出目标、再删来源。目标已存在则覆盖。 */
  move(from: string, to: string): Promise<void>
  /** 复制一个文件或整棵子目录。目标目录已存在则并入。 */
  copyFrom(source: Directory, from: string, to: string, options?: CopyOptions): Promise<void>
  /** 删除文件，或删除目录（非空目录必须带 `recursive`）。 */
  remove(path: string, options?: RemoveOptions): Promise<void>
  /** 确保目录存在。目录已存在时不算失败，照常发「建目录」通知。 */
  ensureDirectory(path: string): Promise<void>
  /** 确保子目录存在，并返回绑定在它上面的目录对象。 */
  ensureSubdirectory(path: string): Promise<Directory>
  /** 删除整个目录（含自身）。不发通知。 */
  removeSelf(): Promise<void>
  /** 只查询，不弹框。 */
  checkAccess(): Promise<boolean>
  /** 需要用户点击；被拒或异常都返回 false。 */
  requestAccess(): Promise<boolean>
  /** 这片存储慢不慢；怎么判在存储包里（§4.5）。 */
  isSlow(): boolean
  /** 订阅改动通知，返回取消订阅的函数。通知只发给做出这次改动的目录对象的订阅者。 */
  onMutation(listener: MutationListener): () => void
}

/** 登记簿里的一条记录。`key` 与 `fields` 由调用方定义、原样存取，存储包不解释。 */
export type ProjectEntry = {
  key: string
  projectId: string
  fields: Record<string, unknown>
}

export type StorageAvailability = { usable: true } | { usable: false; reason: 'unsupported' }

export type PickDirectoryOptions = {
  mode?: 'read' | 'readwrite'
}

export type OpenProjectOptions = {
  /** 为 false 时只查询权限；为 true 时没有权限就向用户请求。 */
  requestAccess: boolean
}

/** 环境级：选目录、记住的项目、环境自检。 */
export interface Storage {
  readonly kind: string
  checkAvailability(): StorageAvailability
  /** 用户取消抛 `cancelled`。 */
  pickDirectory(options?: PickDirectoryOptions): Promise<Directory>
  /** 按记录里的 `key` 存入或覆盖。 */
  rememberProject(entry: ProjectEntry, directory: Directory): Promise<void>
  listProjects(): Promise<ProjectEntry[]>
  forgetProject(key: string): Promise<void>
  /** `null` 表示没有权限（或记录已不存在）。 */
  openProject(entry: ProjectEntry, options: OpenProjectOptions): Promise<Directory | null>
}

export type MemoryDirectoryOptions = {
  name?: string
  /** 种子文件：路径到内容。路径里的目录自动建出。 */
  files?: Record<string, string | Uint8Array>
  /** 用来在测试里造慢存储。 */
  slow?: boolean
  /** 默认可访问；设为 false 用来在测试里造没有权限的目录。 */
  access?: boolean
}

export type MemoryStorageOptions = {
  /** 选择器的替身；不提供时选择器一律视为用户取消。 */
  pick?: () => Directory | Promise<Directory>
}
