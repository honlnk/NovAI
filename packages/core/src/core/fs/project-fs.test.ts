import { describe, expect, it } from 'vitest'
import { createMemoryDirectory, createMemoryStorage } from '@novai/storage'

import { createDefaultConfig, DEFAULT_ELEMENT_SCHEMA } from '../project/defaults'
import {
  createProject,
  inspectProject,
  loadProject,
  readElementSchema,
  readOutlinePrompt,
  readProjectConfig,
  repairProject,
  STRUCTURE_STEP_COUNTS,
  writeProjectConfig,
} from './project-fs'
import { setStorage } from './storage'
import type { ProjectLoadProgress, ProjectLoadReporter, TreeNode } from '../../types/project'

describe('project fs repair', () => {
  it('does not recreate the default outline template after it has been deleted or renamed', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: {
      ...MINIMAL_FILES,
      'prompts/scenes/renamed-scene.md': '# Renamed Scene Prompt',
    } })

    const project = await repairProject(fs)

    expect(project.tree).toContainEqual(expect.objectContaining({
      kind: 'directory',
      path: 'prompts',
    }))
    // 旧 scenes/ 目录随打开迁移为 outlines/（内容不动），默认模板不会被重建
    await expect(fs.readText('prompts/outlines/outline-001.md')).rejects.toMatchObject({ code: 'not-found' })
    await expect(fs.readText('prompts/outlines/renamed-scene.md')).resolves.toBe('# Renamed Scene Prompt')
  })

  it('要素规范 ELEMENT.md：缺失时补默认内容，已有版本（含用户修改）不覆盖', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: MINIMAL_FILES })

    // 缺失 → 修复补齐默认规范
    await repairProject(fs)
    await expect(fs.readText('prompts/ELEMENT.md')).resolves.toBe(DEFAULT_ELEMENT_SCHEMA)
    await expect(readElementSchema(fs)).resolves.toBe(DEFAULT_ELEMENT_SCHEMA)

    // 已有（用户改过）→ 不覆盖
    await fs.writeText('prompts/ELEMENT.md', '# 我自己定的规范')
    await repairProject(fs)
    await expect(readElementSchema(fs)).resolves.toBe('# 我自己定的规范')
  })

  it('readElementSchema：文件不存在返回空串不抛错', async () => {
    const fs = createMemoryDirectory({ name: 'novel' })
    await expect(readElementSchema(fs)).resolves.toBe('')
  })
})

