/**
 * 存储层接缝（《存储层抽离施工计划》§4.3）：引擎里只有这个模块和测试辅助模块可以导入存储包，
 * 其余代码一律从这里取契约类型与错误。
 */

import { isStorageError } from '@novai/storage'

export { isStorageError, StorageError } from '@novai/storage'
export type { StorageErrorCode } from '@novai/storage'
export type {
  CopyOptions,
  Directory,
  DirectoryChange,
  FileEntry,
  FileStat,
  MutationListener,
  RemoveOptions,
  Storage,
  TextFile,
  WalkEntry,
  WalkOptions,
} from '@novai/storage'

/**
 * 第 1 期的过渡出口：快照里放的还是浏览器句柄，项目文件层经它们与目录对象互通
 * （同一个句柄总是换出同一个目录对象，留用的句柄、计时与改动订阅才能跨调用延续）。第 2 期删除。
 */
export { createDirectoryFromHandle, toBrowserHandle } from '@novai/storage'

/**
 * 「找不到」的判定，全引擎只有这一份，同时认两种形态：存储层抛出的带错误码的错误，
 * 以及浏览器原生的 NotFoundError——搬家期间直接模拟底层异常的测试还会给出后者。
 */
export function isNotFoundError(error: unknown): boolean {
  if (isStorageError(error)) {
    return error.code === 'not-found'
  }
  return error instanceof DOMException && error.name === 'NotFoundError'
}
