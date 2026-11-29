import { describe, expect, it } from 'vitest'

import { describeDirectoryContract, describeStorageContract } from './contract.test-support'
import {
  StorageError,
  createMemoryDirectory,
  createMemoryStorage,
  isStorageError,
} from './index'

describeDirectoryContract('内存实现', (seed) => createMemoryDirectory({ files: seed }))

describeStorageContract('内存实现', () => {
  const storage = createMemoryStorage()
  return {
    storage,
    makeDirectory: async () => createMemoryDirectory(),
    cancelled: createMemoryStorage(),
  }
})

describe('内存实现专属', () => {
  it('慢存储开关：默认不慢，打开后 isSlow 为 true', () => {
    expect(createMemoryDirectory().isSlow()).toBe(false)
    expect(createMemoryDirectory({ slow: true }).isSlow()).toBe(true)
  })

  it('没有权限的目录：查询与请求都是 false，打开记住的项目拿到 null', async () => {
    const storage = createMemoryStorage()
    const locked = createMemoryDirectory({ access: false })
    const entry = { key: 'project-p1', projectId: 'p1', fields: {} }
    await storage.rememberProject(entry, locked)

    expect(await locked.checkAccess()).toBe(false)
    expect(await locked.requestAccess()).toBe(false)
    expect(await storage.openProject(entry, { requestAccess: false })).toBeNull()
    expect(await storage.openProject(entry, { requestAccess: true })).toBeNull()
  })

  it('子目录对象与它所在的目录共用同一片存储的慢存储开关', async () => {
    const child = await createMemoryDirectory({ slow: true }).ensureSubdirectory('a')

    expect(child.isSlow()).toBe(true)
  })

  it('选择器：注入的替身给什么就用什么', async () => {
    const picked = createMemoryDirectory()
    const storage = createMemoryStorage({ pick: () => picked })

    expect(await storage.pickDirectory({ mode: 'read' })).toBe(picked)
  })

  it('种子文件：路径里的目录自动建出；字节内容原样保留', async () => {
    const fs = createMemoryDirectory({
      name: 'test-novel',
      files: { 'chapters/第一章.md': '一', 'bin.dat': new Uint8Array([1, 2, 3]) },
    })

    expect(fs.name).toBe('test-novel')
    expect(await fs.readText('chapters/第一章.md')).toBe('一')
    expect([...(await fs.readBytes('bin.dat'))]).toEqual([1, 2, 3])
  })

  it('顶层内存目录没有上一级：删不掉自身，报 unsupported', async () => {
    const fs = createMemoryDirectory()

    let caught: unknown
    try {
      await fs.removeSelf()
    } catch (error) {
      caught = error
    }

    expect(isStorageError(caught)).toBe(true)
    expect((caught as StorageError).code).toBe('unsupported')
  })
})