describe('project config 数值钳制', () => {
  it('越界值钳到 UI 边界，非法值回退默认；agentMaxTurns 钳 0-50', async () => {
    const fs = createMemoryDirectory({ name: 'novel' })
    const config = createDefaultConfig('novel')
    const saved = await writeProjectConfig(fs, {
      ...config,
      rerank: { ...config.rerank, topN: 0 },
      completion: { ...config.completion, debounceMs: 10, maxTokens: 9999 },
      settings: {
        ...config.settings,
        ragCandidateLimit: -3,
        ragContextMaxItems: 500,
        conversationTokenLimit: 5, // v1 残留值：normalize 丢弃不写回（字段退役）
        compressionKeepRecentTurns: 0,
        agentMaxTurns: 0,
      },
    } as never)

    expect(saved.settings.conversationTokenLimit).toBeUndefined()
    expect(saved.settings.compressionKeepRecentTurns).toBe(1)
    expect(saved.settings.ragCandidateLimit).toBe(1)
    expect(saved.settings.ragContextMaxItems).toBe(50)
    expect(saved.completion.debounceMs).toBe(200)
    expect(saved.completion.maxTokens).toBe(256)
    expect(saved.rerank.topN).toBe(1)
    expect(saved.settings.agentMaxTurns).toBe(0)

    // 上限方向也钳
    const savedHigh = await writeProjectConfig(fs, {
      ...config,
      settings: {
        ...config.settings,
        conversationTokenLimit: 999999, // v1 残留值随写盘丢弃
        compressionKeepRecentTurns: 100,
      },
    })
    expect(savedHigh.settings.conversationTokenLimit).toBeUndefined()
    expect(savedHigh.settings.compressionKeepRecentTurns).toBe(20)
  })

  it('agentMaxTurns 迁移：旧版出厂默认 8 → 0（不限），显式值保留，缺省补 0', async () => {
    const fs = createMemoryDirectory({ name: 'novel' })

    // 旧项目持久化的 8（旧版出厂默认）→ 按 0 处理，升级后不再每 8 轮被打断
    await fs.writeText('novel.config.json', JSON.stringify({
      settings: { agentMaxTurns: 8 },
    }))
    expect((await readProjectConfig(fs)).settings.agentMaxTurns).toBe(0)

    // 用户显式选过的其他值尊重保留
    await fs.writeText('novel.config.json', JSON.stringify({
      settings: { agentMaxTurns: 5 },
    }))
    expect((await readProjectConfig(fs)).settings.agentMaxTurns).toBe(5)

    // 缺字段照旧补默认 0；非法值回退 0
    await fs.writeText('novel.config.json', JSON.stringify({ settings: {} }))
    expect((await readProjectConfig(fs)).settings.agentMaxTurns).toBe(0)
    await fs.writeText('novel.config.json', JSON.stringify({
      settings: { agentMaxTurns: 'abc' },
    }))
    expect((await readProjectConfig(fs)).settings.agentMaxTurns).toBe(0)

    // 越界显式值钳到 0-50
    await fs.writeText('novel.config.json', JSON.stringify({
      settings: { agentMaxTurns: 999 },
    }))
    expect((await readProjectConfig(fs)).settings.agentMaxTurns).toBe(50)
  })

  it('JSON 里的非数值（null/字符串/缺失）回退默认值', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: {
      'novel.config.json': JSON.stringify({
        settings: {
          conversationTokenLimit: null,
          compressionKeepRecentTurns: 'abc',
          ragCandidateLimit: 30,
        },
      }),
    } })

    const config = await readProjectConfig(fs)

    expect(config.settings.conversationTokenLimit).toBeUndefined()
    expect(config.settings.compressionKeepRecentTurns).toBe(5)
    expect(config.settings.ragCandidateLimit).toBe(30)
  })

  it('权限档位：旧配置缺字段回填默认档，非法值回退默认档', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: {
      'novel.config.json': JSON.stringify({ settings: {} }),
    } })

    const config = await readProjectConfig(fs)
    expect(config.settings.permissionPreset).toBe('chapter-material')
    await writeProjectConfig(fs, {
      ...config,
      settings: { ...config.settings, permissionPreset: 'nonsense' as never },
    })
    expect((await readProjectConfig(fs)).settings.permissionPreset).toBe('chapter-material')

    // 合法档位原样保留
    await writeProjectConfig(fs, {
      ...config,
      settings: { ...config.settings, permissionPreset: 'review' },
    })
    expect((await readProjectConfig(fs)).settings.permissionPreset).toBe('review')
  })
})

