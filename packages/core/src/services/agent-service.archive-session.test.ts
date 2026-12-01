import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryDirectory } from '@novai/storage'

import {
  archiveAgentSession,
  createSession,
  enqueueMessage,
  listSessions,
  _clearSessionCacheForTest,
} from './agent-service'
import { isChatDriverActive } from '../core/chat/session'
import { loadSession } from '../core/chat/session-store'
import { setRuntimeProject, clearRuntimeProjects } from './project-runtime'
import { query } from '../core/agent/query'
import type { ProjectConfig, ProjectSnapshot } from '../types/project'

/**
 * 会话归档（交互优化计划 §3.3）：archivedAt 只增删不改 updatedAt；
 * 归档不停止运行中的 driver，收尾落盘不丢归档标记；列表透传 archivedAt + status。
 */

vi.mock('../core/agent/query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/agent/query')>()
  return {
    ...actual,
    query: vi.fn(),
  }
})

let logIdCounter = 0
vi.mock('../core/logging/agent-log', () => ({
  createLogId: (prefix: string) => `${prefix}-test-${logIdCounter++}`,
  writeAgentLog: vi.fn(),
}))

const mockedQuery = vi.mocked(query)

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

describe('会话归档', () => {
  let project: ProjectSnapshot

  beforeEach(async () => {
    _clearSessionCacheForTest()
    clearRuntimeProjects()
    mockedQuery.mockReset()
    mockedQuery.mockResolvedValue([])
    project = buildProject()
    setRuntimeProject(project)
  })

  it('归档写入 archivedAt 且不改 updatedAt；恢复清空 archivedAt', async () => {
    const { sessionId } = await createSession('proj-arc')
    const before = (await listSessions('proj-arc')).find((s) => s.sessionId === sessionId)
    expect(before?.archivedAt).toBeUndefined()
    expect(before?.status).toBe('idle')

    const archived = await archiveAgentSession('proj-arc', sessionId, true)
    expect(archived.archivedAt).toBeTypeOf('string')
    expect(archived.updatedAt).toBe(before?.updatedAt) // 归档不动活动时间
    expect(archived.status).toBe(before?.status)

    // 落盘原样保留（touchUpdatedAt: false）
    const onDisk = await loadSession(project, sessionId)
    expect(onDisk?.archivedAt).toBe(archived.archivedAt)
    expect(onDisk?.updatedAt).toBe(before?.updatedAt)

    // 恢复：清空标记，updatedAt 依旧不动
    const restored = await archiveAgentSession('proj-arc', sessionId, false)
    expect(restored.archivedAt).toBeUndefined()
    expect(restored.updatedAt).toBe(before?.updatedAt)
    const afterRestore = await loadSession(project, sessionId)
    expect(afterRestore?.archivedAt).toBeUndefined()
  })

  it('listSessions 透传 archivedAt 与 status', async () => {
    const first = await createSession('proj-arc')
    const second = await createSession('proj-arc')
    await archiveAgentSession('proj-arc', first.sessionId, true)

    const summaries = await listSessions('proj-arc')
    const archived = summaries.find((s) => s.sessionId === first.sessionId)
    const active = summaries.find((s) => s.sessionId === second.sessionId)
    expect(archived?.archivedAt).toBeTypeOf('string')
    expect(archived?.status).toBe('idle')
    expect(active?.archivedAt).toBeUndefined()
    expect(active?.status).toBe('idle')
  })

  it('运行中归档不停止 driver；收尾落盘保留归档标记', async () => {
    // query 挂起直到测试放行，模拟运行中的长任务
    let releaseQuery: (messages: []) => void = () => {}
    mockedQuery.mockImplementation(() => new Promise((resolve) => {
      releaseQuery = resolve as (messages: []) => void
    }))

    const { sessionId } = await createSession('proj-arc')
    await enqueueMessage({ projectId: 'proj-arc', text: '写一章', mode: 'queue' })
    await vi.waitFor(() => expect(mockedQuery).toHaveBeenCalled())
    expect(isChatDriverActive(sessionId)).toBe(true)

    // 运行中归档：driver 照常运行（归档是列表归类，不打断任务）
    await archiveAgentSession('proj-arc', sessionId, true)
    expect(isChatDriverActive(sessionId)).toBe(true)

    releaseQuery([])
    await vi.waitFor(() => expect(isChatDriverActive(sessionId)).toBe(false))

    // 收尾落盘的快照里 archivedAt 仍在（内存对象已带标记，复写不丢）
    const finished = await loadSession(project, sessionId)
    expect(finished?.archivedAt).toBeTypeOf('string')
  })
})

// ---------- 测试夹具 ----------

function buildProject(): ProjectSnapshot {
  // readSystemPrompt 不容缺省：预置 prompts/system.md
  const fs = createMemoryDirectory({ name: 'novel', files: { 'prompts/system.md': '系统提示' } })
  return {
    id: 'proj-arc',
    name: 'Archive Test',
    rootName: 'novel',
    fs,
    config: stubConfig,
    manifest: {
      projectId: 'proj-arc',
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: '2026-01-01T00:00:00.000Z',
    },
    tree: [],
    metadata: {} as ProjectSnapshot['metadata'],
  }
}
