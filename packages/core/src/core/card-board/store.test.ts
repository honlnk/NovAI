import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryDirectory, StorageError } from '@novai/storage'

import { locateCardContent, nextCardSequence, trashCardFile, writeCardFile } from './store'
import type { Directory } from '../fs/storage'

/* ---------- 测试 ---------- */

let fs: Directory

function project() {
  return { fs }
}

const errors = {
  occupied: (path: string) => new Error(`目标文件已存在：${path}`),
  renameFailed: (from: string, to: string, reason: string) => new Error(`重命名失败：${from} → ${to}${reason}`),
}

beforeEach(() => {
  fs = createMemoryDirectory({ name: 'project' })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('writeCardFile', () => {
  it('新建（currentPath=null）直接写入', async () => {
    await writeCardFile(project(), {
      currentPath: null,
      nextPath: 'cards/a.md',
      content: 'A',
      existingPaths: [],
      errors,
    })

    const located = await locateCardContent(project(), [{ id: 'a', sourcePath: 'cards/a.md' }], 'a')
    expect(located?.content).toBe('A')
  })

  it('同路径覆盖写（no-op 重命名）', async () => {
    await fs.writeText('cards/a.md', 'old')
    await writeCardFile(project(), {
      currentPath: 'cards/a.md',
      nextPath: 'cards/a.md',
      content: 'new',
      existingPaths: ['cards/a.md'],
      errors,
    })

    const located = await locateCardContent(project(), [{ id: 'a', sourcePath: 'cards/a.md' }], 'a')
    expect(located?.content).toBe('new')
  })

  it('重命名 = 写新删旧；目标被已有卡片占用时报错', async () => {
    await fs.writeText('cards/a.md', 'A')
    await fs.writeText('cards/b.md', 'B')

    await expect(writeCardFile(project(), {
      currentPath: 'cards/a.md',
      nextPath: 'cards/b.md',
      content: 'A2',
      existingPaths: ['cards/a.md', 'cards/b.md'],
      errors,
    })).rejects.toThrow('目标文件已存在')

    // 原文件未被破坏
    const located = await locateCardContent(project(), [{ id: 'a', sourcePath: 'cards/a.md' }], 'a')
    expect(located?.content).toBe('A')
  })

  it('目标被未知文件（不在卡片清单）占用时同样报错', async () => {
    await fs.writeText('cards/a.md', 'A')
    await fs.writeText('cards/外部手建.md', 'X')

    await expect(writeCardFile(project(), {
      currentPath: 'cards/a.md',
      nextPath: 'cards/外部手建.md',
      content: 'A2',
      existingPaths: ['cards/a.md'],
      errors,
    })).rejects.toThrow('目标文件已存在')
  })

  it('删旧失败时回滚：删掉刚写入的新文件再报错', async () => {
    await fs.writeText('foreshadowing/F-001-旧.md', 'OLD')

    // 让「删除旧文件」这一步落盘失败：只拦这一个路径，回滚时删新文件照常走真实实现
    const realRemove = fs.remove.bind(fs)
    vi.spyOn(fs, 'remove').mockImplementation(async (path, options) => {
      if (path === 'foreshadowing/F-001-旧.md') {
        throw new StorageError('unknown', '模拟删旧失败')
      }
      return realRemove(path, options)
    })

    await expect(writeCardFile(project(), {
      currentPath: 'foreshadowing/F-001-旧.md',
      nextPath: 'foreshadowing/F-001-新.md',
      content: 'NEW',
      existingPaths: ['foreshadowing/F-001-旧.md'],
      errors,
    })).rejects.toThrow('重命名失败')

    // 新文件已被回滚清理，只剩旧文件
    expect(Object.keys(await collectFiles())).toEqual(['foreshadowing/F-001-旧.md'])
  })
})

describe('trashCardFile', () => {
  it('写 trash 副本后删原文件', async () => {
    await fs.writeText('cards/a.md', 'A')
    const trashPath = await trashCardFile(project(), 'cards/a.md', 'A')

    expect(trashPath.startsWith('.novel/trash/')).toBe(true)
    expect(Object.keys(await collectFiles())).toEqual([trashPath])
  })
})

describe('nextCardSequence', () => {
  it('现有序号最大值 + 1；无序号从 1 开始', () => {
    const extract = (path: string) => {
      const match = /^cards\/F-(\d+)-/.exec(path)
      return match ? Number(match[1]) : null
    }

    expect(nextCardSequence([], extract)).toBe(1)
    expect(nextCardSequence(['cards/F-001-a.md', 'cards/F-003-b.md', 'cards/外部.md'], extract)).toBe(4)
  })
})

/** 磁盘上的全部文件（路径 → 内容），经目录对象的公开动作读出。 */
async function collectFiles(): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  for await (const entry of fs.walk()) {
    if (entry.kind === 'file') {
      files[entry.path] = await fs.readText(entry.path)
    }
  }
  return files
}
