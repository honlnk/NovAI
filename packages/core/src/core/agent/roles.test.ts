import { describe, expect, it } from 'vitest'

import { AGENT_ROLES, getAgentRole, listAgentRoles, syncConstraintDocReminder } from './roles'
import { buildAgentSystemPrompt, buildAgentUserContext } from './prompt'
import { buildElementManagerSystemPrompt, mergeElementManagerOverrides } from './element-manager'
import { isAgentToolName } from './tools'
import { createModelView, insertAfterSystem } from './model-view'
import type { ChatSessionState } from '../../types/chat'
import type { ProjectConfig, ProjectSnapshot } from '../../types/project'

/**
 * 角色注册表测试（《角色注册机制施工计划》W1 验收）：
 * - 注册表可列出两个角色，取声明缺省归主角色；
 * - 主角色声明与重构前的硬编码装配完全等价（system prompt / 用户上下文包装 / 工具面）；
 * - 要素管理员声明白名单无委派工具（防递归）、约束文档与配置覆盖声明就位。
 */

const stubProject = {
  id: 'proj-roles',
  name: '角色测试项目',
  fs: {},
} as unknown as ProjectSnapshot

function toolNames(tools: Record<string, unknown>): string[] {
  return Object.keys(tools)
}

describe('角色注册表', () => {
  it('列出两个注册角色，id 唯一', () => {
    const roles = listAgentRoles()
    expect(roles.map((role) => role.id)).toEqual(['main', 'element-manager'])
    expect(new Set(roles.map((role) => role.id)).size).toBe(roles.length)
  })

  it('未指定角色（缺省）取主角色；空串/null 同样归主角色', () => {
    expect(getAgentRole(undefined).id).toBe('main')
    expect(getAgentRole(null).id).toBe('main')
    expect(getAgentRole('').id).toBe('main')
  })

  it('按 id 取声明；未知角色抛错', () => {
    expect(getAgentRole('element-manager').id).toBe('element-manager')
    expect(() => getAgentRole('nobody' as never)).toThrow('未知角色')
  })

  it('注册表键与角色声明 id 一致', () => {
    for (const role of listAgentRoles()) {
      expect(AGENT_ROLES[role.id].id).toBe(role.id)
    }
  })
})

describe('主角色声明与重构前装配等价', () => {
  it('buildSystemPrompt 与 buildAgentSystemPrompt 同参输出一致', () => {
    const input = { model: 'deepseek-chat', systemPrompt: '自定义硬约束' }
    expect(AGENT_ROLES.main.buildSystemPrompt(input)).toBe(buildAgentSystemPrompt(input))
  })

  it('wrapUserContent 与 buildAgentUserContext 同参输出一致', () => {
    const input = {
      instruction: '写第一章',
      quote: '引用内容',
      project: stubProject,
      target: null,
    }
    expect(AGENT_ROLES.main.wrapUserContent(input)).toBe(buildAgentUserContext(input))
  })

  it('工具面 = 全量工具 + 委派工具 + 主动提问工具（主角色专属装配）', () => {
    const expectedFull = [
      'ReadFile', 'EditFile', 'CreateFile', 'RenameFile', 'DeleteFile',
      'ListDirectory', 'FindFiles', 'SearchFiles', 'RagSearch', 'LoadElements', 'LoadSkill',
      'ListPlans', 'ReadPlan', 'CreatePlan', 'UpdatePlan', 'DeletePlan',
      'ListForeshadowing', 'ReadForeshadowing', 'ReadForeshadowingForPlanning',
      'CreateForeshadowing', 'UpdateForeshadowing', 'DeleteForeshadowing',
      'ForeshadowingCheck', 'ForeshadowingSync',
      'RhythmList', 'RhythmRead', 'RhythmCreate', 'RhythmUpdate', 'RhythmDelete',
      'RhythmCheck', 'RhythmSync', 'RhythmCurve',
      'RelationList', 'RelationRead', 'RelationCreate', 'RelationUpdate', 'RelationDelete',
      'RelationQuery', 'RelationCheck',
      'TimelineList', 'TimelineRead', 'TimelineCreatePoint', 'TimelineCreateSpan',
      'TimelineUpdate', 'TimelineDelete',
      'GetFileChangeHistory',
      'WebSearch', 'WebFetch', 'KnowledgeLookup',
    ]
    const tools = AGENT_ROLES.main.createTools()
    const names = toolNames(tools)
    expect(names).toEqual([...expectedFull, 'DelegateToElementManager', 'AskUserQuestion'])
    for (const name of names) {
      expect(isAgentToolName(name)).toBe(true)
    }
    // context 是委派工具/提问工具的运行态（confirm/signal/事件转发），不传也能装配（测试/纯装配场景）
    expect(AGENT_ROLES.main.createTools({})).toHaveProperty('DelegateToElementManager')
    expect(AGENT_ROLES.main.createTools({})).toHaveProperty('AskUserQuestion')
  })

  it('注入面声明：项目记忆与大纲都注入；不可被委派', () => {
    expect(AGENT_ROLES.main.injectNovaiOverview).toBe(true)
    expect(AGENT_ROLES.main.injectOutline).toBe(true)
    expect(AGENT_ROLES.main.injectElementCatalog).toBe(true)
    expect(AGENT_ROLES.main.injectSkillCatalog).toBe(true)
    expect(AGENT_ROLES.main.delegatable).toBe(false)
    expect(AGENT_ROLES.main.constraintDoc).toBeUndefined()
    expect(AGENT_ROLES.main.mergeConfig).toBeUndefined()
  })
})

