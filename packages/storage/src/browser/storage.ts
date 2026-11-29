import { unsupported } from '../errors'
import type {
  Directory,
  OpenProjectOptions,
  PickDirectoryOptions,
  ProjectEntry,
  Storage,
  StorageAvailability,
} from '../types'
import { createDirectoryFromHandle } from './directory'
import { hasDirectoryPicker, rethrow, showDirectoryPicker } from './platform'

/**
 * 浏览器后端的环境级对象：目录选择器，以及最近项目登记簿。
 * 环境里没有目录选择器时自检报不支持，由 `createStorage()` 跳过它。
 */
export function createBrowserStorage(): Storage {
  return {
    kind: 'browser',

    checkAvailability(): StorageAvailability {
      return hasDirectoryPicker() ? { usable: true } : { usable: false, reason: 'unsupported' }
    },

    async pickDirectory(options: PickDirectoryOptions = {}) {
      const picker = showDirectoryPicker({ mode: options.mode ?? 'readwrite' })
      if (!picker) {
        throw unsupported('当前环境不支持访问本地目录')
      }
      let handle: FileSystemDirectoryHandle
      try {
        handle = await picker
      } catch (error) {
        // 用户取消时平台抛 AbortError，转成 cancelled
        rethrow(error)
      }
      return createDirectoryFromHandle(handle)
    },

    // 登记簿在第 2 期从引擎的最近项目模块迁入；在那之前这几个动作不可用，引擎也还不调用它们
    async rememberProject(_entry: ProjectEntry, _directory: Directory): Promise<void> {
      throw unsupported('最近项目登记簿还没有接入存储包')
    },

    async listProjects(): Promise<ProjectEntry[]> {
      throw unsupported('最近项目登记簿还没有接入存储包')
    },

    async forgetProject(_key: string): Promise<void> {
      throw unsupported('最近项目登记簿还没有接入存储包')
    },

    async openProject(_entry: ProjectEntry, _options: OpenProjectOptions): Promise<Directory | null> {
      throw unsupported('最近项目登记簿还没有接入存储包')
    },
  }
}
