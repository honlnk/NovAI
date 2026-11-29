/**
 * 内存版 IndexedDB，只给存储包自己的测试用（不从入口导出）。
 *
 * 只实现登记簿用到的那一小部分：打开（含建库升级）、事务、对象仓库的读、写、删。
 * 行为照着真的来——请求异步完成、结果挂在请求上、事务与请求都带 `error`——
 * 这样登记簿代码在测试里跑的就是线上那一套时序。同一个假环境里先后打开同一个库，看到的是同一份数据。
 */

export type FakeRequest<T> = {
  result: T
  error: unknown
  onsuccess: (() => void) | null
  onerror: (() => void) | null
}

export type FakeDatabase = {
  readonly version: number
  objectStoreNames: { contains(name: string): boolean }
  createObjectStore(name: string, options?: { keyPath?: string }): void
  transaction(name: string, mode: IDBTransactionMode): FakeTransaction
  close(): void
}

export type FakeTransaction = {
  error: unknown
  onerror: (() => void) | null
  objectStore(name: string): FakeObjectStore
}

export type FakeObjectStore = {
  get(key: IDBValidKey): FakeRequest<unknown>
  put(value: unknown): FakeRequest<IDBValidKey>
  delete(key: IDBValidKey): FakeRequest<undefined>
  getAll(): FakeRequest<unknown[]>
}

type StoredStore = { keyPath: string | null; records: Map<IDBValidKey, Record<string, unknown>> }
export type StoredDatabase = { version: number; stores: Map<string, StoredStore> }

function newRequest<T>(): FakeRequest<T> {
  return { result: undefined as unknown as T, error: undefined, onsuccess: null, onerror: null }
}

/** 异步做成一件事：成了把结果挂上并通知，出错把错误挂上并通知。 */
function settle<T>(request: FakeRequest<T>, run: () => T): FakeRequest<T> {
  setTimeout(() => {
    try {
      request.result = run()
      request.onsuccess?.()
    } catch (error) {
      request.error = error
      request.onerror?.()
    }
  }, 0)
  return request
}

function keyOf(store: StoredStore, record: Record<string, unknown>): IDBValidKey {
  if (store.keyPath === null) {
    throw new DOMException('这个对象仓库没有主键', 'DataError')
  }
  const key = record[store.keyPath] as IDBValidKey
  if (key === undefined || key === null) {
    throw new DOMException('记录里没有主键', 'DataError')
  }
  return key
}

function transactionFor(store: StoredStore, writable: boolean): FakeTransaction {
  const objectStore: FakeObjectStore = {
    get: (key) =>
      settle(newRequest<unknown>(), () => {
        const record = store.records.get(key)
        return record ? { ...record } : undefined
      }),
    put: (value) =>
      writable
        ? settle(newRequest<IDBValidKey>(), () => {
            const record = value as Record<string, unknown>
            const key = keyOf(store, record)
            store.records.set(key, { ...record })
            return key
          })
        : rejectWrite(newRequest<IDBValidKey>()),
    delete: (key) =>
      writable
        ? settle(newRequest<undefined>(), () => {
            store.records.delete(key)
            return undefined
          })
        : rejectWrite(newRequest<undefined>()),
    getAll: () => settle(newRequest<unknown[]>(), () => [...store.records.values()].map((record) => ({ ...record }))),
  }
  const transaction: FakeTransaction = { error: undefined, onerror: null, objectStore: () => objectStore }

  const rejectWrite = <T>(request: FakeRequest<T>): FakeRequest<T> => {
    setTimeout(() => {
      const error = new DOMException('只读事务不能写', 'ReadOnlyError')
      request.error = error
      transaction.error = error
      request.onerror?.()
      transaction.onerror?.()
    }, 0)
    return request
  }
  return transaction
}

export type FakeIndexedDB = {
  open(name: string, version?: number): OpenRequest
  /** 整个环境的库（按库名），用来从外部核对落库的数据。 */
  readonly databases: Map<string, StoredDatabase>
}

type OpenRequest = FakeRequest<FakeDatabase> & { onupgradeneeded: (() => void) | null }

export function createFakeIndexedDB(): FakeIndexedDB {
  const databases = new Map<string, StoredDatabase>()

  return {
    databases,

    open(name, version) {
      const request: OpenRequest = { ...newRequest<FakeDatabase>(), onupgradeneeded: null }

      setTimeout(() => {
        try {
          let stored = databases.get(name)
          const existingVersion = stored?.version ?? 0
          const targetVersion = version ?? Math.max(existingVersion, 1)
          if (targetVersion < existingVersion) {
            throw new DOMException('版本比已有的库低', 'VersionError')
          }
          if (!stored) {
            stored = { version: targetVersion, stores: new Map() }
            databases.set(name, stored)
          }
          const current = stored
          current.version = targetVersion

          request.result = {
            get version() {
              return current.version
            },
            objectStoreNames: { contains: (storeName) => current.stores.has(storeName) },
            createObjectStore(storeName, options) {
              current.stores.set(storeName, { keyPath: options?.keyPath ?? null, records: new Map() })
            },
            transaction(storeName, mode) {
              const store = current.stores.get(storeName)
              if (!store) {
                throw new DOMException(`没有这个对象仓库：${storeName}`, 'NotFoundError')
              }
              return transactionFor(store, mode !== 'readonly')
            },
            close() {},
          }
          // 真的 IndexedDB 只在建库或升版本时触发升级；这里只要版本号变了就当升级
          if (targetVersion !== existingVersion) {
            request.onupgradeneeded?.()
          }
          request.onsuccess?.()
        } catch (error) {
          request.error = error
          request.onerror?.()
        }
      }, 0)

      return request
    },
  }
}

/** 装上一个假的 IndexedDB 环境（挂在全局）；返回它的库表，供断言落库内容。 */
export function installFakeIndexedDB(): Map<string, StoredDatabase> {
  const fake = createFakeIndexedDB()
  ;(globalThis as { indexedDB?: unknown }).indexedDB = fake
  return fake.databases
}

/** 读出某个库、某张表里的全部记录（按存入顺序）。 */
export function recordsOf(
  databases: Map<string, StoredDatabase>,
  database: string,
  store: string,
): Record<string, unknown>[] {
  return [...(databases.get(database)?.stores.get(store)?.records.values() ?? [])].map((record) => ({ ...record }))
}
