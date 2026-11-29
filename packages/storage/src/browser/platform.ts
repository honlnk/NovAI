import { StorageError, type StorageErrorCode } from '../errors'

/**
 * 浏览器平台的类型补充与错误转换（《存储层抽离施工计划》§4.2、§12）。
 *
 * 自带的 DOM 类型库里没有权限查询、权限请求、删除目录自身和目录选择器这几样，
 * 这里在模块内就地补上；只在存储包内部使用，不写全局声明。
 */

/** 带权限查询与请求的目录句柄。非标准成员按可选处理：用之前先判断在不在。 */
export type PermittableDirectoryHandle = FileSystemDirectoryHandle & {
  queryPermission?(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>
  requestPermission?(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>
  /** 删除这个目录自身（连同内容）。桌面版 Chrome 有，部分手机浏览器没有。 */
  remove?(options?: { recursive?: boolean }): Promise<void>
}

type DirectoryPickerOptions = {
  id?: string
  mode?: 'read' | 'readwrite'
  startIn?: string | FileSystemHandle
}

/** 带目录选择器的 `window`。 */
type PickerWindow = Window & {
  showDirectoryPicker?(options?: DirectoryPickerOptions): Promise<FileSystemDirectoryHandle>
}

/** 当前环境有没有目录选择器。 */
export function hasDirectoryPicker(): boolean {
  return typeof window !== 'undefined'
    && typeof (window as PickerWindow).showDirectoryPicker === 'function'
}

/** 弹出目录选择器；环境里没有选择器时返回 `undefined`。用户取消时平台抛 `AbortError`。 */
export function showDirectoryPicker(
  options: DirectoryPickerOptions,
): Promise<FileSystemDirectoryHandle> | undefined {
  if (!hasDirectoryPicker()) {
    return undefined
  }
  return (window as PickerWindow).showDirectoryPicker?.(options)
}

/** 浏览器平台的异常名称与它对应的错误码。 */
const CODE_BY_NAME: Record<string, StorageErrorCode> = {
  NotFoundError: 'not-found',
  AbortError: 'cancelled',
  NotAllowedError: 'permission',
  SecurityError: 'permission',
  NoModificationAllowedError: 'permission',
  NotSupportedError: 'unsupported',
  TypeMismatchError: 'type-mismatch',
  InvalidModificationError: 'type-mismatch',
}

/** 这个错误是不是浏览器平台上报出来的、存储包认识的那几种；是的话给出对应的错误码。 */
export function platformCode(error: unknown): StorageErrorCode | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined
  }
  const name = (error as { name?: unknown }).name
  return typeof name === 'string' ? CODE_BY_NAME[name] : undefined
}

/** 把认识的平台错误换成带错误码的错误（消息沿用平台的，原始错误留在 `cause` 里）；认不得的返回 `null`。 */
export function toStorageError(error: unknown): StorageError | null {
  const code = platformCode(error)
  if (code === undefined) {
    return null
  }
  const message = error instanceof Error ? error.message : String(error)
  return new StorageError(code, message, { cause: error, name: (error as { name: string }).name })
}

/** 在 `catch` 里重新抛出：认识的平台错误换成带错误码的，其余的原样抛出、不包装。 */
export function rethrow(error: unknown): never {
  throw toStorageError(error) ?? error
}
