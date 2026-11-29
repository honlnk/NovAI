/**
 * `@novai/storage` 的唯一入口。
 *
 * 契约见类型文件；引擎只能经接缝模块（`core/fs/storage.ts`）导入这里的东西。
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
  WalkEntry,
  WalkOptions,
} from './types'

export { StorageError, isStorageError } from './errors'
export type { StorageErrorCode, StorageErrorOptions } from './errors'

export { createMemoryDirectory, createMemoryStorage } from './memory'
export { createStorage } from './storage'
