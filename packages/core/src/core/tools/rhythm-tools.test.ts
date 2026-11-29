import { beforeEach, describe, expect, it } from 'vitest'

import {
  rhythmCheckTool,
  rhythmCreateTool,
  rhythmCurveTool,
  rhythmDeleteTool,
  rhythmListTool,
  rhythmReadTool,
  rhythmSyncTool,
  rhythmUpdateTool,
} from './rhythm-tools'
import type { ToolRuntime } from './types'
import { updateRhythmCard } from '../rhythm'
import { toTestDirectory } from '../fs/test-support'

/* ---------- 内存文件系统（与其他工具测试同款内联实现） ---------- */

type MemoryFileEntry = { kind: 'file'; name: string; content: string; lastModified: number }
type MemoryDirectoryEntry = { kind: 'directory'; name: string; entries: Map<string, MemoryEntry> }
type MemoryEntry = MemoryFileEntry | MemoryDirectoryEntry
type MemoryDirectoryHandle = FileSystemDirectoryHandle & { __entry: MemoryDirectoryEntry }

function createMemoryDirectory(name: string): MemoryDirectoryHandle {
  return createDirectoryHandle({ kind: 'directory', name, entries: new Map() })
}

function createDirectoryHandle(entry: MemoryDirectoryEntry): MemoryDirectoryHandle {
  return {
    kind: 'directory',
    name: entry.name,
    __entry: entry,
    async getDirectoryHandle(name: string, options?: FileSystemGetDirectoryOptions) {
      const current = entry.entries.get(name)
      if (current?.kind === 'directory') {
        return createDirectoryHandle(current)
      }
      if (current) {
        throw new DOMException(`Not a directory: ${name}`, 'TypeMismatchError')
      }
      if (!options?.create) {
        throw new DOMException(`Not found: ${name}`, 'NotFoundError')
      }
      const next: MemoryDirectoryEntry = { kind: 'directory', name, entries: new Map() }
      entry.entries.set(name, next)
      return createDirectoryHandle(next)
    },
    async getFileHandle(name: string, options?: FileSystemGetFileOptions) {
      const current = entry.entries.get(name)
      if (current?.kind === 'file') {
        return createFileHandle(current)
      }
      if (current) {
        throw new DOMException(`Not a file: ${name}`, 'TypeMismatchError')
      }
      if (!options?.create) {
        throw new DOMException(`Not found: ${name}`, 'NotFoundError')
      }
      const next: MemoryFileEntry = { kind: 'file', name, content: '', lastModified: Date.now() }
      entry.entries.set(name, next)
      return createFileHandle(next)
    },
    async removeEntry(name: string) {
      if (!entry.entries.delete(name)) {
        throw new DOMException(`Not found: ${name}`, 'NotFoundError')
      }
    },
    async *values() {
      for (const child of entry.entries.values()) {
        yield child.kind === 'directory' ? createDirectoryHandle(child) : createFileHandle(child)
      }
    },
  } as unknown as MemoryDirectoryHandle
}

function createFileHandle(entry: MemoryFileEntry): FileSystemFileHandle {
  return {
    kind: 'file',
    name: entry.name,
    async getFile() {
      return new File([entry.content], entry.name, { type: 'text/plain', lastModified: entry.lastModified })
    },
    async createWritable() {
      let nextContent = ''
      return {
        async write(data: string) {
          nextContent += data
        },
        async close() {
          entry.content = nextContent
          entry.lastModified = Date.now()
        },
      } as FileSystemWritableFileStream
    },
  } as FileSystemFileHandle
}

let root: MemoryDirectoryHandle

function runtime(): ToolRuntime {
  return { project: { fs: toTestDirectory(root) } as never }
}

beforeEach(() => {
  root = createMemoryDirectory('project')
})

/** 标准样例：第二卷/第083章，冲突 3 · 温馨 · 无钩 · 收获爽点 */
async function createSample() {
  return rhythmCreateTool.run(
    rhythmCreateTool.validateInput({
      chapterRef: '第二卷/第083章',
      plannedConflict: 3,
      plannedMood: '温馨',
      plannedHook: '无',
      plannedPayoff: '收获',
      intentBody: '大高潮后的喘息章，回家吃饭、整理战利品。',
    }),
    runtime(),
  )
}

