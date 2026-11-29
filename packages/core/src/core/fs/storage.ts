/**
 * 存储层接缝（《存储层抽离施工计划》§4.3）：引擎里只有这个模块和测试辅助模块可以导入存储包，
 * 其余代码一律从这里取契约类型、错误与环境级的存储对象。
 */

// Storage 这个名字要显式导入：只写 `export type … from` 不会在模块里留下这个名字，
// 下面用到它时就会落到 DOM 的全局 Storage（localStorage 那个）上。
import { createStorage, isStorageError, type Storage } from '@novai/storage'

export { isStorageError, StorageError } from '@novai/storage'
export type { Storage, StorageErrorCode } from '@novai/storage'
export type {
  CopyOptions,
  Directory,
  DirectoryChange,
  FileEntry,
  FileStat,
  MutationListener,
  OpenProjectOptions,
  PickDirectoryOptions,
  ProjectEntry,
  RemoveOptions,
  StorageAvailability,
  TextFile,
  WalkEntry,
  WalkOptions,
} from '@novai/storage'

/** 测试替换用的存储对象；缺省按运行环境自动选。 */
let replacement: Storage | undefined
let automatic: Storage | undefined

/** 环境级的存储对象：选目录、记住的项目、环境自检。按环境自动选出来的那份只造一次（它每次调用都现取后端）。 */
export function getStorage(): Storage {
  return replacement ?? (automatic ??= createStorage())
}

/** 测试用：换掉存储对象；传 `undefined` 恢复成按环境自动选。 */
export function setStorage(storage: Storage | undefined): void {
  replacement = storage
}

/**
 * 「找不到」的判定，全引擎只有这一份，同时认两种形态：存储层抛出的带错误码的错误，
 * 以及浏览器原生的 NotFoundError——后者是给还在直接模拟底层异常的旧测试用的，第 4 期测试迁完后删掉。
 */
export function isNotFoundError(error: unknown): boolean {
  if (isStorageError(error)) {
    return error.code === 'not-found'
  }
  return error instanceof DOMException && error.name === 'NotFoundError'
}

/** 用户在目录选择器里点了取消。 */
export function isCancelledError(error: unknown): boolean {
  return isStorageError(error) && error.code === 'cancelled'
}
