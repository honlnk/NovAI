import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import type { AgentUiEvent, ChatSessionView } from '@novai/core/services/types'

import {
  createSession,
  getSession,
  isAgentRunActive,
  listSessions,
  subscribeAgentEvents,
} from '@novai/core/services/agent-service'
import { useChatStore } from './chat'

vi.mock('@novai/core/services/agent-service', () => ({
  createSession: vi.fn(),
  getSession: vi.fn(),
  listSessions: vi.fn(() => []),
  renameSession: vi.fn(),
  deleteSession: vi.fn(),
  archiveAgentSession: vi.fn(),
  enqueueMessage: vi.fn(),
  updateQueuedMessage: vi.fn(),
  loadOlderMessages: vi.fn(),
  stopAgentRun: vi.fn(),
  isAgentRunActive: vi.fn(() => false),
  subscribeAgentEvents: vi.fn(() => () => {}),
  respondConfirmation: vi.fn(),
  respondQuestion: vi.fn(),
  skipQuestion: vi.fn(),
}))

const mockedGetSession = vi.mocked(getSession)
const mockedListSessions = vi.mocked(listSessions)
const mockedCreateSession = vi.mocked(createSession)
const mockedSubscribeAgentEvents = vi.mocked(subscribeAgentEvents)
const mockedIsAgentRunActive = vi.mocked(isAgentRunActive)

/** store 创建时订阅全局事件总线；取最近一次订阅的 listener 作为事件注入口 */
function captureListener(): (event: AgentUiEvent) => void {
  const calls = mockedSubscribeAgentEvents.mock.calls
  const call = calls[calls.length - 1]
  if (!call) {
    throw new Error('store 未订阅事件总线')
  }
  return call[0]!
}

function createSessionView(sessionId: string, overrides: Partial<ChatSessionView> = {}): ChatSessionView {
  return {
    sessionId,
    projectId: 'project-1',
    status: 'idle',
    messages: [],
    changedFiles: [],
    title: '会话',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  mockedIsAgentRunActive.mockReturnValue(false)
  mockedListSessions.mockResolvedValue([])
  mockedCreateSession.mockResolvedValue(createSessionView('s-new'))
})

describe('上下文用量按会话保存（§5.4）', () => {
  it('model-finish 带用量：写入该会话的快照（reported = 输入 + 输出，缓存与分解随行）', () => {
    const store = useChatStore()
    const listener = captureListener()

    listener({
      type: 'model-finish',
      sessionId: 's-1',
      step: 1,
      toolCallCount: 0,
      usage: { inputTokens: 8000, outputTokens: 2000, cachedTokens: 7000 },
      estimatedTokens: 9000,
      breakdown: { systemTokens: 2000, toolsTokens: 3000, messagesTokens: 5000 },
    })

    const usage = store.contextUsageBySession.get('s-1')
    expect(usage).toMatchObject({
      reportedTokens: 10000,
      estimatedTokens: 9000,
      cachedTokens: 7000,
    })
    expect(store.activeContextUsage).toBeNull() // 未激活该会话
  })

  it('model-finish 无用量（压缩重置）：reported 归零回退估算，已有分解保留', () => {
    const store = useChatStore()
    const listener = captureListener()

    listener({
      type: 'model-finish',
      sessionId: 's-1',
      step: 1,
      toolCallCount: 0,
      usage: { inputTokens: 8000, outputTokens: 2000 },
      estimatedTokens: 9000,
      breakdown: { systemTokens: 2000, toolsTokens: 3000, messagesTokens: 5000 },
    })
    listener({ type: 'model-finish', sessionId: 's-1', step: 2, toolCallCount: 0, estimatedTokens: 4000 })

    const usage = store.contextUsageBySession.get('s-1')!
    expect(usage.reportedTokens).toBe(0)
    expect(usage.estimatedTokens).toBe(4000)
    expect(usage.breakdown).toEqual({ systemTokens: 2000, toolsTokens: 3000, messagesTokens: 5000 })
  })

  it('激活会话切换：activeContextUsage 跟随会话', async () => {
    mockedGetSession.mockResolvedValue(createSessionView('s-2'))
    const store = useChatStore()
    const listener = captureListener()

    listener({
      type: 'model-finish',
      sessionId: 's-2',
      step: 1,
      toolCallCount: 0,
      usage: { inputTokens: 500, outputTokens: 500 },
    })

    await store.selectSession('project-1', 's-2')
    expect(store.activeContextUsage?.reportedTokens).toBe(1000)
  })

  it('会话切换水合：磁盘持久化的 contextUsage 恢复显示', async () => {
    mockedGetSession.mockResolvedValue(createSessionView('s-3', {
      contextUsage: {
        inputTokens: 100,
        outputTokens: 100,
        reportedTokens: 200,
        estimatedTokens: 150,
        modelId: 'm',
        timestamp: 1000,
        breakdown: { systemTokens: 10, toolsTokens: 20, messagesTokens: 170 },
      },
    }))
    const store = useChatStore()
    await store.selectSession('project-1', 's-3')
    expect(store.activeContextUsage?.reportedTokens).toBe(200)
    expect(store.activeContextUsage?.breakdown?.toolsTokens).toBe(20)
  })

  it('时间戳新者胜：运行中的事件数据不被更旧的收尾快照打掉', async () => {
    const store = useChatStore()
    const listener = captureListener()

    listener({
      type: 'model-finish',
      sessionId: 's-4',
      step: 3,
      toolCallCount: 0,
      usage: { inputTokens: 1000, outputTokens: 1000 },
    })
    // 事件时间戳是 Date.now()，必然晚于夹具里的旧时间戳（12345）
    mockedGetSession.mockResolvedValue(createSessionView('s-4', {
      contextUsage: {
        inputTokens: 1,
        outputTokens: 1,
        reportedTokens: 2,
        estimatedTokens: 1,
        modelId: 'm',
        timestamp: 12345,
      },
    }))
    await store.selectSession('project-1', 's-4')

    expect(store.activeContextUsage?.reportedTokens).toBe(2000)
  })

  it('切项目清空（initSessions 重置链路）', async () => {
    const store = useChatStore()
    const listener = captureListener()
    listener({ type: 'model-finish', sessionId: 's-1', step: 1, toolCallCount: 0, usage: { inputTokens: 1, outputTokens: 1 } })
    expect(store.contextUsageBySession.size).toBe(1)

    await store.initSessions('project-1')
    expect(store.contextUsageBySession.size).toBe(0)
  })
})
