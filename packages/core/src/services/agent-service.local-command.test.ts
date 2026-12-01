import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryDirectory } from '@novai/storage'

import {
  compactSession,
  createSession,
  _clearSessionCacheForTest,
} from './agent-service'
import { isChatDriverActive, compactChatSession } from '../core/chat/session'
import { loadSession } from '../core/chat/session-store'
import { setRuntimeProject, clearRuntimeProjects } from './project-runtime'
import { query } from '../core/agent/query'
import type { ChatMessage, ProjectConfig, ProjectSnapshot } from '../types/project'

/**
 * 本地命令紧凑状态行（交互优化计划 §3.2）：/压缩上下文 执行后落一条
 * local-command 消息随会话持久化，区分已完成/未执行/失败三态。
 */

vi.mock('../core/agent/query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/agent/query')>()
  return {
    ...actual,
    query: vi.fn(),
  }
})

vi.mock('../core/chat/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/chat/session')>()
  return {
    ...actual,
    compactChatSession: vi.fn(actual.compactChatSession),
  }
})

let logIdCounter = 0
vi.mock('../core/logging/agent-log', () => ({
  createLogId: (prefix: string) => `${prefix}-test-${logIdCounter++}`,
  writeAgentLog: vi.fn(),
}))

const mockedQuery = vi.mocked(query)
const mockedCompact = vi.mocked(compactChatSession)

const stubConfig = {
  project: { name: 'Test', createdAt: '', updatedAt: '' },
  models: {
    providers: [{
      providerId: 'provider-1',
      name: '测试供应商',
      enabled: true,
      api: { type: 'openai', baseUrl: 'https://example.com' },
      apiKey: 'key',
      models: [{ modelId: 'model', enabled: true, useRecommendedConfig: true, config: {} }],
    }],
    selection: { providerId: 'provider-1', modelId: 'model', reasoningLevel: 'disabled' },
  },
  settings: {
    enableDebugLogging: false,
    conversationTokenLimit: 120000,
    compressionKeepRecentTurns: 5,
    agentMaxTurns: 0,
  },
} as unknown as ProjectConfig

describe('本地命令状态行（/压缩上下文）', () => {
  let project: ProjectSnapshot

  beforeEach(async () => {
    _clearSessionCacheForTest()
    clearRuntimeProjects()
    mockedQuery.mockReset()
    mockedQuery.mockResolvedValue([])
    mockedCompact.mockReset()
    project = buildProject()
    setRuntimeProject(project)
  })

  it('压缩完成：落 completed 状态行', async () => {
    const { sessionId } = await createSession('proj-cc')
    mockedCompact.mockResolvedValue({ kind: 'compacted', compactedMessageCount: 12, originalTokens: 5000, summaryTokens: 800 })

    await compactSession({ projectId: 'proj-cc', sessionId })

    const session = (await loadSession(project, sessionId))!
    const line = session.messages.find((m): m is ChatMessage & { kind: 'local-command' } => m.kind === 'local-command')
    expect(line).toBeDefined()
    expect(line!.command).toBe('/压缩上下文')
    expect(line!.outcome).toBe('completed')
    expect(line!.summary).toContain('12 条')
  })

  it('没有可压缩内容：落 noop 状态行（未执行 ≠ 失败）', async () => {
    const { sessionId } = await createSession('proj-cc')
    mockedCompact.mockResolvedValue({ kind: 'noop', reason: 'nothing-to-compact' })

    await compactSession({ projectId: 'proj-cc', sessionId })

    const session = (await loadSession(project, sessionId))!
    const line = session.messages.find((m): m is ChatMessage & { kind: 'local-command' } => m.kind === 'local-command')
    expect(line?.outcome).toBe('noop')
    expect(line?.summary).toContain('未做修改')
    expect(line?.summary).not.toContain('失败')
  })

  it('摘要被拒：落 failed 状态行，detail 可复制且不含堆栈', async () => {
    const { sessionId } = await createSession('proj-cc')
    mockedCompact.mockResolvedValue({ kind: 'noop', reason: 'summary-rejected' })

    await compactSession({ projectId: 'proj-cc', sessionId })

    const session = (await loadSession(project, sessionId))!
    const line = session.messages.find((m): m is ChatMessage & { kind: 'local-command' } => m.kind === 'local-command')
    expect(line?.outcome).toBe('failed')
    expect(line?.detail).toBeTypeOf('string')
    expect(line?.detail ?? '').not.toMatch(/at .+:\d+/) // 不存异常堆栈
  })

  it('driver 运行中拒绝：不落状态行（抛错由 UI 就地提示，避免与运行中落盘竞态）', async () => {
    const { sessionId } = await createSession('proj-cc')
    // 挂起 query 模拟运行中
    let releaseQuery: (messages: []) => void = () => {}
    mockedQuery.mockImplementation(() => new Promise((resolve) => {
      releaseQuery = resolve as (messages: []) => void
    }))
    const { enqueueMessage } = await import('./agent-service')
    await enqueueMessage({ projectId: 'proj-cc', sessionId, text: '跑着', mode: 'queue' })
    await vi.waitFor(() => expect(mockedQuery).toHaveBeenCalled())
    expect(isChatDriverActive(sessionId)).toBe(true)

    await expect(compactSession({ projectId: 'proj-cc', sessionId })).rejects.toThrow('运行中')

    const session = (await loadSession(project, sessionId))!
    expect(session.messages.some((m) => m.kind === 'local-command')).toBe(false)

    releaseQuery([])
  })
})

// ---------- 测试夹具 ----------

function buildProject(): ProjectSnapshot {
  return {
    id: 'proj-cc',
    name: 'Compact Command Test',
    rootName: 'novel',
    // readSystemPrompt 不容缺省：预置 prompts/system.md
    fs: createMemoryDirectory({ name: 'novel', files: { 'prompts/system.md': '系统提示' } }),
    config: stubConfig,
    manifest: {
      projectId: 'proj-cc',
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: '2026-01-01T00:00:00.000Z',
    },
    tree: [],
    metadata: {} as ProjectSnapshot['metadata'],
  }
}
