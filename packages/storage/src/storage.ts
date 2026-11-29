import { StorageError } from './errors'
import { createBrowserStorage } from './browser/storage'
import type {
  Directory,
  OpenProjectOptions,
  PickDirectoryOptions,
  ProjectEntry,
  Storage,
  StorageAvailability,
} from './types'

/** 后端工厂：在当前环境不可用时返回 null。 */
type BackendFactory = () => Storage | null

/**
 * 后端表，按优先级排列；每次都现取，环境的判断留在后端自己的自检里。
 * 内存实现只给测试用，由测试直接创建，不进这张表。
 */
const backends: BackendFactory[] = [createBrowserStorage]

/** 取表里第一个自检可用的后端。 */
function selectBackend(): Storage | null {
  for (const make of backends) {
    const backend = make()
    if (backend?.checkAvailability().usable) {
      return backend
    }
  }
  return null
}

/**
 * 按环境选后端。一个都没有时，得到的环境级对象自检报不支持，
 * 其余动作一律抛 `unsupported`。
 */
export function createStorage(): Storage {
  const requireBackend = (): Storage => {
    const backend = selectBackend()
    if (!backend) {
      throw new StorageError('unsupported', '当前环境不支持访问本地目录')
    }
    return backend
  }

  return {
    get kind(): string {
      return selectBackend()?.kind ?? 'none'
    },

    checkAvailability(): StorageAvailability {
      return selectBackend()?.checkAvailability() ?? { usable: false, reason: 'unsupported' }
    },

    async pickDirectory(options?: PickDirectoryOptions): Promise<Directory> {
      return requireBackend().pickDirectory(options)
    },

    async rememberProject(entry: ProjectEntry, directory: Directory): Promise<void> {
      await requireBackend().rememberProject(entry, directory)
    },

    async listProjects(): Promise<ProjectEntry[]> {
      return requireBackend().listProjects()
    },

    async forgetProject(key: string): Promise<void> {
      await requireBackend().forgetProject(key)
    },

    async openProject(entry: ProjectEntry, options: OpenProjectOptions): Promise<Directory | null> {
      return requireBackend().openProject(entry, options)
    },
  }
}