describe('要素管理员覆盖块归一化（Phase 2 计划 D2/D3）', () => {
  it('无 elementManager 块 → 保持 undefined（全继承，不主动写入默认值）', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: {
      'novel.config.json': JSON.stringify({ settings: {} }),
    } })

    const config = await readProjectConfig(fs)
    expect(config.elementManager).toBeUndefined()
  })

  it('v1 llm 覆盖随迁移变 model 引用（§7）：无匹配供应商 → 新建自定义供应商再引用；档位非法剔除', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: {
      'novel.config.json': JSON.stringify({
        elementManager: {
          llm: {
            baseUrl: 'https://strong.example.com', apiKey: 'k', model: 'claude-x',
            protocol: 'anthropic', reasoningEffort: 'max',
          },
          permissionPreset: 'material',
        },
      }),
    } })

    const config = await readProjectConfig(fs)
    // 无协议+地址+Key 都一致的供应商 → 新建自定义供应商并引用
    expect(config.elementManager?.model).toEqual({
      providerId: 'custom-provider-element', modelId: 'claude-x', reasoningLevel: 'max',
    })
    expect(config.elementManager?.permissionPreset).toBe('material')
    const referenced = config.models.providers.find((p) => p.providerId === 'custom-provider-element')
    expect(referenced?.api).toEqual({ type: 'anthropic', baseUrl: 'https://strong.example.com' })
    expect(referenced?.apiKey).toBe('k')
    expect(referenced?.models.map((m) => m.modelId)).toEqual(['claude-x'])

    // 非法思考档剔除（无键 → 合成时继承主档）
    await fs.writeText('novel.config.json', JSON.stringify({
      elementManager: {
        llm: {
          baseUrl: 'https://x.com', apiKey: 'k', model: 'm',
          protocol: 'openai', reasoningEffort: 'always' as never,
        },
      },
    }))
    const stripped = await readProjectConfig(fs)
    expect(stripped.elementManager?.model).toEqual({
      providerId: 'custom-provider-element', modelId: 'm',
    })
  })

  it('llm 覆盖残缺（缺必填/协议非法）→ 整组剔除回退继承；preset 合法则保留', async () => {
    const fs = createMemoryDirectory({ name: 'novel' })

    // 缺 model
    await fs.writeText('novel.config.json', JSON.stringify({
      elementManager: {
        llm: { baseUrl: 'https://x.com', apiKey: 'k', protocol: 'openai' },
        permissionPreset: 'full',
      },
    }))
    let config = await readProjectConfig(fs)
    expect(config.elementManager?.llm).toBeUndefined()
    expect(config.elementManager?.permissionPreset).toBe('full')

    // 协议非法（防半覆盖拼出无效组合）
    await fs.writeText('novel.config.json', JSON.stringify({
      elementManager: {
        llm: { baseUrl: 'https://x.com', apiKey: 'k', model: 'm', protocol: 'grpc' as never },
      },
    }))
    config = await readProjectConfig(fs)
    expect(config.elementManager).toBeUndefined()
  })

  it('permissionPreset 非三档值剔除（chapter/chapter-material 对要素管理员无意义，非法串同理）', async () => {
    const fs = createMemoryDirectory({ name: 'novel' })

    for (const preset of ['chapter', 'chapter-material', 'nonsense']) {
      await fs.writeText('novel.config.json', JSON.stringify({
        elementManager: { permissionPreset: preset as never },
      }))
      const config = await readProjectConfig(fs)
      expect(config.elementManager).toBeUndefined()
    }
  })
})

