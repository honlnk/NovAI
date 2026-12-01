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
import { saveSession } from '../core/chat/session-store'
import { setRuntimeProject, clearRuntimeProjects } from './project-runtime'
import { query } from '../core/agent/query'
import type { ProjectConfig, ProjectSnapshot } from '../types/project'
import type { AgentUiEvent } from './types'

/**
 * 删除与在途唤醒并发的事件序回归（第三波 F12 的 core 防御面）：
 * enqueueMessage 的唤醒在 driver-start 之前要组装 turn 输入（读大纲等）——
 * 在这个窗口内删除会话（墓碑已立、文件已删），随后 driver 才 start：
 * 不得广播 run-start 复活 UI 运行标记，收尾也不得落盘复活会话文件。
 * 对照组证明正常唤醒仍广播 run-start（不是 mock 把事件藏掉了）。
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

// 可控闸门：下一次 buildSessionTurnInput 里的 readOutlinePrompt 挂起，
// 把唤醒卡在 wakeChatDriver / driver-start 之前
let holdNextOutline = false
const outlineGates: Array<() => void> = []

vi.mock('../core/fs/project-fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/fs/project-fs')>()
  const actualReadOutlinePrompt = actual.readOutlinePrompt
  return {
    ...actual,
    readOutlinePrompt: vi.fn(async (...args: Parameters<typeof actualReadOutlinePrompt>) => {
      if (holdNextOutline) {
        holdNextOutline = false
        await new Promise<void>((resolve) => outlineGates.push(resolve))
      }
      return actualReadOutlinePrompt(...args)
    }),
  }
})

const mockedQuery = vi.mocked(query)
const mockedSaveSession = vi.mocked(saveSession)

const stubConfig = {
  project: { name: 'Tombstone Test', createdAt: '', updatedAt: '' },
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

describe('删除与在途唤醒并发（driver-start 前删除）', () => {
  let project: ProjectSnapshot
  let events: AgentUiEvent[]
  let unsubscribe: () => void

  beforeEach(async () => {
    _clearSessionCacheForTest()
    clearRuntimeProjects()
    mockedQuery.mockReset().mockResolvedValue([])
    mockedSaveSession.mockClear()
    holdNextOutline = false
    outlineGates.length = 0
    project = buildProject()
    setRuntimeProject(project)
    await createSession('proj-tomb')
    events = []
    unsubscribe = subscribeAgentEvents((event) => events.push(event))
  })

  it('driver-start 前已删除：不广播 run-start，收尾不落盘不复活', async () => {
    holdNextOutline = true
    const { sessionId } = await enqueueMessage({
      projectId: 'proj-tomb',
      text: '写一章',
      mode: 'queue',
    })
    // 唤醒已发起但卡在 driver-start 之前的输入组装窗口
    await vi.waitFor(() => expect(outlineGates.length).toBe(1))
    expect(events.filter((event) => event.type === 'run-start')).toHaveLength(0)

    const saveCallsBeforeDelete = mockedSaveSession.mock.calls.length
    await deleteSession('proj-tomb', sessionId)

    // 放行：wakeChatDriver 继续，driver-start 命中墓碑（driver 本身照常运行到收敛）
    outlineGates[0]()
    await vi.waitFor(() => expect(mockedQuery).toHaveBeenCalled())
    await vi.waitFor(() => expect(isChatDriverActive(sessionId)).toBe(false))

    const types = events.map((event) => event.type)
    expect(types).not.toContain('run-start')
    expect(types).not.toContain('run-finish')
    expect(types).not.toContain('run-error')
    // 收尾不落盘（会话文件不复活）
    expect(mockedSaveSession.mock.calls.length).toBe(saveCallsBeforeDelete)

    unsubscribe()
  })

  it('对照组：未删除的正常唤醒仍广播 run-start', async () => {
    holdNextOutline = true
    const { sessionId } = await enqueueMessage({
      projectId: 'proj-tomb',
      text: '写一章',
      mode: 'queue',
    })
    await vi.waitFor(() => expect(outlineGates.length).toBe(1))
    outlineGates[0]()
    // 先确认 driver 真正启动（否则「未激活」的即时读数会让等待空过）
    await vi.waitFor(() => expect(mockedQuery).toHaveBeenCalled())
    await vi.waitFor(() => expect(isChatDriverActive(sessionId)).toBe(false))

    expect(events.filter((event) => event.type === 'run-start' && event.sessionId === sessionId)).toHaveLength(1)

    unsubscribe()
  })
})

// ---------- 测试夹具（存储包的内存目录） ----------

function buildProject(): ProjectSnapshot {
  return {
    id: 'proj-tomb',
    name: 'Tombstone Test',
    rootName: 'novel',
    // readSystemPrompt 不容缺省：预置 prompts/system.md
    fs: createMemoryDirectory({ name: 'novel', files: { 'prompts/system.md': '系统提示' } }),
    config: stubConfig,
    manifest: {
      projectId: 'proj-tomb',
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: '2026-01-01T00:00:00.000Z',
    },
    tree: [],
    metadata: {} as ProjectSnapshot['metadata'],
  }
}
