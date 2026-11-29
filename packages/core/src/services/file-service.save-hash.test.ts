import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryDirectory } from '@novai/storage'

import type { ProjectSnapshot } from '../types/project'
import type { Directory } from '../core/fs/storage'
import { setRuntimeProject, removeRuntimeProject } from './project-runtime'
import { FileSaveConflictError, readFile, writeFile } from './file-service'
import { hashContent } from '../core/util/hash'

/**
 * 人工保存版本校验（正文自动保存与并发冲突交互重设计计划 §四.3 第 9 条）：
 * 磁盘更新时间之外，同时携带编辑基线正文的内容哈希——磁盘正文已不同于该基线
 * 且不是幂等写入时，即使时间戳未能识别变化也判为冲突。
 *
 * 磁盘是存储包的内存实现，文件的修改时间取写入时的系统时间：这里把系统时间固定住，
 * 「同毫秒写回」靠不拨时钟造出来，「时间戳认得出变化」靠手动拨时钟造出来。
 */

const PROJECT_ID = 'save-hash-test'
const A_PATH = 'chapters/a.txt'
const BASE_TIME = 1700000000000

let fs: Directory

/** 直接写盘，模拟磁盘被外部（AI）修改。 */
async function setDiskContent(content: string) {
  await fs.writeText(A_PATH, content)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  fs = createMemoryDirectory({ name: 'novel', files: { [A_PATH]: '基线正文' } })
  setRuntimeProject({
    id: PROJECT_ID,
    name: '测试项目',
    rootName: 'novel',
    fs,
    config: {} as ProjectSnapshot['config'],
    manifest: {} as ProjectSnapshot['manifest'],
    tree: [],
    metadata: {} as ProjectSnapshot['metadata'],
  })
})

afterEach(() => {
  removeRuntimeProject(PROJECT_ID)
  vi.useRealTimers()
})

describe('writeFile 版本 + 基线内容哈希校验', () => {
  it('基线未变（时间与内容都相符）：正常写入并返回新版本', async () => {
    const disk = await readFile(PROJECT_ID, A_PATH)
    const saved = await writeFile(PROJECT_ID, A_PATH, '新正文', {
      expectedUpdatedAt: disk.updatedAt,
      expectedBaseHash: hashContent('基线正文'),
    })
    expect(saved.content).toBe('新正文')
  })

  it('时间戳已识别变化：照旧判冲突', async () => {
    const disk = await readFile(PROJECT_ID, A_PATH)
    vi.setSystemTime(BASE_TIME + 5000)
    await setDiskContent('AI 修改后的正文')
    await expect(
      writeFile(PROJECT_ID, A_PATH, '新正文', {
        expectedUpdatedAt: disk.updatedAt,
        expectedBaseHash: hashContent('基线正文'),
      }),
    ).rejects.toThrow(FileSaveConflictError)
  })

  it('时间戳识别不出变化（同毫秒写回）：内容哈希兜底判冲突', async () => {
    const disk = await readFile(PROJECT_ID, A_PATH)
    // 外部在同一毫秒改了内容：updatedAt 与保存所依据的版本一致，内容已不同
    await setDiskContent('外部同毫秒修改')
    await expect(
      writeFile(PROJECT_ID, A_PATH, '新正文', {
        expectedUpdatedAt: disk.updatedAt,
        expectedBaseHash: hashContent('基线正文'),
      }),
    ).rejects.toThrow(FileSaveConflictError)
  })

  it('幂等写入（内容与磁盘一致）：即使版本信息失配也不重写盘、不报冲突', async () => {
    const disk = await readFile(PROJECT_ID, A_PATH)
    // 磁盘内容 == 写入内容：幂等返回旧视图（updatedAt 不动）
    const saved = await writeFile(PROJECT_ID, A_PATH, '基线正文', {
      expectedUpdatedAt: '不相干的时间戳',
      expectedBaseHash: hashContent('别的基线'),
    })
    expect(saved.content).toBe('基线正文')
    expect(saved.updatedAt).toBe(disk.updatedAt)
  })

  it('只传内容哈希（无时间戳）：基线失配即冲突', async () => {
    vi.setSystemTime(BASE_TIME + 1000)
    await setDiskContent('外部修改')
    await expect(
      writeFile(PROJECT_ID, A_PATH, '新正文', { expectedBaseHash: hashContent('基线正文') }),
    ).rejects.toThrow(FileSaveConflictError)
  })

  it('文件已不存在：missing 冲突', async () => {
    await fs.remove('chapters', { recursive: true })
    await expect(
      writeFile(PROJECT_ID, A_PATH, '新正文', { expectedBaseHash: hashContent('基线正文') }),
    ).rejects.toThrow(FileSaveConflictError)
  })
})
