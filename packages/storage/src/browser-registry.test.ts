import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { describeStorageContract, rejectionCode } from './contract.test-support'
import { createMemoryDirectory, type ProjectEntry, type Storage } from './index'
import { createDirectoryFromHandle } from './browser/directory'
import { createBrowserStorage } from './browser/storage'
import { createFakeDirectory, type FakeBehavior } from './browser/fake-directory-handle'
import { installFakeIndexedDB, recordsOf, type StoredDatabase } from './browser/fake-indexeddb.test-support'

/**
 * 浏览器后端的最近项目登记簿（《存储层抽离施工计划》§6 阶段 2、§9）。
 *
 * 登记簿从引擎的最近项目模块迁到这里。库表结构原样保留：用户升级后最近项目与「恢复上次项目」
 * 照常，真机测试的 OPFS 配方脚本（直接读写这套库表）也不用改。
 */

const DATABASE = 'novai-projects'
const STORE = 'recent-projects'

let databases: Map<string, StoredDatabase>

function browserStorage(options?: { picker?: FakeBehavior }) {
  vi.stubGlobal('window', {
    showDirectoryPicker: vi.fn().mockResolvedValue(createFakeDirectory({ behavior: options?.picker })),
  })
  return createBrowserStorage()
}

beforeEach(() => {
  databases = installFakeIndexedDB()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describeStorageContract('浏览器后端', async () => {
  // 选择器下一次弹出就取消：给契约套件里那个「选择器一律视为用户取消」的环境级对象用
  let cancelNext = false
  const picker = vi.fn(() =>
    cancelNext
      ? Promise.reject(new DOMException('The user aborted a request.', 'AbortError'))
      : Promise.resolve(createFakeDirectory()),
  )
  vi.stubGlobal('window', { showDirectoryPicker: picker })
  const backend = createBrowserStorage()
  const cancelled: Storage = {
    ...backend,
    pickDirectory(options) {
      cancelNext = true
      return backend.pickDirectory(options).finally(() => {
        cancelNext = false
      })
    },
  }
  return {
    storage: backend,
    makeDirectory: async () => createDirectoryFromHandle(createFakeDirectory()),
    cancelled,
  }
})

describe('浏览器后端：登记簿的库表结构', () => {
  it('库名、版本、表名、主键与记录字段都和引擎原先的写法一致', async () => {
    const storage = browserStorage()
    const root = createFakeDirectory({ name: 'novel' })
    const directory = createDirectoryFromHandle(root)
    const entry: ProjectEntry = {
      key: 'last-opened',
      projectId: 'p1',
      fields: { name: '第一本小说', rootName: 'novel', lastOpenedAt: '2026-11-29T00:00:00.000Z', chapterCount: 3, elementCount: 5 },
    }

    await storage.rememberProject(entry, directory)
    await storage.rememberProject(
      { key: 'project-p1', projectId: 'p1', fields: { name: '第一本小说', rootName: 'novel', lastOpenedAt: '2026-11-29T00:00:00.000Z' } },
      directory,
    )

    const database = databases.get(DATABASE)
    expect(database?.version).toBe(2)
    expect([...(database?.stores.keys() ?? [])]).toEqual([STORE])
    expect(database?.stores.get(STORE)?.keyPath).toBe('key')

    const records = recordsOf(databases, DATABASE, STORE)
    expect(records.map((record) => record.key)).toEqual(['last-opened', 'project-p1'])
    // 字段平铺在记录上，句柄也在其中：与引擎原先存进去的一模一样
    expect(records[0]).toMatchObject({
      key: 'last-opened',
      projectId: 'p1',
      name: '第一本小说',
      rootName: 'novel',
      lastOpenedAt: '2026-11-29T00:00:00.000Z',
      chapterCount: 3,
      elementCount: 5,
    })
    expect(records[0]?.handle).toBe(root)
    expect(records[1]).toEqual({
      key: 'project-p1',
      projectId: 'p1',
      name: '第一本小说',
      rootName: 'novel',
      lastOpenedAt: '2026-11-29T00:00:00.000Z',
      handle: root,
    })
  })

  it('升级前就有的库与表照常打开：版本不变时不触发建表', async () => {
    // 老用户：库里早就有这张表（配方脚本或旧版本建的）
    const old = browserStorage()
    vi.stubGlobal('window', { showDirectoryPicker: vi.fn() })
    const directory = createDirectoryFromHandle(createFakeDirectory())
    await old.rememberProject({ key: 'project-old', projectId: 'old', fields: { name: '旧项目' } }, directory)

    const storage = browserStorage()
    const entries = await storage.listProjects()

    expect(entries).toEqual([{ key: 'project-old', projectId: 'old', fields: { name: '旧项目' } }])
    expect((await storage.openProject(entries[0]!, { requestAccess: false }))?.name).toBe(directory.name)
  })

  it('记下的是句柄本身：重新打开拿到的目录对象与当时记下的是同一个', async () => {
    const storage = browserStorage()
    const directory = createDirectoryFromHandle(createFakeDirectory({ files: { 'a.txt': 'a' } }))
    const entry = { key: 'project-p1', projectId: 'p1', fields: {} }

    await storage.rememberProject(entry, directory)
    const reopened = await storage.openProject(entry, { requestAccess: true })

    expect(reopened).toBe(directory)
    expect(await reopened?.readText('a.txt')).toBe('a')
  })
})

describe('浏览器后端：打开记住的项目时的权限', () => {
  const entry = { key: 'project-p1', projectId: 'p1', fields: {} }

  it('不要求授权：只查询，已有权限就给回目录，没有就给空', async () => {
    const granted = createDirectoryFromHandle(createFakeDirectory())
    const ungrantedRoot = createFakeDirectory({ behavior: { permission: { query: 'prompt' } } })
    const ungranted = createDirectoryFromHandle(ungrantedRoot)
    const storage = browserStorage()
    await storage.rememberProject(entry, granted)
    await storage.rememberProject({ key: 'project-p2', projectId: 'p2', fields: {} }, ungranted)

    expect(await storage.openProject(entry, { requestAccess: false })).toBe(granted)
    expect(await storage.openProject({ key: 'project-p2', projectId: 'p2', fields: {} }, { requestAccess: false })).toBeNull()
    // 只查询不弹框：没有被要求授权的目录，请求一次都不发
    expect(ungrantedRoot.__ops.some((op) => op.type === 'requestPermission')).toBe(false)
  })

  it('要求授权：先查后请求，已授权的不弹框；请求被拒或抛异常都算没权限', async () => {
    const alreadyRoot = createFakeDirectory()
    const already = createDirectoryFromHandle(alreadyRoot)
    const denied = createDirectoryFromHandle(createFakeDirectory({ behavior: { permission: { query: 'prompt', request: 'denied' } } }))
    const throws = createDirectoryFromHandle(createFakeDirectory({
      behavior: {
        permission: {
          query: 'prompt',
          request: () => {
            throw new DOMException('Permission request was not triggered by user activation', 'NotAllowedError')
          },
        },
      },
    }))
    const noApi = createDirectoryFromHandle(createFakeDirectory({ behavior: { permission: false } }))
    const storage = browserStorage()
    await storage.rememberProject({ key: 'a', projectId: 'a', fields: {} }, already)
    await storage.rememberProject({ key: 'b', projectId: 'b', fields: {} }, denied)
    await storage.rememberProject({ key: 'c', projectId: 'c', fields: {} }, throws)
    await storage.rememberProject({ key: 'd', projectId: 'd', fields: {} }, noApi)

    expect(await storage.openProject({ key: 'a', projectId: 'a', fields: {} }, { requestAccess: true })).toBe(already)
    expect(alreadyRoot.__ops.some((op) => op.type === 'requestPermission')).toBe(false)
    expect(await storage.openProject({ key: 'b', projectId: 'b', fields: {} }, { requestAccess: true })).toBeNull()
    expect(await storage.openProject({ key: 'c', projectId: 'c', fields: {} }, { requestAccess: true })).toBeNull()
    expect(await storage.openProject({ key: 'd', projectId: 'd', fields: {} }, { requestAccess: true })).toBeNull()
  })

  it('查询权限本身抛异常：按没权限处理，不向上抛出', async () => {
    const broken = createDirectoryFromHandle(createFakeDirectory({
      behavior: {
        permission: {
          query: () => {
            throw new DOMException('Invalid state', 'InvalidStateError')
          },
        },
      },
    }))
    const storage = browserStorage()
    await storage.rememberProject(entry, broken)

    await expect(storage.openProject(entry, { requestAccess: false })).resolves.toBeNull()
  })

  it('记录不存在、或记录里没有可用的句柄：给空，不报错', async () => {
    const storage = browserStorage()

    expect(await storage.openProject({ key: 'nope', projectId: 'x', fields: {} }, { requestAccess: true })).toBeNull()

    // 库里残留的旧数据：没有句柄的记录
    databases.get(DATABASE)?.stores.get(STORE)?.records.set('project-bad', { key: 'project-bad', projectId: 'bad' })
    expect(await storage.openProject({ key: 'project-bad', projectId: 'bad', fields: {} }, { requestAccess: true })).toBeNull()
    // 列表里照样列出它（与原先一致：列的是记录，不是权限）
    expect((await storage.listProjects()).map((entry) => entry.key)).toEqual(['project-bad'])
  })

  it('记下的目录对象不是浏览器后端的：存不进去，报不支持', async () => {
    const storage = browserStorage()

    expect(await rejectionCode(storage.rememberProject(entry, createMemoryDirectory()))).toBe('unsupported')
  })
})

describe('浏览器后端：登记簿里的字段原样存取', () => {
  it('字段里有什么就存什么、取出来还是什么；同键覆盖、忘记不报错', async () => {
    const storage = browserStorage()
    const directory = createDirectoryFromHandle(createFakeDirectory())

    await storage.rememberProject({ key: 'k', projectId: 'p', fields: { n: 1, nested: { a: [1, 2] }, flag: true } }, directory)
    expect((await storage.listProjects())[0]?.fields).toEqual({ n: 1, nested: { a: [1, 2] }, flag: true })

    await storage.rememberProject({ key: 'k', projectId: 'p', fields: { n: 2 } }, directory)
    expect(await storage.listProjects()).toEqual([{ key: 'k', projectId: 'p', fields: { n: 2 } }])
    expect(recordsOf(databases, DATABASE, STORE)).toHaveLength(1)

    await storage.forgetProject('k')
    await storage.forgetProject('k')
    expect(await storage.listProjects()).toEqual([])
  })
})