describe('RhythmCreate', () => {
  it('规划节奏卡：卡名按章段生成、卷自动推导、产出文件变更与确认预览', async () => {
    const output = await createSample()

    expect(output.id).toBe('R-001')
    expect(output.name).toBe('第083章节奏')
    expect(output.sourcePath).toBe('rhythm/R-001-第083章节奏.md')
    expect(rhythmCreateTool.extractFileChange(output)).toEqual({ type: 'created', path: output.sourcePath })
    const confirmation = rhythmCreateTool.buildConfirmation(rhythmCreateTool.validateInput({
      chapterRef: '第二卷/第083章',
      plannedConflict: 3,
      plannedMood: '温馨',
      plannedHook: '无',
      plannedPayoff: '收获',
    }))!
    expect(confirmation.kind).toBe('create')
    expect(confirmation.content).toContain('冲突 3 · 温馨')
  })

  it('校验拦截：缺章节、冲突越界、非法枚举', () => {
    expect(() => rhythmCreateTool.validateInput({
      chapterRef: '', plannedConflict: 3, plannedMood: '温馨', plannedHook: '无', plannedPayoff: '收获',
    })).toThrow('关联章节不能为空')
    expect(() => rhythmCreateTool.validateInput({
      chapterRef: '第一卷/第001章', plannedConflict: 0, plannedMood: '温馨', plannedHook: '无', plannedPayoff: '收获',
    })).toThrow('1~10')
    expect(() => rhythmCreateTool.validateInput({
      chapterRef: '第一卷/第001章', plannedConflict: 3, plannedMood: '开心', plannedHook: '无', plannedPayoff: '收获',
    })).toThrow('plannedMood')
  })
})

describe('RhythmRead / RhythmList', () => {
  it('Read 返回计划值、正文三节与 contentHash；不存在的卡返回 notFound', async () => {
    const created = await createSample()
    const output = await rhythmReadTool.run(rhythmReadTool.validateInput({ id: created.id }), runtime())

    expect('notFound' in output && output.notFound).toBeFalsy()
    if (!('notFound' in output)) {
      expect(output.plannedConflict).toBe(3)
      expect(output.intentBody).toContain('喘息章')
      expect(output.contentHash).toBeTruthy()
      expect(output.actualConflict).toBeNull()
    }

    const missing = await rhythmReadTool.run(rhythmReadTool.validateInput({ id: 'R-999' }), runtime())
    expect('notFound' in missing && missing.notFound).toBe(true)
  })

  it('List 支持状态与章号范围筛选', async () => {
    await createSample() // R-001 第二卷/第083章 planned
    await rhythmCreateTool.run(rhythmCreateTool.validateInput({
      chapterRef: '第二卷/第090章',
      plannedConflict: 8, plannedMood: '紧张', plannedHook: '危机', plannedPayoff: '无',
    }), runtime())
    // R-001 回写实际值 → written
    await rhythmUpdateTool.run(rhythmUpdateTool.validateInput({ id: 'R-001', actualConflict: 3, actualMood: '温馨', actualHook: '无', actualPayoff: '收获' }), runtime())

    const all = await rhythmListTool.run(rhythmListTool.validateInput({}), runtime())
    expect(all.totalCount).toBe(2)

    const written = await rhythmListTool.run(rhythmListTool.validateInput({ status: 'written' }), runtime())
    expect(written.rhythm.map((card) => card.id)).toEqual(['R-001'])

    const range = await rhythmListTool.run(rhythmListTool.validateInput({ chapterFrom: 85, chapterTo: 95 }), runtime())
    expect(range.rhythm.map((card) => card.id)).toEqual(['R-002'])

    expect(() => rhythmListTool.validateInput({ chapterFrom: 95, chapterTo: 85 })).toThrow('chapterFrom')
  })
})