describe('scenes→outlines 迁移（W3）', () => {
  it('打开旧项目：scenes/ 文件搬进 outlines/（内容不动）、目录删除、config 路径与旧字段名映射', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: LEGACY_FILES })

    const project = await loadProject(fs)

    // 文件迁移且内容不动
    await expect(fs.readText('prompts/outlines/main.md')).resolves.toBe('# 主线大纲')
    await expect(fs.readText('prompts/outlines/scene-001.md')).resolves.toContain('# Scene Prompt')
    // scenes/ 目录搬空后删除
    await expect(fs.readText('prompts/scenes/main.md')).rejects.toMatchObject({ code: 'not-found' })
    // config：旧字段名 + scenes/ 前缀 → activeOutlinePath + outlines/ 前缀，且已写回盘
    expect(project.config.settings.activeOutlinePath).toBe('prompts/outlines/main.md')
    const writtenConfig = await readProjectConfig(fs)
    expect(writtenConfig.settings.activeOutlinePath).toBe('prompts/outlines/main.md')
    // 旧字段名随写回丢弃（真机验证发现 ...spread 曾把它原样带回）
    expect((writtenConfig.settings as Record<string, unknown>).activeScenePromptPath).toBeUndefined()
    // outlines/ 下的文件可按新路径读到
    await expect(readOutlinePrompt(fs, 'prompts/outlines/main.md')).resolves.toBe('# 主线大纲')
    // 旧路径不再命中（readOutlinePrompt 只认 outlines/ 前缀）
    await expect(readOutlinePrompt(fs, 'prompts/scenes/main.md')).resolves.toBe('')
  })

  it('幂等：再次打开不重复迁移、状态稳定', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: LEGACY_FILES })

    await loadProject(fs)
    const second = await loadProject(fs)

    expect(second.config.settings.activeOutlinePath).toBe('prompts/outlines/main.md')
    await expect(fs.readText('prompts/outlines/main.md')).resolves.toBe('# 主线大纲')
    await expect(fs.readText('prompts/outlines/scene-001.md')).resolves.toContain('# Scene Prompt')
  })

  it('同名冲突：outlines/ 已有同名文件时 scenes/ 原文件保留、目录不删', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: {
      ...LEGACY_FILES,
      'prompts/outlines/main.md': '# 已存在的大纲',
    } })

    await loadProject(fs)

    // 冲突文件不覆盖
    await expect(fs.readText('prompts/outlines/main.md')).resolves.toBe('# 已存在的大纲')
    // 无冲突的照常搬走；scenes 里只剩冲突文件、目录保留
    await expect(fs.readText('prompts/scenes/main.md')).resolves.toBe('# 主线大纲')
    await expect(fs.readText('prompts/scenes/scene-001.md')).rejects.toMatchObject({ code: 'not-found' })
  })

  it('config 归一化：旧字段/前缀随读随映射，null 与非法值归一', async () => {
    const fs = createMemoryDirectory({ name: 'novel' })

    // 新字段名 + 旧前缀（迁移中途态）也会被归一
    await fs.writeText('novel.config.json', JSON.stringify({
      settings: { activeOutlinePath: 'prompts/scenes/keep.md' },
    }))
    expect((await readProjectConfig(fs)).settings.activeOutlinePath).toBe('prompts/outlines/keep.md')

    // 缺省 / null / 非字符串
    await fs.writeText('novel.config.json', JSON.stringify({ settings: {} }))
    expect((await readProjectConfig(fs)).settings.activeOutlinePath).toBeNull()
    await fs.writeText('novel.config.json', JSON.stringify({ settings: { activeScenePromptPath: null } }))
    expect((await readProjectConfig(fs)).settings.activeOutlinePath).toBeNull()
    await fs.writeText('novel.config.json', JSON.stringify({ settings: { activeScenePromptPath: 42 } }))
    expect((await readProjectConfig(fs)).settings.activeOutlinePath).toBeNull()
  })
})

/* ---------- 打开类动作的进度上报 */

