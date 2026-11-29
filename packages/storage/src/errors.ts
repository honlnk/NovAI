/**
 * 错误约定（§4.2）：存储包只抛一种带错误码的错误。
 *
 * - `not-found`：文件或目录不存在
 * - `cancelled`：用户在目录选择器里点了取消
 * - `permission`：没有权限，或浏览器拒绝操作
 * - `unsupported`：当前环境不支持这个操作
 * - `type-mismatch`：路径类型不对，例如把目录当文件读、删除非空目录却没要求递归
 * - `invalid-path`：路径含 `..`、是绝对路径，或不满足该动作对路径的要求
 * - `unknown`：其它来自底层的错误，原始错误保留在 `cause` 里
 */

export type StorageErrorCode =
  | 'not-found'
  | 'cancelled'
  | 'permission'
  | 'unsupported'
  | 'type-mismatch'
  | 'invalid-path'
  | 'unknown'

/** 各错误码在浏览器平台上对应的异常名称。 */
const PLATFORM_NAMES: Partial<Record<StorageErrorCode, string>> = {
  'not-found': 'NotFoundError',
  cancelled: 'AbortError',
  permission: 'NotAllowedError',
  unsupported: 'NotSupportedError',
  'type-mismatch': 'TypeMismatchError',
}

export type StorageErrorOptions = {
  cause?: unknown
  /** 由平台错误转换而来时填它的名称。 */
  name?: string
}

/**
 * 存储包唯一向外抛的错误。
 *
 * `name` 沿用底层平台错误的名称（没有对应的平台名称时是 `StorageError`），
 * 这样按名称判断的旧代码与日志检索在搬家期间不断档；新代码一律按 `code` 判断。
 */
export class StorageError extends Error {
  readonly code: StorageErrorCode
  readonly cause?: unknown

  constructor(code: StorageErrorCode, message: string, options: StorageErrorOptions = {}) {
    super(message)
    this.name = options.name ?? PLATFORM_NAMES[code] ?? 'StorageError'
    this.code = code
    if ('cause' in options) {
      this.cause = options.cause
    }
  }
}

export function isStorageError(error: unknown): error is StorageError {
  return error instanceof StorageError
}

/** 找不到（给各实现共用，文案一致）。 */
export function notFound(path: string): StorageError {
  return new StorageError('not-found', `文件或目录不存在：${path || '（目录自身）'}`)
}

/** `path` 是否落在 `ancestor` 之下（含相等）；`ancestor` 为空串时恒为 true。 */
export function isWithin(path: string, ancestor: string): boolean {
  return ancestor === '' || path === ancestor || path.startsWith(`${ancestor}/`)
}

export function typeMismatch(path: string): StorageError {
  return new StorageError('type-mismatch', `路径类型不对：${path}`)
}

export function invalidPath(path: unknown): StorageError {
  return new StorageError(
    'invalid-path',
    `路径不合法（需要是目录内的相对路径，不能含 .. 或以 / 开头）：${String(path)}`,
  )
}

export function unsupported(message: string): StorageError {
  return new StorageError('unsupported', message)
}

/**
 * 把相对路径切成段：按 `/` 切，忽略空段与 `.`。
 * 含 `..`、以 `/` 开头或不是字符串都报 `invalid-path`。
 */
export function splitPath(path: string): string[] {
  if (typeof path !== 'string' || path.startsWith('/')) {
    throw invalidPath(path)
  }
  const segments: string[] = []
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') {
      continue
    }
    if (segment === '..') {
      throw invalidPath(path)
    }
    segments.push(segment)
  }
  return segments
}

/** 同 `splitPath`，但路径不能为空（指不到任何条目的动作用它）。 */
export function splitEntryPath(path: string): string[] {
  const segments = splitPath(path)
  if (segments.length === 0) {
    throw invalidPath(path)
  }
  return segments
}

export function joinPath(parent: string, name: string): string {
  const base = splitPath(parent).join('/')
  return base ? `${base}/${name}` : name
}

/** 把路径规范成 `/` 连接的形式（去掉空段与 `.` 段）。 */
export function normalizePath(path: string): string {
  return splitPath(path).join('/')
}