describe('RhythmUpdate', () => {
  it('回写实际值自动流转状态：阈值内 → written；不改 status 的计划值更新不碰状态', async () => {
    const created = await createSample()

    const plannedOnly = await rhythmUpdateTool.run(
      rhythmUpdateTool.validateInput({ id: created.id, plannedConflict: 4 }),
      runtime(),
    )
    expect(plannedOnly.status).toBe('planned')

    const written = await rhythmUpdateTool.run(
      rhythmUpdateTool.validateInput({ id: created.id, actualConflict: 4, actualMood: '温馨', actualHook: '无', actualPayoff: '收获' }),
      runtime(),
    )
    expect(written.status).toBe('written')
    expect(written.deviationFlag).toBe(false)
  })

  it('回写超阈值自动判偏差：状态 deviated 且带偏差说明', async () => {
    const created = await createSample()
    const output = await rhythmUpdateTool.run(
      rhythmUpdateTool.validateInput({ id: created.id, actualConflict: 7, actualMood: '温馨', actualHook: '悬念', actualPayoff: '收获' }),
      runtime(),
    )

    expect(output.status).toBe('deviated')
    expect(output.deviationFlag).toBe(true)
    expect(output.deviationNote).toContain('冲突强度偏差：计划 3 实际 7')
    expect(output.deviationNote).toContain('章末钩子翻转：计划 无 实际 悬念')
  })

  it('五项 actual_* 全清回到 planned（撤销回写）', async () => {
    const created = await createSample()
    await rhythmUpdateTool.run(
      rhythmUpdateTool.validateInput({ id: created.id, actualConflict: 3, actualMood: '温馨' }),
      runtime(),
    )
    const output = await rhythmUpdateTool.run(
      rhythmUpdateTool.validateInput({
        id: created.id,
        actualConflict: null, actualMood: null, actualHook: null, actualPayoff: null, actualNote: null,
      }),
      runtime(),
    )
    expect(output.status).toBe('planned')
    expect(output.deviationFlag).toBe(false)
  })

  it('更新正文三节必须带 expectedContentHash', async () => {
    const created = await createSample()
    expect(() => rhythmUpdateTool.validateInput({ id: created.id, intentBody: '新意图' }))
      .toThrow('expectedContentHash')
    expect(() => rhythmUpdateTool.validateInput({ id: created.id }))
      .toThrow('至少提供')
  })

  it('确认卡：改正文走预览分支；回写实际值注明系统自动判定', async () => {
    const bodyConfirmation = await rhythmUpdateTool.buildConfirmation(
      rhythmUpdateTool.validateInput({ id: 'R-001', intentBody: '新意图', expectedContentHash: 'x' }),
    )!
    expect(bodyConfirmation.kind).toBe('edit')
    expect(bodyConfirmation.newText).toContain('新意图')

    const actualConfirmation = await rhythmUpdateTool.buildConfirmation(
      rhythmUpdateTool.validateInput({ id: 'R-001', actualConflict: 7 }),
    )!
    expect(actualConfirmation.newText).toContain('系统自动判定')
  })
})

describe('RhythmDelete', () => {
  it('移入回收站并产出删除变更', async () => {
    const created = await createSample()
    const output = await rhythmDeleteTool.run(rhythmDeleteTool.validateInput({ id: created.id }), runtime())

    expect(output.trashPath.startsWith('.novel/trash/')).toBe(true)
    expect(rhythmDeleteTool.extractFileChange(output)).toMatchObject({ type: 'deleted', path: created.sourcePath })

    const list = await rhythmListTool.run(rhythmListTool.validateInput({}), runtime())
    expect(list.totalCount).toBe(0)
  })
})

