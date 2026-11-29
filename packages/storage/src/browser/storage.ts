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
import { createBrowserRegistry } from './registry'

/**
 * 浏览器后端的环境级对象：目录选择器，以及最近项目登记簿。
 * 环境里没有目录选择器时自检报不支持，由 `createStorage()` 跳过它。
 */
export function createBrowserStorage(): Storage {
  const registry = createBrowserRegistry()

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

    rememberProject(entry, directory) {
      return registry.rememberProject(entry, directory)
    },

    listProjects() {
      return registry.listProjects()
    },

    forgetProject(key) {
      return registry.forgetProject(key)
    },

    openProject(entry, options) {
      return registry.openProject(entry, options)
    },
  }
}
