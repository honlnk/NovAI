import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryDirectory } from '@novai/storage'

import {
  SPILL_DIR,
  SPILL_HEAD_CHARS,
  SPILL_RETENTION_MS,
  SPILL_TAIL_CHARS,
  SPILL_THRESHOLD_CHARS,
  maybeSpill,
  sweepExpiredSpillFiles,
} from './spill'
import type { ProjectSnapshot } from '../../types/project'
import type { Directory } from '../fs/storage'

/**
 * 磁盘是存储包的内存实现，直接放进项目快照的 fs。文件的修改时间取写入时的系统时间：
 * 启动清理的测试把系统时间固定在 BASE_TIME（当作「现在」），写每个 spill 文件之前拨到它的修改时间。
 */

const BASE_TIME = 1700000000000

afterEach(() => {
  vi.restoreAllMocks()
})

// ---- 测试夹具：内存目录当磁盘 ----

function createProject(): { project: ProjectSnapshot; fs: Directory } {
  const fs = createMemoryDirectory({ name: 'novel' })
  return { project: { fs } as unknown as ProjectSnapshot, fs }
}

/** 一落盘就抛错的目录（故障注入）。 */
function createUnwritableDirectory(): Directory {
  const fs = createMemoryDirectory({ name: 'novel' })
  vi.spyOn(fs, 'writeText').mockRejectedValue(new Error('文件系统不可用'))
  return fs
}

describe('maybeSpill', () => {
  it('未超阈值的结果原样通过，不落盘', async () => {
    const { project, fs } = createProject()
    const content = '章'.repeat(SPILL_THRESHOLD_CHARS)

    const result = await maybeSpill(content, project)

    expect(result).toBe(content)
    expect(await fs.stat('.novel')).toBeNull()
  })

  it('超阈值的结果全文落盘，上下文里只有头尾预览 + 引用路径', async () => {
    const { project, fs } = createProject()
    const content = `${'头'.repeat(SPILL_HEAD_CHARS)}${'中'.repeat(5000)}${'尾'.repeat(SPILL_TAIL_CHARS)}`

    const result = await maybeSpill(content, project)

    // 预览 = 头 + 省略标记 + 尾，显著短于全文
    expect(result.length).toBeLessThan(SPILL_THRESHOLD_CHARS)
    expect(result.startsWith('头'.repeat(SPILL_HEAD_CHARS))).toBe(true)
    expect(result.endsWith('尾'.repeat(SPILL_TAIL_CHARS))).toBe(true)
    expect(result).toContain('已省略')
    expect(result).toContain(`${SPILL_DIR}/`)

    // 全文已写入 spill 文件
    const marker = result.match(new RegExp(`${SPILL_DIR}/([\\w.-]+)\\.txt`))
    expect(marker).not.toBeNull()
    const fullPath = `${SPILL_DIR}/${marker![1]}.txt`
    await expect(fs.readText(fullPath)).resolves.toBe(content)
  })

  it('落盘失败时原样返回全文（宁可不 spill，不能丢内容）', async () => {
    const brokenProject = { fs: createUnwritableDirectory() } as unknown as ProjectSnapshot
    const content = '字'.repeat(SPILL_THRESHOLD_CHARS + 100)

    const result = await maybeSpill(content, brokenProject)

    expect(result).toBe(content)
  })

  it('省略标记是可执行的取回指引：带路径 + ReadFile offset/limit 用法', async () => {
    const { project } = createProject()
    const content = '指'.repeat(SPILL_THRESHOLD_CHARS + 100)

    const result = await maybeSpill(content, project)

    expect(result).toContain('完整内容已存至')
    expect(result).toContain('可用 ReadFile 对该路径以 offset/limit 分段取回')
  })

  it('spill 路径自身豁免二次 spill（防御性兜底：读回 spill 文件的结果不再落盘）', async () => {
    const { project, fs } = createProject()
    const content = '溢'.repeat(SPILL_THRESHOLD_CHARS + 100)

    const result = await maybeSpill(content, project, '.novel/spill/existing.txt')

    expect(result).toBe(content)
    expect(await fs.stat('.novel')).toBeNull()
    // 大小写变体同样豁免
    expect(await maybeSpill(content, project, '.NOVEL/Spill/existing.txt')).toBe(content)
  })
})

describe('sweepExpiredSpillFiles（启动清理，保留期 7 天）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /** 造一批指定修改时间的 spill 文件：内存目录的修改时间取写入时的系统时间，写每个文件之前把时钟拨过去。 */
  async function createProjectWithSpill(files: Array<{ name: string; lastModified: number }>) {
    const { project, fs } = createProject()
    for (const file of files) {
      vi.setSystemTime(file.lastModified)
      await fs.writeText(`${SPILL_DIR}/${file.name}`, 'x')
    }
    return { project, fs }
  }

  it('过期文件被删除，未过期的保留', async () => {
    const now = Date.now()
    const { project, fs } = await createProjectWithSpill([
      { name: 'old.txt', lastModified: now - SPILL_RETENTION_MS - 1000 },
      { name: 'fresh.txt', lastModified: now - 1000 },
      { name: 'boundary-kept.txt', lastModified: now - SPILL_RETENTION_MS + 60_000 },
    ])

    const removed = await sweepExpiredSpillFiles(project, now)

    expect(removed).toBe(1)
    expect(await fs.stat(`${SPILL_DIR}/old.txt`)).toBeNull()
    expect(await fs.stat(`${SPILL_DIR}/fresh.txt`)).not.toBeNull()
    expect(await fs.stat(`${SPILL_DIR}/boundary-kept.txt`)).not.toBeNull()
  })

  it('.novel/spill/ 不存在时安静返回 0；清理永不抛错', async () => {
    const { project } = createProject()
    await expect(sweepExpiredSpillFiles(project)).resolves.toBe(0)

    // 列目录就抛错的目录（故障注入）：清理照样安静返回
    const brokenFs = createMemoryDirectory({ name: 'novel' })
    vi.spyOn(brokenFs, 'list').mockRejectedValue(new Error('文件系统不可用'))
    const brokenProject = { fs: brokenFs } as unknown as ProjectSnapshot
    await expect(sweepExpiredSpillFiles(brokenProject)).resolves.toBe(0)
  })
})