describe('RhythmCheck / RhythmSync / RhythmCurve', () => {
  async function createThreeChapters() {
    // 082（前一章，回写实际值）、083（本章样例）、090（后一章）
    await rhythmCreateTool.run(rhythmCreateTool.validateInput({
      chapterRef: '第二卷/第082章',
      plannedConflict: 8, plannedMood: '紧张', plannedHook: '危机', plannedPayoff: '无',
    }), runtime())
    const current = await createSample() // 第083章
    await rhythmCreateTool.run(rhythmCreateTool.validateInput({
      chapterRef: '第二卷/第090章',
      plannedConflict: 6, plannedMood: '悬疑', plannedHook: '揭秘', plannedPayoff: '揭秘',
    }), runtime())
    await rhythmUpdateTool.run(rhythmUpdateTool.validateInput({
      id: 'R-001', actualConflict: 8, actualMood: '紧张', actualHook: '危机', actualPayoff: '无',
    }), runtime())
    return current
  }

  it('Check：本章计划 + 前一章实际值 + 后一章计划；无卡时前后章仍返回', async () => {
    await createThreeChapters()

    const output = await rhythmCheckTool.run(rhythmCheckTool.validateInput({ chapter: 83 }), runtime())
    expect(output.planned?.plannedConflict).toBe(3)
    expect(output.planned?.intentBody).toContain('喘息章')
    expect(output.previous?.chapterRef).toBe('第二卷/第082章')
    expect(output.previous?.actualConflict).toBe(8)
    expect(output.next?.chapterRef).toBe('第二卷/第090章')

    const missing = await rhythmCheckTool.run(rhythmCheckTool.validateInput({ chapter: 85 }), runtime())
    expect(missing.planned).toBeNull()
    expect(missing.previous?.chapterRef).toBe('第二卷/第083章')
    expect(missing.next?.chapterRef).toBe('第二卷/第090章')
    expect(missing.guidance).toContain('没有节奏卡')
  })

  it('Sync：组装回写提案上下文（contentHash + 阈值 + 规则）；无卡返回 notFound', async () => {
    await createThreeChapters()

    const output = await rhythmSyncTool.run(rhythmSyncTool.validateInput({ chapter: 83 }), runtime())
    expect('notFound' in output && output.notFound).toBeFalsy()
    if (!('notFound' in output)) {
      expect(output.plannedConflict).toBe(3)
      expect(output.conflictThreshold).toBe(3)
      expect(output.deviationRules).toContain('阈值 3')
      expect(output.deviationRules).toContain('有 ↔ 无')
      expect(output.contentHash).toBeTruthy()
      expect(output.guidance).toContain('RhythmUpdate')
    }

    const missing = await rhythmSyncTool.run(rhythmSyncTool.validateInput({ chapter: 85 }), runtime())
    expect('notFound' in missing && missing.notFound).toBe(true)
  })

  it('Curve：按章号升序返回计划/实际对照，范围过滤生效', async () => {
    await createThreeChapters()

    const all = await rhythmCurveTool.run(rhythmCurveTool.validateInput({}), runtime())
    expect(all.totalCount).toBe(3)
    expect(all.curve.map((card) => card.chapterRef)).toEqual(['第二卷/第082章', '第二卷/第083章', '第二卷/第090章'])
    expect(all.curve[0]!.actualConflict).toBe(8)
    expect(all.curve[1]!.actualConflict).toBeNull()

    const range = await rhythmCurveTool.run(rhythmCurveTool.validateInput({ chapterFrom: 83, chapterTo: 89 }), runtime())
    expect(range.totalCount).toBe(1)
    expect(range.curve[0]!.chapterRef).toBe('第二卷/第083章')

    expect(() => rhythmCurveTool.validateInput({ chapterFrom: 90, chapterTo: 80 })).toThrow('chapterFrom')
  })

  it('RhythmUpdate 的偏差阈值从项目设置读取（默认 3，可收紧到 1）', async () => {
    await createSample()
    // 默认阈值 3：|3-4|=1 不判偏差
    const defaultOutcome = await rhythmUpdateTool.run(
      rhythmUpdateTool.validateInput({ id: 'R-001', actualConflict: 4 }),
      runtime(),
    )
    expect(defaultOutcome.deviationFlag).toBe(false)

    // 收紧到 1：|3-4|=1 ≥ 1 判偏差（一章一卡：第二张样本用另一章）
    const strictRuntime = (): ToolRuntime => ({
      project: { fs: toTestDirectory(root), config: { settings: { rhythmDeviationThreshold: 1 } } } as never,
    })
    await rhythmCreateTool.run(
      rhythmCreateTool.validateInput({
        chapterRef: '第二卷/第084章',
        plannedConflict: 3,
        plannedMood: '温馨',
        plannedHook: '无',
        plannedPayoff: '收获',
      }),
      runtime(),
    )
    const strict = await rhythmUpdateTool.run(
      rhythmUpdateTool.validateInput({ id: 'R-002', actualConflict: 4 }),
      strictRuntime(),
    )
    expect(strict.deviationFlag).toBe(true)
  })
})