describe('要素管理员角色声明', () => {
  it('buildSystemPrompt 与 buildElementManagerSystemPrompt 同参输出一致（system.md 被忽略）', () => {
    const viaRole = AGENT_ROLES['element-manager'].buildSystemPrompt({
      model: 'qwen-max',
      systemPrompt: '主角色的 system.md 不进要素管理员上下文',
    })
    expect(viaRole).toBe(buildElementManagerSystemPrompt({ model: 'qwen-max' }))
  })

  it('工具面 = 白名单七件（无委派工具防递归，也无主动提问工具——要素管理员不问用户）', () => {
    const names = toolNames(AGENT_ROLES['element-manager'].createTools())
    expect(names.sort()).toEqual([
      'CreateFile', 'EditFile', 'FindFiles', 'ListDirectory',
      'RagSearch', 'ReadFile', 'RenameFile',
    ])
    expect(names).not.toContain('DelegateToElementManager')
    expect(names).not.toContain('AskUserQuestion')
    expect(names).not.toContain('DeleteFile')
    expect(names).not.toContain('WebSearch')
  })

  it('wrapUserContent 走裸文本（不包主角色用户上下文）', () => {
    expect(AGENT_ROLES['element-manager'].wrapUserContent({
      instruction: '整理要素库',
      project: stubProject,
      target: null,
    })).toBe('整理要素库')
  })

  it('注入面声明：不注入项目记忆与大纲；可被委派；有约束文档', () => {
    const role = AGENT_ROLES['element-manager']
    expect(role.injectNovaiOverview).toBe(false)
    expect(role.injectOutline).toBe(false)
    expect(role.injectElementCatalog).toBe(false)
    expect(role.injectSkillCatalog).toBe(false)
    expect(role.delegatable).toBe(true)
    expect(role.constraintDoc?.path).toBe('prompts/ELEMENT.md')
  })

  it('mergeConfig 声明指向要素管理员配置合成（覆盖生效、无覆盖块原样返回）', () => {
    const base = {
      models: {
    providers: [{
      providerId: 'provider-1',
      name: '测试供应商',
      enabled: true,
      api: { type: 'openai', baseUrl: 'https://a' },
      apiKey: 'k',
      models: [{ modelId: 'main-model', enabled: true, useRecommendedConfig: true, config: {} }],
    }],
    selection: { providerId: 'provider-1', modelId: 'main-model', reasoningLevel: 'disabled' },
  },
      settings: { permissionPreset: 'default' },
    } as unknown as ProjectConfig
    const withOverride = {
      ...base,
      elementManager: {
        model: { providerId: 'provider-1', modelId: 'main-model' },
        permissionPreset: 'readonly',
      },
    } as unknown as ProjectConfig

    expect(AGENT_ROLES['element-manager'].mergeConfig).toBe(mergeElementManagerOverrides)
    expect(AGENT_ROLES['element-manager'].mergeConfig!(base)).toBe(base)
    const merged = AGENT_ROLES['element-manager'].mergeConfig!(withOverride)
    // D14：model 覆盖替换 selection（引用已配置模型）；档位跟随主 Agent 当前档位
    expect(merged.models.selection?.providerId).toBe('provider-1')
    expect(merged.models.selection?.modelId).toBe('main-model')
    expect(merged.settings.permissionPreset).toBe('readonly')
  })
})

describe('约束文档 reminder 同步（syncConstraintDocReminder）', () => {
  const doc = AGENT_ROLES['element-manager'].constraintDoc!

  function buildSession(): ChatSessionState {
    return { modelView: createModelView() } as ChatSessionState
  }

  function userContents(view: ReturnType<typeof createModelView>): string[] {
    return view.messages.filter((message) => message.role === 'user').map((message) => message.content)
  }

  it('首轮注入：system 之后、先于既有用户消息，digest 记入会话', () => {
    const session = buildSession()
    const view = session.modelView!
    view.messages = [{ role: 'system', content: 'system' }]
    insertAfterSystem(view, { role: 'user', content: '任务' })

    syncConstraintDocReminder({ view, session, doc, content: '# 规范' })

    expect(userContents(view)).toEqual([doc.buildReminder('# 规范'), '任务'])
    expect(session.constraintDocDigest).toBeTruthy()
  })

  it('内容不变不重复注入；内容变化原地替换（新旧不共存）', () => {
    const session = buildSession()
    const view = session.modelView!

    syncConstraintDocReminder({ view, session, doc, content: '# 规范 v1' })
    const afterFirst = view.messages.length
    syncConstraintDocReminder({ view, session, doc, content: '# 规范 v1' })
    expect(view.messages).toHaveLength(afterFirst)

    syncConstraintDocReminder({ view, session, doc, content: '# 规范 v2' })
    const contents = userContents(view)
    expect(contents).toHaveLength(1)
    expect(contents[0]).toContain('规范 v2')
    expect(contents[0]).not.toContain('规范 v1')
  })

  it('被压缩吞掉后（视图中无 reminder）自动重插', () => {
    const session = buildSession()
    const view = session.modelView!

    syncConstraintDocReminder({ view, session, doc, content: '# 规范' })
    expect(userContents(view)).toHaveLength(1)

    // 模拟压缩吞掉 reminder（只留 system 与任务）
    view.messages = view.messages.filter((message) => !message.content.includes(doc.path))
    syncConstraintDocReminder({ view, session, doc, content: '# 规范' })
    expect(userContents(view)).toHaveLength(1)
    expect(userContents(view)[0]).toContain('# 规范')
  })

  it('文件缺失时注入 missingNote 兜底（不阻塞运行）', () => {
    const session = buildSession()
    const view = session.modelView!

    syncConstraintDocReminder({ view, session, doc, content: null })
    syncConstraintDocReminder({ view, session, doc, content: '' })

    const contents = userContents(view)
    expect(contents).toHaveLength(1)
    expect(contents[0]).toContain(doc.missingNote)
  })
})