describe('project fs load progress', () => {
  it('各段步数是验收口径，不得随意增减', () => {
    expect(STRUCTURE_STEP_COUNTS).toEqual({ inspect: 9, repair: 17, create: 18, load: 3 })
  })

  it('repairProject：结构阶段从 0 报到 20（修复 17 + 读取 3），之后才进入扫描', async () => {
    const fs = minimalProject({
      'chapters/chapter-001.md': '# 第一章',
      'elements/characters/主角.md': '# 主角',
    })

    const { events, result } = await collectProgress((onProgress) => repairProject(fs, onProgress))

    const structure = events.filter((event) => event.phase === 'structure')
    // 起点 + 20 步 = 21 次；每一步的总量都是 20
    expect(structure.map((event) => event.current)).toEqual(countUp(0, 20))
    expect(new Set(structure.map((event) => event.total))).toEqual(new Set([20]))
    // 起点不带路径；之后每一步带刚处理完的路径
    expect(structure[0].currentPath).toBeUndefined()
    expect(structure.slice(1).map((event) => event.currentPath)).toEqual([
      'chapters',
      'elements',
      'elements/characters',
      'elements/locations',
      'elements/entities',
      'elements/plots',
      'elements/worldbuilding',
      'prompts',
      'prompts/outlines',
      'plans',
      '.novel',
      '.novel/logs',
      'novel.config.json',
      '.novel/manifest.json',
      'prompts/system.md',
      'prompts/NovAI.md',
      'prompts/ELEMENT.md',
      'prompts/scenes',
      'novel.config.json',
      '.novel/manifest.json',
    ])

    // 结构阶段全部报完才开始扫描，两段不交错
    const scan = events.filter((event) => event.phase === 'scan')
    expect(events).toHaveLength(structure.length + scan.length)
    expect(events[structure.length].phase).toBe('scan')

    // 扫描：每发现一个条目上报一次，计数从第一个条目起逐条加一
    expect(scan[0]).toMatchObject(
      scan[0].files === 1 ? { files: 1, directories: 0 } : { files: 0, directories: 1 },
    )
    expect(scan.every((event, index) => index === 0 || isOneMoreEntry(event, scan[index - 1]))).toBe(true)
    expect(scan.every((event) => typeof event.currentPath === 'string')).toBe(true)
    // 最终计数与文件树的节点数一致
    expect(scan.at(-1)).toMatchObject(countTreeNodes(result.tree))
  })

  it('扫描：发现文件夹时切到该文件夹，发现文件时是它所在的目录', async () => {
    const fs = minimalProject({ 'prompts/outlines/outline-001.md': '# 大纲' })

    const { events } = await collectProgress((onProgress) => loadProject(fs, onProgress))

    expect(events.filter((event) => event.phase === 'scan').map((event) => ({
      files: event.files,
      directories: event.directories,
      currentPath: event.currentPath,
    }))).toEqual([
      { files: 1, directories: 0, currentPath: '' },
      { files: 1, directories: 1, currentPath: '.novel' },
      { files: 2, directories: 1, currentPath: '.novel' },
      { files: 2, directories: 2, currentPath: 'prompts' },
      { files: 3, directories: 2, currentPath: 'prompts' },
      { files: 3, directories: 3, currentPath: 'prompts/outlines' },
      { files: 4, directories: 3, currentPath: 'prompts/outlines' },
    ])
  })

  it('loadProject 单独调用：读取 3 步从 0 报到 3', async () => {
    const fs = minimalProject()

    const { events } = await collectProgress((onProgress) => loadProject(fs, onProgress))

    const structure = events.filter((event) => event.phase === 'structure')
    expect(structure.map((event) => event.current)).toEqual([0, 1, 2, 3])
    expect(structure.every((event) => event.total === 3)).toBe(true)
    expect(structure.slice(1).map((event) => event.currentPath)).toEqual([
      'prompts/scenes',
      'novel.config.json',
      '.novel/manifest.json',
    ])
  })

  it('loadProject 接在修复段之后：接着 17 报到 20，不重复报起点', async () => {
    const fs = minimalProject()

    const { events } = await collectProgress((onProgress) =>
      loadProject(fs, onProgress, { offset: 17, total: 20 }))

    const structure = events.filter((event) => event.phase === 'structure')
    expect(structure.map((event) => event.current)).toEqual([18, 19, 20])
    expect(structure.every((event) => event.total === 20)).toBe(true)
  })

  it('inspectProject：结构体检 9 步从 0 报到 9', async () => {
    const fs = minimalProject()

    const { events } = await collectProgress((onProgress) => inspectProject(fs, onProgress))

    // 最小项目缺章节等目录：体检照常走完 9 步，不因发现问题而提前结束
    expect(events.map((event) => event.current)).toEqual(countUp(0, 9))
    expect(events.every((event) => event.phase === 'structure' && event.total === 9)).toBe(true)
    expect(events.slice(1).map((event) => event.currentPath)).toEqual([
      'novel.config.json',
      'novel.config.json',
      '.novel/manifest.json',
      '.novel/manifest.json',
      'prompts/system.md',
      'prompts/outlines',
      'chapters',
      'elements',
      '.novel',
    ])
  })

  it('inspectProject 接在多段动作开头：按传入的总量上报，下一步报 1', async () => {
    const fs = minimalProject()

    const { events } = await collectProgress((onProgress) =>
      inspectProject(fs, onProgress, { offset: 0, total: 29 }))

    expect(events.map((event) => event.current)).toEqual(countUp(0, 9))
    expect(events.every((event) => event.total === 29)).toBe(true)
  })

  it('inspectProject 接在别的段之后：从 9 接着报到 18，不重复报起点', async () => {
    const fs = minimalProject()

    const { events } = await collectProgress((onProgress) =>
      inspectProject(fs, onProgress, { offset: 9, total: 29 }))

    expect(events.map((event) => event.current)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18])
    expect(events.every((event) => event.total === 29)).toBe(true)
  })

  it('createProject：先报等待授权，结构阶段从 0 报到 21（创建 18 + 读取 3）', async () => {
    const parent = createMemoryDirectory({ name: 'books' })
    setStorage(createMemoryStorage({ pick: () => parent }))

    try {
      const { events, result } = await collectProgress((onProgress) => createProject('我的小说', onProgress))

      expect(events[0]).toEqual({ phase: 'permission' })
      const structure = events.filter((event) => event.phase === 'structure')
      expect(structure.map((event) => event.current)).toEqual(countUp(0, 21))
      expect(new Set(structure.map((event) => event.total))).toEqual(new Set([21]))
      expect(structure.slice(13, 19).map((event) => event.currentPath)).toEqual([
        'novel.config.json',
        '.novel/manifest.json',
        'prompts/system.md',
        'prompts/outlines/outline-001.md',
        'prompts/NovAI.md',
        'prompts/ELEMENT.md',
      ])
      expect(events.at(-1)?.phase).toBe('scan')
      expect(events.at(-1)).toMatchObject(countTreeNodes(result.tree))

      expect(result.name).toBe('我的小说')
      expect((await parent.list()).map((entry) => entry.name)).toEqual(['我的小说'])
    } finally {
      setStorage(undefined)
    }
  })
})