describe('判定来源保护（阶段 4 §五.4）', () => {
  it('RhythmUpdate 不接受作者校正 / 恢复自动参数', () => {
    expect(() => rhythmUpdateTool.validateInput({ id: 'R-001', authorJudgment: { status: 'written', deviationFlag: false } }))
      .toThrow('不接受判定来源参数')
    expect(() => rhythmUpdateTool.validateInput({ id: 'R-001', restoreAutoJudgment: true }))
      .toThrow('不接受判定来源参数')
  })

  it('Read 输出判定来源元数据（纯规划卡：auto / 无人工说明 / 未记录阈值）', async () => {
    await createSample()
    const output = await rhythmReadTool.run(rhythmReadTool.validateInput({ id: 'R-001' }), runtime())
    expect('notFound' in output && output.notFound).toBeFalsy()
    if (!('notFound' in output)) {
      expect(output.judgmentSource).toBe('auto')
      expect(output.authorDeviationNote).toBeNull()
      expect(output.lastJudgmentThreshold).toBeNull()
    }
  })

  it('List 行携带判定来源', async () => {
    await createSample()
    const list = await rhythmListTool.run(rhythmListTool.validateInput({}), runtime())
    expect(list.rhythm[0]!.judgmentSource).toBe('auto')
  })

  it('作者校正卡：Sync 带人工结论与重算提示；确认卡固定展示结论变化；仅自评不误称重算', async () => {
    await createSample()
    await rhythmUpdateTool.run(
      rhythmUpdateTool.validateInput({ id: 'R-001', actualConflict: 7 }),
      runtime(),
    )
    // 作者校正只能来自作者详情的明确操作（领域层直连，不走 AI 工具）
    await updateRhythmCard(runtime().project, {
      id: 'R-001',
      authorJudgment: { status: 'written', deviationFlag: false },
      conflictThreshold: 3,
    })

    const sync = await rhythmSyncTool.run(rhythmSyncTool.validateInput({ chapter: 83 }), runtime())
    expect('notFound' in sync && sync.notFound).toBeFalsy()
    if (!('notFound' in sync)) {
      expect(sync.judgmentSource).toBe('author')
      expect(sync.authorDeviationNote).toBeNull()
      expect(sync.lastJudgmentThreshold).toBe(3)
      expect(sync.guidance).toContain('作者校正结论（已写 · 无偏差）')
      expect(sync.guidance).toContain('回到自动判定')
      expect(sync.guidance).toContain('不在同一次回写里混改计划比较值')
    }

    // 实际比较值提案：确认界面固定展示「当前作者结论 → 按提案重算的自动结论」
    const confirmation = await rhythmUpdateTool.buildConfirmation(
      rhythmUpdateTool.validateInput({ id: 'R-001', actualConflict: 7, actualMood: '温馨' }),
      runtime().project,
    )!
    expect(confirmation.kind).toBe('edit')
    expect(confirmation.newText).toContain('当前作者结论（已写 · 无偏差）')
    expect(confirmation.newText).toContain('按本提案重算的自动结论（偏差 · 有偏差')
    expect(confirmation.newText).toContain('恢复自动判定')

    // 仅自评（非比较值）：确认文案不得声称会重算
    const noteOnly = await rhythmUpdateTool.buildConfirmation(
      rhythmUpdateTool.validateInput({ id: 'R-001', actualNote: '按作者口径' }),
      runtime().project,
    )!
    expect(noteOnly.newText).toContain('自评 （已填）')
    expect(noteOnly.newText).not.toContain('系统自动判定')
    expect(noteOnly.newText).not.toContain('恢复自动判定')
  })
})
