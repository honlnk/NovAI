/**
 * `@novai/storage` 的唯一入口。
 *
 * 契约见类型文件。引擎的源码只能经接缝模块（`core/fs/storage.ts`）导入这里的东西；
 * 引擎的测试文件直接用这里的内存实现当磁盘。把浏览器句柄包成目录对象的函数是存储包内部用的，
 * 不从这里导出。
 */

export type {
  CopyOptions,
  Directory,
  DirectoryChange,
  FileEntry,
  FileStat,
  MemoryDirectoryOptions,
  MemoryStorageOptions,
  MutationListener,
  OpenProjectOptions,
  PickDirectoryOptions,
  ProjectEntry,
  RemoveOptions,
  Storage,
  StorageAvailability,
  TextFile,
  WalkEntry,
  WalkOptions,
} from './types'

export { StorageError, isStorageError } from './errors'
export type { StorageErrorCode, StorageErrorOptions } from './errors'

export { createMemoryDirectory, createMemoryStorage } from './memory'
export { createStorage } from './storage'