/** 最小项目：配置、清单、系统提示词。 */
const MINIMAL_FILES = {
  'novel.config.json': JSON.stringify({
    project: { name: 'Test Novel', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  }),
  '.novel/manifest.json': JSON.stringify({
    projectId: 'test-project',
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastOpenedAt: '2026-01-01T00:00:00.000Z',
  }),
  'prompts/system.md': '# System Prompt',
}

/** 迁移前的旧项目：大纲放在 prompts/scenes/，配置里还是旧字段名。 */
const LEGACY_FILES = {
  'novel.config.json': JSON.stringify({
    project: { name: 'novel', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    settings: { activeScenePromptPath: 'prompts/scenes/main.md' },
  }),
  '.novel/manifest.json': JSON.stringify({
    projectId: 'p1', version: 1, createdAt: '2026-01-01T00:00:00.000Z', lastOpenedAt: '2026-01-01T00:00:00.000Z',
  }),
  'prompts/system.md': '# System Prompt',
  'prompts/scenes/main.md': '# 主线大纲',
  'prompts/scenes/scene-001.md': '# Scene Prompt\n\n在这里为具体章节记录本场景目标、冲突、登场人物与氛围。',
}

/** 最小项目目录，外加调用方给的文件。 */
function minimalProject(extra: Record<string, string> = {}) {
  return createMemoryDirectory({ name: 'novel', files: { ...MINIMAL_FILES, ...extra } })
}

/** 执行动作并收集全部进度事件。 */
async function collectProgress<T>(run: (onProgress: ProjectLoadReporter) => Promise<T>) {
  const events: ProjectLoadProgress[] = []
  const result = await run((progress) => events.push(progress))
  return { events, result }
}

/** `[from, from + 1, …, to]`。 */
function countUp(from: number, to: number) {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index)
}

/** 相比上一条事件，恰好多发现了一个条目（文件或文件夹二选一）。 */
function isOneMoreEntry(event: ProjectLoadProgress, previous: ProjectLoadProgress) {
  const fileDelta = (event.files ?? 0) - (previous.files ?? 0)
  const directoryDelta = (event.directories ?? 0) - (previous.directories ?? 0)
  return (fileDelta === 1 && directoryDelta === 0) || (fileDelta === 0 && directoryDelta === 1)
}

function countTreeNodes(nodes: TreeNode[]): { files: number; directories: number } {
  return nodes.reduce(
    (counts, node) => {
      const own = node.kind === 'directory'
        ? { files: 0, directories: 1 }
        : { files: 1, directories: 0 }
      const nested = node.children ? countTreeNodes(node.children) : { files: 0, directories: 0 }
      return {
        files: counts.files + own.files + nested.files,
        directories: counts.directories + own.directories + nested.directories,
      }
    },
    { files: 0, directories: 0 },
  )
}
