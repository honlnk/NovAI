/**
 * `@novai/storage` 的唯一入口。
 *
 * 契约见类型文件；引擎只能经接缝模块（`core/fs/storage.ts`）与测试辅助模块导入这里的东西。
 * 末尾一个是过渡出口：引擎的测试还在用自己造的假句柄，经它包成目录对象；第 4 期测试迁完后删除。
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
export { createDirectoryFromHandle } from './browser/directory'
