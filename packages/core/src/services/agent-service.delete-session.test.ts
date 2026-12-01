import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryDirectory } from '@novai/storage'

import {
  createSession,
  deleteSession,
  enqueueMessage,
  subscribeAgentEvents,
  _clearSessionCacheForTest,
} from './agent-service'
import { isChatDriverActive } from '../core/chat/session'
import { loadSession, saveSession } from '../core/chat/session-store'
import { setRuntimeProject, clearRuntimeProjects } from './project-runtime'
import { query } from '../core/agent/query'
import type { ProjectConfig, ProjectSnapshot } from '../types/project'
import type { AgentUiEvent } from './types'

/**
 * 修复批回归：运行中删除会话——driver 被停、收尾不再落盘（文件不复活）、不广播。
 */

vi.mock('../core/agent/query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/agent/query')>()
  return {
    ...actual,
    query: vi.fn(),
  }
})

vi.mock('../core/chat/session-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/chat/session-store')>()
  return {
    ...actual,
    saveSession: vi.fn(actual.saveSession),
  }
})

let logIdCounter = 0
vi.mock('../core/logging/agent-log', () => ({
  createLogId: (prefix: string) => `${prefix}-test-${logIdCounter++}`,
  writeAgentLog: vi.fn(),
}))

const mockedQuery = vi.mocked(query)
const mockedSaveSession = vi.mocked(saveSession)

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

describe('运行中删除会话', () => {
  let project: ProjectSnapshot

  beforeEach(async () => {
    _clearSessionCacheForTest()
    clearRuntimeProjects()
    mockedQuery.mockReset()
    mockedSaveSession.mockClear()
    project = buildProject()
    setRuntimeProject(project)
    await createSession('proj-del')
  })

  it('deleteSession 停 driver；收尾不再 saveSession（文件不复活）也不广播 run-finish', async () => {
    // query 挂起直到测试放行，模拟运行中的长任务
    let releaseQuery: (messages: []) => void = () => {}
    mockedQuery.mockImplementation(() => new Promise((resolve) => {
      releaseQuery = resolve as (messages: []) => void
    }))

    const events: AgentUiEvent[] = []
    const unsubscribe = subscribeAgentEvents((event) => events.push(event))

    const { sessionId } = await enqueueMessage({
      projectId: 'proj-del',
      text: '写一章',
      mode: 'queue',
    })
    await vi.waitFor(() => expect(mockedQuery).toHaveBeenCalled())
    expect(isChatDriverActive(sessionId)).toBe(true)

    // 运行中删除：driver 停止 + 文件删除
    const saveCallsBeforeDelete = mockedSaveSession.mock.calls.length
    await deleteSession('proj-del', sessionId)
    expect(isChatDriverActive(sessionId)).toBe(true) // 停止是优雅的：当前 turn 收尾后才收敛

    // 放行 query → turn 正常结束 → driver 收敛 → 收尾回调命中墓碑
    releaseQuery([])
    await vi.waitFor(() => expect(isChatDriverActive(sessionId)).toBe(false))

    // 删除后不再有任何 saveSession（会话文件不复活）
    expect(mockedSaveSession.mock.calls.length).toBe(saveCallsBeforeDelete)
    // 同一份内存目录上读：文件确实没被收尾落盘复活
    const revived = await loadSession(project, sessionId)
    expect(revived).toBeNull()

    // 收尾静默：不广播 run-finish / run-error / file-changed
    const types = events.map((event) => event.type)
    expect(types).not.toContain('run-finish')
    expect(types).not.toContain('run-error')
    expect(types).not.toContain('file-changed')

    unsubscribe()
  })
})

// ---------- 测试夹具 ----------

function buildProject(): ProjectSnapshot {
  // readSystemPrompt 不容缺省：预置 prompts/system.md
  const fs = createMemoryDirectory({ name: 'novel', files: { 'prompts/system.md': '系统提示' } })
  return {
    id: 'proj-del',
    name: 'Delete Test',
    rootName: 'novel',
    fs,
    config: stubConfig,
    manifest: {
      projectId: 'proj-del',
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: '2026-01-01T00:00:00.000Z',
    },
    tree: [],
    metadata: {} as ProjectSnapshot['metadata'],
  }
}
