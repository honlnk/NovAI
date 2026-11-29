import { beforeEach, describe, expect, it } from 'vitest'
import { createMemoryDirectory } from '@novai/storage'

import {
  JsonLedgerConflictError,
  JsonLedgerCorruptError,
  readJsonLedger,
  writeJsonLedger,
} from './json-ledger'
import { hashContent } from '../util/hash'
import type { Directory } from '../fs/storage'

/* ---------- 测试 ---------- */

interface TestLedger {
  version: 1
  items: string[]
}

function revive(raw: unknown): TestLedger {
  if (!recordLike(raw) || raw.version !== 1 || !Array.isArray(raw.items)) {
    throw new Error('账本根结构不合法或版本不识别')
  }
  return raw as TestLedger
}

function recordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

let fs: Directory

function project() {
  return { fs }
}

const PATH = 'elements/relations.json'

beforeEach(() => {
  fs = createMemoryDirectory({ name: 'project' })
})

describe('readJsonLedger', () => {
  it('文件不存在返回 null（空账本语义，旧项目零迁移）', async () => {
    expect(await readJsonLedger({ project: project(), path: PATH, revive })).toBeNull()
  })

  it('合法账本返回对象与内容哈希', async () => {
    const content = JSON.stringify({ version: 1, items: ['a'] })
    await fs.writeText(PATH, content)

    const result = await readJsonLedger({ project: project(), path: PATH, revive })
    expect(result?.ledger).toEqual({ version: 1, items: ['a'] })
    expect(result?.contentHash).toBe(hashContent(content))
  })

  it('JSON 解析失败抛损坏错误并携带原始内容', async () => {
    await fs.writeText(PATH, '{oops')

    const error = await readJsonLedger({ project: project(), path: PATH, revive }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(JsonLedgerCorruptError)
    expect((error as JsonLedgerCorruptError).raw).toBe('{oops')
    expect((error as JsonLedgerCorruptError).path).toBe(PATH)
  })

  it('根结构不合法（版本不识别）抛损坏错误', async () => {
    await fs.writeText(PATH, JSON.stringify({ version: 2, items: [] }))

    await expect(readJsonLedger({ project: project(), path: PATH, revive })).rejects.toBeInstanceOf(JsonLedgerCorruptError)
  })
})

describe('writeJsonLedger', () => {
  it('expectedContentHash=null 新建写入，返回内容哈希', async () => {
    const { contentHash } = await writeJsonLedger({
      project: project(),
      path: PATH,
      ledger: { version: 1, items: [] },
      expectedContentHash: null,
    })

    const read = await readJsonLedger({ project: project(), path: PATH, revive })
    expect(read?.ledger).toEqual({ version: 1, items: [] })
    expect(read?.contentHash).toBe(contentHash)
  })

  it('expectedContentHash=null 但文件已存在 → 冲突（新建不得覆盖）', async () => {
    await fs.writeText(PATH, JSON.stringify({ version: 1, items: ['x'] }))

    const error = await writeJsonLedger({
      project: project(),
      path: PATH,
      ledger: { version: 1, items: [] },
      expectedContentHash: null,
    }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(JsonLedgerConflictError)
    expect((error as JsonLedgerConflictError).currentContentHash).toBe(hashContent(JSON.stringify({ version: 1, items: ['x'] })))
  })

  it('expectedContentHash 与磁盘不一致 → 冲突并携带磁盘当前哈希', async () => {
    await fs.writeText(PATH, JSON.stringify({ version: 1, items: ['外部修改'] }))

    const staleHash = hashContent(JSON.stringify({ version: 1, items: [] }))
    const error = await writeJsonLedger({
      project: project(),
      path: PATH,
      ledger: { version: 1, items: ['新'] },
      expectedContentHash: staleHash,
    }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(JsonLedgerConflictError)
    expect((error as JsonLedgerConflictError).currentContentHash).toBe(hashContent(JSON.stringify({ version: 1, items: ['外部修改'] })))
  })

  it('expectedContentHash 与磁盘一致 → 写入成功', async () => {
    const first = await writeJsonLedger({
      project: project(),
      path: PATH,
      ledger: { version: 1, items: [] },
      expectedContentHash: null,
    })

    await writeJsonLedger({
      project: project(),
      path: PATH,
      ledger: { version: 1, items: ['a'] },
      expectedContentHash: first.contentHash,
    })

    const read = await readJsonLedger({ project: project(), path: PATH, revive })
    expect(read?.ledger).toEqual({ version: 1, items: ['a'] })
  })

  it('预期哈希非空但文件已不存在 → 冲突（missing 语义）', async () => {
    const error = await writeJsonLedger({
      project: project(),
      path: PATH,
      ledger: { version: 1, items: [] },
      expectedContentHash: 'h0',
    }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(JsonLedgerConflictError)
    expect((error as JsonLedgerConflictError).currentContentHash).toBeNull()
  })

  it("expectedContentHash='force' 跳过版本检查（仅损坏重置出口使用）", async () => {
    await fs.writeText(PATH, 'corrupt!!!')

    await writeJsonLedger({
      project: project(),
      path: PATH,
      ledger: { version: 1, items: [] },
      expectedContentHash: 'force',
    })

    const read = await readJsonLedger({ project: project(), path: PATH, revive })
    expect(read?.ledger).toEqual({ version: 1, items: [] })
  })
})
