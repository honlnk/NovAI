import type { Directory, OpenProjectOptions, ProjectEntry } from '../types'
import { createDirectoryFromHandle, toBrowserHandle } from './directory'

/**
 * 浏览器里的最近项目登记簿（《存储层抽离施工计划》§9：库表不动）。
 *
 * 浏览器里能长期记住一个目录的只有它的句柄，而句柄不经引擎之手，所以登记簿跟着句柄留在存储包。
 * 库名、版本、表名、主键、记录的字段与引擎原先的写法一字不差：用户升级后最近项目与
 * 「恢复上次项目」照常，真机测试的 OPFS 配方脚本（直接读写这套库表）也不用改。
 */
const DATABASE_NAME = 'novai-projects'
const DATABASE_VERSION = 2
const STORE_NAME = 'recent-projects'

/**
 * 表里的一条记录：登记项的键与项目编号，其余字段平铺开，最后是目录句柄。
 * 旧记录可能缺计数字段，读出来时由引擎兜底。
 */
type StoredRecord = {
  key: unknown
  projectId: unknown
  handle?: unknown
} & Record<string, unknown>

/** 核对过的记录：键与项目编号都是字符串（库里的旧数据未必规整）。 */
type EntryRecord = StoredRecord & { key: string; projectId: string }

/** 记住的项目能存、能列、能忘、能重新打开。 */
export type ProjectRegistry = {
  rememberProject(entry: ProjectEntry, directory: Directory): Promise<void>
  listProjects(): Promise<ProjectEntry[]>
  forgetProject(key: string): Promise<void>
  openProject(entry: ProjectEntry, options: OpenProjectOptions): Promise<Directory | null>
}

export function createBrowserRegistry(): ProjectRegistry {
  return {
    async rememberProject(entry, directory) {
      const database = await openDatabase()
      try {
        await runStoreRequest(database, 'readwrite', (store) =>
          store.put({
            ...entry.fields,
            key: entry.key,
            projectId: entry.projectId,
            handle: toBrowserHandle(directory),
          } satisfies StoredRecord),
        )
      } finally {
        database.close()
      }
    },

    async listProjects() {
      const database = await openDatabase()
      let records: StoredRecord[]
      try {
        records = await runStoreRequest<StoredRecord[]>(database, 'readonly', (store) => store.getAll())
      } finally {
        database.close()
      }
      // 键或项目编号不像话的记录（库里残留的旧数据）当作没有
      return records.filter(isEntryLike).map(toProjectEntry)
    },

    async forgetProject(key) {
      const database = await openDatabase()
      try {
        await runStoreRequest(database, 'readwrite', (store) => store.delete(key))
      } finally {
        database.close()
      }
    },

    async openProject(entry, options) {
      const database = await openDatabase()
      let record: StoredRecord | undefined
      try {
        record = await runStoreRequest<StoredRecord | undefined>(database, 'readonly', (store) => store.get(entry.key))
      } finally {
        database.close()
      }
      // 记录已经不在了，或者里面没有可用的句柄：按打不开处理
      if (!isEntryLike(record) || !isDirectoryHandle(record.handle)) {
        return null
      }
      const directory = createDirectoryFromHandle(record.handle)
      // 要授权时先查后请求：已授权的不弹框；请求被拒或抛异常都算没权限
      const granted = options.requestAccess ? await directory.requestAccess() : await directory.checkAccess()
      return granted ? directory : null
    },
  }
}

function isEntryLike(value: unknown): value is EntryRecord {
  return typeof value === 'object' && value !== null
    && typeof (value as StoredRecord).key === 'string'
    && typeof (value as StoredRecord).projectId === 'string'
}

function isDirectoryHandle(value: unknown): value is FileSystemDirectoryHandle {
  return typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === 'directory'
}

function toProjectEntry(record: EntryRecord): ProjectEntry {
  const { key, projectId, handle: _handle, ...fields } = record
  return { key, projectId, fields }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)

    request.onupgradeneeded = () => {
      const database = request.result

      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'key' })
      }
    }

    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('打开最近项目数据库失败'))
  })
}

async function runStoreRequest<T>(
  database: IDBDatabase,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, mode)
    const store = transaction.objectStore(STORE_NAME)
    const request = action(store)

    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('最近项目存储操作失败'))
    transaction.onerror = () => reject(transaction.error ?? new Error('最近项目事务失败'))
  })
}
