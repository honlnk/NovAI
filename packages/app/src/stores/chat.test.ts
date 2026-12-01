import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'

import type {
  AgentUiEvent,
  AskUserQuestionRequestView,
  AttachmentPolicyView,
  ChatSessionView,
  FileChangeConfirmationView,
  ProjectConfigView,
  RunAgentTurnResult,
} from '@novai/core/services/types'
import type { FileAttachmentInput, ImageAttachmentInput } from '@novai/core/types/chat'

import {
  archiveAgentSession,
  createSession,
  enqueueMessage,
  getSession,
  isAgentRunActive,
  listSessions,
  loadOlderMessages,
  respondQuestion,
  skipQuestion,
  stopAgentRun,
  subscribeAgentEvents,
} from '@novai/core/services/agent-service'
import { getAttachmentPolicy } from '@novai/core/services/attachment-service'
import { HISTORY_PAGE_SIZE, useChatStore } from './chat'
import { useProjectStore } from './project'

vi.mock('@novai/core/services/agent-service', () => ({
  createSession: vi.fn(),
  getSession: vi.fn(),
  listSessions: vi.fn(),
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

vi.mock('@novai/core/services/attachment-service', () => ({
  getAttachmentPolicy: vi.fn(),
}))

const mockedCreateSession = vi.mocked(createSession)
const mockedGetSession = vi.mocked(getSession)
const mockedListSessions = vi.mocked(listSessions)
const mockedArchiveAgentSession = vi.mocked(archiveAgentSession)
const mockedEnqueueMessage = vi.mocked(enqueueMessage)
const mockedLoadOlderMessages = vi.mocked(loadOlderMessages)
const mockedStopAgentRun = vi.mocked(stopAgentRun)
const mockedIsAgentRunActive = vi.mocked(isAgentRunActive)
const mockedSubscribeAgentEvents = vi.mocked(subscribeAgentEvents)
const mockedRespondQuestion = vi.mocked(respondQuestion)
const mockedSkipQuestion = vi.mocked(skipQuestion)
const mockedGetAttachmentPolicy = vi.mocked(getAttachmentPolicy)

function createSessionView(sessionId: string): ChatSessionView {
  return {
    sessionId,
    projectId: 'project-1',
    status: 'idle',
    messages: [],
    changedFiles: [],
    title: '新对话',
    createdAt: '2026-09-19T00:00:00.000Z',
    updatedAt: '2026-09-19T00:00:00.000Z',
  }
}

/** 文本消息视图夹具：id 即全量下标（m-<index>），便于断言窗口切片边界 */
function createTextMessageView(index: number): ChatSessionView['messages'][number] {
  return {
    id: `m-${index}`,
    role: 'user',
    kind: 'text',
    text: `第 ${index} 条`,
    createdAt: new Date(1700000000000 + index * 1000).toISOString(),
  }
}

/** 会话摘要夹具（含新必填 status 字段） */
function makeSummary(sessionId: string, updatedAt: string, overrides: { archivedAt?: string } = {}) {
  return {
    sessionId,
    projectId: 'project-1',
    status: 'idle' as const,
    title: `会话 ${sessionId}`,
    createdAt: '2026-11-07T00:00:00.000Z',
    updatedAt,
    messageCount: 0,
    ...overrides,
  }
}

/** 含 250 条消息的全量视图与尾部 100 条窗口视图（historyStart=150） */
function createWindowedSession(total = 250, tail = HISTORY_PAGE_SIZE) {
  const allMessages = Array.from({ length: total }, (_, index) => createTextMessageView(index))
  const start = Math.max(0, total - tail)
  const fullView: ChatSessionView = { ...createSessionView('session-current'), messages: allMessages }
  const windowedView: ChatSessionView = {
    ...createSessionView('session-current'),
    messages: allMessages.slice(start),
    ...(start > 0 ? { historyStart: start } : {}),
  }
  return { allMessages, fullView, windowedView, start }
}

function createRunResult(session: ChatSessionView, overrides: Partial<RunAgentTurnResult> = {}): RunAgentTurnResult {
  return {
    projectId: session.projectId,
    sessionId: session.sessionId,
    turnChanges: [],
    sessionChangedFileCount: 0,
    session,
    ...overrides,
  }
}

/** store 创建时订阅全局事件总线；取最近一次订阅的 listener 作为事件注入口 */
function captureListener(): (event: AgentUiEvent) => void {
  const calls = mockedSubscribeAgentEvents.mock.calls
  const call = calls[calls.length - 1]
  if (!call) {
    throw new Error('store 未订阅事件总线')
  }
  return call[0]
}

describe('chat store（W4 事件总线版）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useProjectStore().currentProject = { id: 'project-1', name: '项目一', files: [] } as never
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    mockedListSessions.mockResolvedValue([])
    mockedIsAgentRunActive.mockReturnValue(false)
    mockedSubscribeAgentEvents.mockReturnValue(() => {})
    mockedEnqueueMessage.mockResolvedValue({ sessionId: 'session-current' })
  })

  it('旧会话残留的流式 delta 不写进当前会话视图（跨会话串扰防护）', async () => {
    const store = useChatStore()
    const view = createSessionView('session-current')
    mockedCreateSession.mockResolvedValue(view)
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    // 用户切换/停留期间，另一个会话（旧运行）的残留 delta 抵达：必须丢弃
    emit({ type: 'message-delta', sessionId: 'session-stale', messageId: 'msg-stale', text: '旧会话的残留文本' })
    expect(store.messages).toHaveLength(0)
    expect(store.streamingMessageId).toBeNull()

    // 当前会话的 delta 正常落视图
    emit({ type: 'message-delta', sessionId: 'session-current', messageId: 'msg-1', text: '正常流式' })
    expect(store.messages).toHaveLength(1)
    expect(store.messages[0]).toMatchObject({ id: 'msg-1', kind: 'text', text: '正常流式' })
    expect(store.streamingMessageId).toBe('msg-1')
  })

  it('message-reasoning-delta：思考先占位（text 空），正文 delta 原位追加，message 事件原位落盘', async () => {
    const store = useChatStore()
    mockedCreateSession.mockResolvedValue(createSessionView('session-current'))
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    // 思考流先到：占位 assistant 消息（text 空，仅 reasoning）
    emit({ type: 'message-reasoning-delta', sessionId: 'session-current', messageId: 'msg-1', text: '先想' })
    emit({ type: 'message-reasoning-delta', sessionId: 'session-current', messageId: 'msg-1', text: '一步' })
    expect(store.messages).toHaveLength(1)
    expect(store.messages[0]).toMatchObject({ id: 'msg-1', role: 'assistant', kind: 'text', text: '', reasoning: '先想一步' })
    expect(store.streamingMessageId).toBe('msg-1')

    // 正文 delta 到达：同 id 原位追加，思考文本保留
    emit({ type: 'message-delta', sessionId: 'session-current', messageId: 'msg-1', text: '正文' })
    expect(store.messages).toHaveLength(1)
    expect(store.messages[0]).toMatchObject({ id: 'msg-1', text: '正文', reasoning: '先想一步' })

    // 完成事件原位替换（同 id），清空流式态
    emit({
      type: 'message',
      sessionId: 'session-current',
      message: {
        id: 'msg-1',
        role: 'assistant',
        kind: 'text',
        text: '最终正文',
        reasoning: '先想一步',
        createdAt: '2026-09-24T00:00:00.000Z',
      },
    })
    expect(store.messages).toHaveLength(1)
    expect(store.messages[0]).toMatchObject({ id: 'msg-1', text: '最终正文', reasoning: '先想一步' })
    expect(store.streamingMessageId).toBeNull()
  })

  it('跨会话的思考流 delta 同样丢弃（与正文 delta 同一防串扰路由）', async () => {
    const store = useChatStore()
    mockedCreateSession.mockResolvedValue(createSessionView('session-current'))
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    emit({ type: 'message-reasoning-delta', sessionId: 'session-stale', messageId: 'msg-stale', text: '旧会话的思考' })
    expect(store.messages).toHaveLength(0)
    expect(store.streamingMessageId).toBeNull()
  })

  it('isRunning 由事件驱动：run-start 置真，run-finish 置假并写入会话级文案', async () => {
    const store = useChatStore()
    const view = createSessionView('session-current')
    mockedCreateSession.mockResolvedValue(view)
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    expect(store.isRunning).toBe(false)
    emit({ type: 'run-start', runId: 'run-1', sessionId: 'session-current' })
    expect(store.isRunning).toBe(true)
    expect(store.runStatusType).toBe('running')

    const finishedView: ChatSessionView = {
      ...view,
      status: 'waiting-user',
      changedFiles: [{ type: 'updated', path: '正文/第1章.md' }],
      changedFileCount: 1,
    }
    emit({
      type: 'run-finish',
      runId: 'run-1',
      sessionId: 'session-current',
      result: createRunResult(finishedView, { sessionChangedFileCount: 1 }),
    })
    expect(store.isRunning).toBe(false)
    expect(store.changedFiles).toEqual([{ type: 'updated', path: '正文/第1章.md' }])
    expect(store.runStatus).toBe('本会话共修改 1 个文件')
  })

  it('停止后立刻再发送：新 run 的 run-start 先于旧 run 的 run-finish 到达时 isRunning 保持 true', async () => {
    const store = useChatStore()
    const view = createSessionView('session-current')
    mockedCreateSession.mockResolvedValue(view)
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    // 旧 driver 运行中
    emit({ type: 'run-start', runId: 'run-old', sessionId: 'session-current' })
    expect(store.isRunning).toBe(true)

    // 停止后立刻再发送：pendingWake 再唤醒的新 driver 已在注册表里，
    // 其 run-start 先于旧 driver 的 run-finish 到达（事件乱序）
    emit({ type: 'run-start', runId: 'run-new', sessionId: 'session-current' })

    // 旧 driver 的 run-finish 此时才抵达：注册表里新 driver 活着 → isRunning 不得被打掉
    mockedIsAgentRunActive.mockReturnValue(true)
    emit({
      type: 'run-finish',
      runId: 'run-old',
      sessionId: 'session-current',
      result: createRunResult(view),
    })
    expect(store.isRunning).toBe(true)

    // run-error 同病同治：旧 driver 的 run-error 晚到也不打掉新 run
    emit({
      type: 'run-error',
      runId: 'run-old',
      sessionId: 'session-current',
      error: { code: 'UNKNOWN_ERROR', message: '旧 run 的错误', recoverable: true },
    })
    expect(store.isRunning).toBe(true)

    // 新 driver 真正收尾（注册表已清）→ 才置 false
    mockedIsAgentRunActive.mockReturnValue(false)
    emit({
      type: 'run-finish',
      runId: 'run-new',
      sessionId: 'session-current',
      result: createRunResult(view),
    })
    expect(store.isRunning).toBe(false)
  })

  it('queue-updated 同步队列快照；仅当前激活会话的事件生效', async () => {
    const store = useChatStore()
    const view = createSessionView('session-current')
    mockedCreateSession.mockResolvedValue(view)
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    emit({
      type: 'queue-updated',
      sessionId: 'session-stale',
      queue: [{ id: 'q-stale', text: '别人的队列', at: '2026-09-19T00:00:00.000Z', placement: 'queued' }],
    })
    expect(store.queue).toHaveLength(0)

    emit({
      type: 'queue-updated',
      sessionId: 'session-current',
      queue: [{ id: 'q-1', text: '排队消息', at: '2026-09-19T00:00:00.000Z', placement: 'queued' }],
    })
    expect(store.queue).toHaveLength(1)
    expect(store.queue[0]).toMatchObject({ id: 'q-1', placement: 'queued' })
  })

  it('file-changed 实时合并进会话级清单（目标路径去重、last-wins）', async () => {
    const store = useChatStore()
    const view = createSessionView('session-current')
    mockedCreateSession.mockResolvedValue(view)
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    const record = (id: string, path: string) => ({
      id,
      runId: 'run-1',
      at: '2026-09-19T00:00:00.000Z',
      change: { type: 'updated' as const, path },
    })
    emit({ type: 'file-changed', projectId: 'project-1', sessionId: 'session-current', file: record('c-1', 'a.md') })
    emit({ type: 'file-changed', projectId: 'project-1', sessionId: 'session-current', file: record('c-2', 'b.md') })
    // 同文件再改一次：不重复占位
    emit({ type: 'file-changed', projectId: 'project-1', sessionId: 'session-current', file: record('c-3', 'a.md') })
    expect(store.changedFiles).toEqual([
      { type: 'updated', path: 'b.md' },
      { type: 'updated', path: 'a.md' },
    ])
  })

  it('lastFileChange 逐条记录 file-changed 原文（同文件去重也不丢重读时机）；切会话时重置', async () => {
    const store = useChatStore()
    const view = createSessionView('session-current')
    mockedCreateSession.mockResolvedValue(view)
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    const record = (id: string, path: string) => ({
      id,
      runId: 'run-1',
      at: '2026-09-19T00:00:00.000Z',
      change: { type: 'updated' as const, path },
    })
    emit({ type: 'file-changed', projectId: 'project-1', sessionId: 'session-current', file: record('c-1', 'a.md') })
    emit({ type: 'file-changed', projectId: 'project-1', sessionId: 'session-current', file: record('c-2', 'a.md') })
    // 清单层去重后 a.md 只占一位；lastFileChange 仍逐条前进（内容面板每次都要重读）
    expect(store.changedFiles).toHaveLength(1)
    expect(store.lastFileChange).toMatchObject({ id: 'c-2' })

    // 别的会话的事件不串扰
    emit({ type: 'file-changed', projectId: 'project-1', sessionId: 'session-stale', file: record('c-x', 'x.md') })
    expect(store.lastFileChange).toMatchObject({ id: 'c-2' })

    // 切换会话重置，避免旧会话残留触发误重读
    mockedGetSession.mockResolvedValue({ ...createSessionView('session-other'), changedFiles: [] })
    await store.selectSession('project-1', 'session-other')
    expect(store.lastFileChange).toBeNull()
  })

  it('createNewSession 透传角色参数；skipReload 本地插入的摘要带 agent（角色机制 W2）', async () => {
    const store = useChatStore()
    mockedCreateSession.mockResolvedValue({ ...createSessionView('session-em'), agent: 'element-manager' })

    await store.createNewSession('project-1', { skipReload: true, agent: 'element-manager' })

    expect(mockedCreateSession).toHaveBeenCalledWith('project-1', { agent: 'element-manager' })
    expect(store.sessions[0]).toMatchObject({ sessionId: 'session-em', agent: 'element-manager' })
    expect(store.sessionView?.agent).toBe('element-manager')
  })

  it('sendMessage 成功返回 true 并透传 mode/quote；失败返回 false 供草稿恢复', async () => {    const store = useChatStore()
    const view = createSessionView('session-current')
    mockedCreateSession.mockResolvedValue(view)
    await store.createNewSession('project-1', { skipReload: true })

    const ok = await store.sendMessage('写一段开头', '引用文本', 'steer')
    expect(ok).toBe(true)
    expect(mockedEnqueueMessage).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'project-1',
      sessionId: 'session-current',
      text: '写一段开头',
      quote: '引用文本',
      mode: 'steer',
    }))

    mockedEnqueueMessage.mockRejectedValueOnce(new Error('会话不存在或已删除'))
    const failed = await store.sendMessage('再写一段')
    expect(failed).toBe(false)
    expect(store.runStatusType).toBe('error')
  })

  it('sendMessage 注入匿名联网配额身份 webClientId（localStorage 不可用时省略）', async () => {
    const store = useChatStore()
    const view = createSessionView('session-current')
    mockedCreateSession.mockResolvedValue(view)
    await store.createNewSession('project-1', { skipReload: true })
    vi.stubGlobal('window', {
      localStorage: (() => {
        const saved: Record<string, string> = {}
        return {
          getItem: (key: string) => saved[key] ?? null,
          setItem: (key: string, value: string) => {
            saved[key] = value
          },
        }
      })(),
    })
    vi.stubGlobal('crypto', { randomUUID: () => 'client-uuid-0001' })

    await store.sendMessage('查一点现实资料')
    expect(mockedEnqueueMessage).toHaveBeenCalledWith(expect.objectContaining({
      webClientId: 'client-uuid-0001',
    }))

    // 隐私模式等 localStorage 不可用：不注入，服务端退化为按 IP 计数
    mockedEnqueueMessage.mockClear()
    vi.stubGlobal('window', {})

    await store.sendMessage('再查一点')
    const call = mockedEnqueueMessage.mock.calls[0][0] as Record<string, unknown>
    expect(call.webClientId).toBeUndefined()
  })

  it('abortRun 调 stopAgentRun 并进入停止中态；run-error 收敛运行态', async () => {
    const store = useChatStore()
    const view = createSessionView('session-current')
    mockedCreateSession.mockResolvedValue(view)
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    // 未运行时停止是 no-op
    store.abortRun()
    expect(mockedStopAgentRun).not.toHaveBeenCalled()

    emit({ type: 'run-start', runId: 'run-1', sessionId: 'session-current' })
    store.abortRun()
    expect(mockedStopAgentRun).toHaveBeenCalledWith('session-current')
    expect(store.isStopping).toBe(true)

    emit({
      type: 'run-error',
      runId: 'run-1',
      sessionId: 'session-current',
      error: { code: 'UNKNOWN_ERROR', message: '炸了', recoverable: true },
    })
    expect(store.isRunning).toBe(false)
    expect(store.isStopping).toBe(false)
    expect(store.runStatusType).toBe('error')
  })

  it('切换会话时从 view 重建队列/改动清单/运行态', async () => {
    const store = useChatStore()
    const runningView: ChatSessionView = {
      ...createSessionView('session-running'),
      changedFiles: [{ type: 'created', path: '正文/第2章.md' }],
      queuedMessages: [{ id: 'q-1', text: '排队中', at: '2026-09-19T00:00:00.000Z', placement: 'queued' }],
    }
    mockedGetSession.mockResolvedValue(runningView)
    mockedIsAgentRunActive.mockReturnValue(true)

    await store.selectSession('project-1', 'session-running')
    expect(store.activeSessionId).toBe('session-running')
    expect(store.queue).toHaveLength(1)
    expect(store.changedFiles).toEqual([{ type: 'created', path: '正文/第2章.md' }])
    expect(store.isRunning).toBe(true)
  })

  // ---------- 历史分页窗口（HISTORY_PAGE_SIZE=100） ----------

  it('selectSession 只装尾部窗口：按页大小请求、hasMoreHistory 由 historyStart 推导', async () => {
    const store = useChatStore()
    const { windowedView, start } = createWindowedSession()
    mockedGetSession.mockResolvedValue(windowedView)

    await store.selectSession('project-1', 'session-current')
    expect(mockedGetSession).toHaveBeenCalledWith('project-1', 'session-current', { tailMessages: HISTORY_PAGE_SIZE })
    expect(store.messages).toHaveLength(HISTORY_PAGE_SIZE)
    expect(store.messages[0].id).toBe(`m-${start}`)
    expect(store.historyStart).toBe(start)
    expect(store.hasMoreHistory).toBe(true)
  })

  it('selectSession 短会话无 historyStart：hasMoreHistory 为 false（向后兼容旧 view）', async () => {
    const store = useChatStore()
    mockedGetSession.mockResolvedValue(createSessionView('session-short'))

    await store.selectSession('project-1', 'session-short')
    expect(store.historyStart).toBe(0)
    expect(store.hasMoreHistory).toBe(false)
    expect(store.loadingOlder).toBe(false)
  })

  it('loadOlderHistory prepend：旧页接到头部、窗口起点前移、顺序不乱', async () => {
    const store = useChatStore()
    const { windowedView, allMessages, start } = createWindowedSession()
    mockedGetSession.mockResolvedValue(windowedView)
    await store.selectSession('project-1', 'session-current')

    mockedLoadOlderMessages.mockResolvedValue({
      messages: allMessages.slice(start - HISTORY_PAGE_SIZE, start),
      start: start - HISTORY_PAGE_SIZE,
    })
    const loaded = await store.loadOlderHistory()
    expect(loaded).toBe(true)
    expect(mockedLoadOlderMessages).toHaveBeenCalledWith('project-1', 'session-current', {
      before: start,
      count: HISTORY_PAGE_SIZE,
    })
    expect(store.messages).toHaveLength(200)
    expect(store.messages[0].id).toBe(`m-${start - HISTORY_PAGE_SIZE}`)
    expect(store.messages[99].id).toBe(`m-${start - 1}`)
    expect(store.messages[100].id).toBe(`m-${start}`)
    expect(store.historyStart).toBe(start - HISTORY_PAGE_SIZE)
    expect(store.loadingOlder).toBe(false)
  })

  it('loadOlderHistory 防重入：在途请求未落地时第二次调用不再发请求', async () => {
    const store = useChatStore()
    const { windowedView, allMessages, start } = createWindowedSession()
    mockedGetSession.mockResolvedValue(windowedView)
    await store.selectSession('project-1', 'session-current')

    let resolvePage: ((page: { messages: ChatSessionView['messages']; start: number }) => void) | null = null
    mockedLoadOlderMessages.mockImplementation(
      () => new Promise((resolve) => { resolvePage = resolve }),
    )
    const first = store.loadOlderHistory()
    const second = store.loadOlderHistory()
    expect(mockedLoadOlderMessages).toHaveBeenCalledTimes(1)
    expect(store.loadingOlder).toBe(true)

    resolvePage!({
      messages: allMessages.slice(start - HISTORY_PAGE_SIZE, start),
      start: start - HISTORY_PAGE_SIZE,
    })
    await first
    await second
    expect(store.messages).toHaveLength(200)
    expect(store.loadingOlder).toBe(false)
  })

  it('翻页等待期间新消息到达：旧页只 prepend，不回退当前消息与标题', async () => {
    const store = useChatStore()
    const { windowedView, allMessages, start } = createWindowedSession()
    mockedGetSession.mockResolvedValue(windowedView)
    await store.selectSession('project-1', 'session-current')
    const emit = captureListener()
    let resolvePage!: (page: { messages: ChatSessionView['messages']; start: number }) => void
    mockedLoadOlderMessages.mockImplementation(() => new Promise((resolve) => { resolvePage = resolve }))
    const loading = store.loadOlderHistory()
    emit({
      type: 'message', sessionId: 'session-current',
      message: { id: 'new-live', role: 'assistant', kind: 'text', text: '等待翻页时的新消息', createdAt: '2026-11-08T12:00:00.000Z' },
    })
    store.sessionView = { ...store.sessionView!, title: '最新标题' }
    resolvePage({ messages: allMessages.slice(start - HISTORY_PAGE_SIZE, start), start: start - HISTORY_PAGE_SIZE })
    await loading
    expect(store.sessionView?.title).toBe('最新标题')
    expect(store.messages.some((message) => message.id === 'new-live')).toBe(true)
    expect(store.messages).toHaveLength(201)
  })

  it('loadOlderHistory 翻到顶：空页落地后 hasMoreHistory 归 false', async () => {
    const store = useChatStore()
    const { windowedView, start } = createWindowedSession()
    mockedGetSession.mockResolvedValue(windowedView)
    await store.selectSession('project-1', 'session-current')

    mockedLoadOlderMessages.mockResolvedValue({ messages: [], start: 0 })
    const loaded = await store.loadOlderHistory()
    expect(loaded).toBe(false)
    expect(store.historyStart).toBe(0)
    expect(store.hasMoreHistory).toBe(false)
    expect(store.messages).toHaveLength(HISTORY_PAGE_SIZE)
  })

  it('loadOlderHistory 无更多历史 / 无会话时是 no-op，不发请求', async () => {
    const store = useChatStore()
    expect(await store.loadOlderHistory()).toBe(false)
    expect(mockedLoadOlderMessages).not.toHaveBeenCalled()

    mockedGetSession.mockResolvedValue(createSessionView('session-short'))
    await store.selectSession('project-1', 'session-short')
    expect(await store.loadOlderHistory()).toBe(false)
    expect(mockedLoadOlderMessages).not.toHaveBeenCalled()
  })

  it('run-finish 全量覆盖时历史窗口保持：按窗口起点切片，翻页成果不被冲掉', async () => {
    const store = useChatStore()
    const { windowedView, fullView, allMessages, start } = createWindowedSession()
    mockedGetSession.mockResolvedValue(windowedView)
    await store.selectSession('project-1', 'session-current')
    const emit = captureListener()

    // 翻一页后再收尾：运行中翻页是合法姿态，窗口起点必须保持
    mockedLoadOlderMessages.mockResolvedValue({
      messages: allMessages.slice(start - HISTORY_PAGE_SIZE, start),
      start: start - HISTORY_PAGE_SIZE,
    })
    await store.loadOlderHistory()
    expect(store.messages).toHaveLength(200)

    emit({ type: 'run-start', runId: 'run-a', sessionId: 'session-current' })
    emit({
      type: 'run-finish',
      runId: 'run-a',
      sessionId: 'session-current',
      // 全量比 select 时多一条（本轮新产生的 assistant 回答）
      result: createRunResult({ ...fullView, messages: [...allMessages, createTextMessageView(250)] }),
    })
    expect(store.messages).toHaveLength(201)
    expect(store.messages[0].id).toBe(`m-${start - HISTORY_PAGE_SIZE}`)
    expect(store.messages[200].id).toBe('m-250')
    expect(store.historyStart).toBe(start - HISTORY_PAGE_SIZE)
  })

  it('窗口化后 message-delta 仍在尾部追加（起点不动）', async () => {
    const store = useChatStore()
    const { windowedView, start } = createWindowedSession()
    mockedGetSession.mockResolvedValue(windowedView)
    await store.selectSession('project-1', 'session-current')
    const emit = captureListener()

    emit({ type: 'message-delta', sessionId: 'session-current', messageId: 'msg-stream', text: '流式片段' })
    expect(store.messages).toHaveLength(HISTORY_PAGE_SIZE + 1)
    expect(store.messages[0].id).toBe(`m-${start}`)
    expect(store.messages[HISTORY_PAGE_SIZE]).toMatchObject({ id: 'msg-stream', text: '流式片段' })
    expect(store.historyStart).toBe(start)
  })

  it('确认链按会话路由（W3）：非激活会话的确认卡只点亮徽标，激活会话的进确认卡位', async () => {
    const store = useChatStore()
    mockedCreateSession.mockResolvedValue(createSessionView('session-current'))
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    const delegationCard: FileChangeConfirmationView = {
      id: 'conf-em',
      toolName: 'CreateFile',
      title: '新建文件：elements/characters/角色甲.md',
      summary: '将新建 elements/characters/角色甲.md',
      confirmation: { kind: 'create', path: 'elements/characters/角色甲.md', content: '' },
      agentLabel: '要素管理员',
    }

    // 委派会话（非激活）的确认卡：不占当前确认卡位，但点亮徽标集合
    emit({ type: 'confirmation-required', sessionId: 'session-delegation', request: delegationCard })
    expect(store.pendingConfirmation).toBeNull()
    expect(store.sessionsWithPendingConfirmations.has('session-delegation')).toBe(true)

    // 激活会话自己的确认卡：进确认卡位
    emit({
      type: 'confirmation-required',
      sessionId: 'session-current',
      request: { ...delegationCard, id: 'conf-main' },
    })
    expect(store.pendingConfirmation?.id).toBe('conf-main')

    // 快照广播整体替换：resolve 后清空 → 徽标熄灭
    emit({ type: 'confirmations-updated', sessionId: 'session-delegation', confirmations: [] })
    expect(store.sessionsWithPendingConfirmations.has('session-delegation')).toBe(false)
  })

  it('提问按会话路由（主动提问 W2）：非激活会话只点亮徽标，激活会话进提问位并重置草稿', async () => {
    const store = useChatStore()
    mockedCreateSession.mockResolvedValue(createSessionView('session-current'))
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    const question: AskUserQuestionRequestView = {
      questionId: 'q-1',
      question: '第三章的冲突往哪个方向推进？',
      header: '剧情方向',
      options: [
        { label: '正面对峙', description: '节奏更快' },
        { label: '暗流涌动', description: '铺垫更足' },
      ],
      createdAt: '2026-11-03T00:00:00.000Z',
    }

    // 非激活会话的提问：不占当前提问位，但点亮徽标集合（切回该会话可继续回答）
    emit({ type: 'question-required', sessionId: 'session-other', request: question })
    expect(store.pendingQuestion).toBeNull()
    expect(store.sessionsWithPendingQuestions.has('session-other')).toBe(true)

    // 激活会话自己的提问：进提问位，旧作答草稿被重置，状态栏提示等待回答
    store.questionText = '上一次没提交的草稿'
    emit({ type: 'question-required', sessionId: 'session-current', request: { ...question, questionId: 'q-2' } })
    expect(store.pendingQuestion?.questionId).toBe('q-2')
    expect(store.questionText).toBe('')
    expect(store.questionSelection).toEqual([])
    expect(store.runStatus).toBe('Agent 正在等待你的回答…')

    // 快照广播整体替换：作答收敛后清空 → 徽标熄灭、提问位腾空
    emit({ type: 'questions-updated', sessionId: 'session-current', questions: [] })
    expect(store.pendingQuestion).toBeNull()
    expect(store.sessionsWithPendingQuestions.has('session-current')).toBe(false)
  })

  it('内容类确认分流（§8 批1）：create/edit 进 activeWriteConfirmation，rename/delete 不进；计数按激活会话', async () => {
    const store = useChatStore()
    mockedCreateSession.mockResolvedValue(createSessionView('session-current'))
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    const editCard: FileChangeConfirmationView = {
      id: 'conf-edit-1',
      toolName: 'EditFile',
      title: '编辑文件：chapters/第012章-旧约.txt',
      summary: '将替换 1 处正文',
      confirmation: {
        kind: 'edit',
        path: 'chapters/第012章-旧约.txt',
        oldText: '蹙眉不语',
        newText: '低头叹息',
        replaceAll: true,
      },
    }

    // 无待确认：分流为空、计数为 0
    expect(store.activeWriteConfirmation).toBeNull()
    expect(store.pendingConfirmationCount).toBe(0)

    // 激活会话的 create/edit：进内容面板审阅位（§8），计数 1
    emit({ type: 'confirmation-required', sessionId: 'session-current', request: editCard })
    expect(store.activeWriteConfirmation?.id).toBe('conf-edit-1')
    expect(store.pendingConfirmationCount).toBe(1)

    // 追加一张（多项请求逐项审阅）：队首不变，计数累加
    emit({
      type: 'confirmation-required',
      sessionId: 'session-current',
      request: {
        ...editCard,
        id: 'conf-edit-2',
        confirmation: { kind: 'edit', path: 'chapters/第012章-旧约.txt', oldText: '蹙眉不语', newText: '抬头望灯' },
      },
    })
    expect(store.activeWriteConfirmation?.id).toBe('conf-edit-1')
    expect(store.pendingConfirmationCount).toBe(2)

    // rename/delete 是结构类：不进 activeWriteConfirmation（走输入区接管），但计数照常
    emit({
      type: 'confirmation-required',
      sessionId: 'session-current',
      request: {
        id: 'conf-del-1',
        toolName: 'DeleteFile',
        title: '删除文件：notes/草稿.md',
        summary: '将删除 notes/草稿.md',
        confirmation: { kind: 'delete', path: 'notes/草稿.md' },
      },
    })
    expect(store.activeWriteConfirmation?.id).toBe('conf-edit-1')
    expect(store.pendingConfirmationCount).toBe(3)

    // 非激活会话的确认不进激活会话的计数与审阅位
    emit({
      type: 'confirmation-required',
      sessionId: 'session-other',
      request: { ...editCard, id: 'conf-other' },
    })
    expect(store.pendingConfirmationCount).toBe(3)
    expect(store.sessionsWithPendingConfirmations.has('session-other')).toBe(true)

    // 快照整体替换清空激活会话 → 审阅位与计数归零
    emit({ type: 'confirmations-updated', sessionId: 'session-current', confirmations: [] })
    expect(store.activeWriteConfirmation).toBeNull()
    expect(store.pendingConfirmationCount).toBe(0)
    // 非激活会话的徽标不受影响
    expect(store.sessionsWithPendingConfirmations.has('session-other')).toBe(true)
  })

  it('候选项选择：单选替换、多选按候选项顺序保持完整集合', async () => {
    const store = useChatStore()
    mockedCreateSession.mockResolvedValue(createSessionView('session-current'))
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    // 多选：乱序点选后按候选项原始顺序稳定排序
    emit({
      type: 'question-required',
      sessionId: 'session-current',
      request: {
        questionId: 'q-multi',
        question: '哪些角色要进第三章？',
        multiSelect: true,
        options: [{ label: '沈砚' }, { label: '林晚照' }, { label: '阿禾' }],
        createdAt: '2026-11-03T00:00:00.000Z',
      },
    })
    store.toggleQuestionOption('阿禾')
    store.toggleQuestionOption('沈砚')
    expect(store.questionSelection).toEqual(['沈砚', '阿禾'])
    store.toggleQuestionOption('沈砚')
    expect(store.questionSelection).toEqual(['阿禾'])

    // 真实 service 在问题收敛时会广播快照；mock 下手动补发以腾出提问位
    emit({ type: 'questions-updated', sessionId: 'session-current', questions: [] })

    // 单选：再次点同项取消；点不同项整体替换
    emit({
      type: 'question-required',
      sessionId: 'session-current',
      request: {
        questionId: 'q-single',
        question: '开篇视角用谁？',
        options: [{ label: '第一人称' }, { label: '第三人称' }],
        createdAt: '2026-11-03T00:00:00.000Z',
      },
    })
    store.toggleQuestionOption('第三人称')
    expect(store.questionSelection).toEqual(['第三人称'])
    store.toggleQuestionOption('第一人称')
    expect(store.questionSelection).toEqual(['第一人称'])
    store.toggleQuestionOption('第一人称')
    expect(store.questionSelection).toEqual([])
  })

  it('提交回答：卡片所选与输入框文本合并提交；校验失败不改等待态', async () => {
    const store = useChatStore()
    mockedCreateSession.mockResolvedValue(createSessionView('session-current'))
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    emit({
      type: 'question-required',
      sessionId: 'session-current',
      request: {
        questionId: 'q-3',
        question: '结尾停在哪一拍？',
        options: [{ label: '留白' }, { label: '点题' }],
        createdAt: '2026-11-03T00:00:00.000Z',
      },
    })
    store.toggleQuestionOption('留白')

    // 成功路径：输入框改道文本与卡片所选合并（ChatPanel 的普通输入作答链路）
    mockedRespondQuestion.mockImplementationOnce(() => {})
    const ok = store.submitQuestionAnswer({ text: ' 留白但埋一句伏笔 ' })
    expect(ok).toBe(true)
    expect(mockedRespondQuestion).toHaveBeenCalledWith({
      questionId: 'q-3',
      selectedLabels: ['留白'],
      text: '留白但埋一句伏笔',
    })
    expect(store.questionSelection).toEqual([])
    expect(store.questionText).toBe('')

    // 成功后 service 广播空快照腾出提问位（mock 下手动补发），再注入下一个问题
    emit({ type: 'questions-updated', sessionId: 'session-current', questions: [] })

    // 失败路径（service 抛错，如候选项外标签）：返回 false，等待态保持，错误进状态栏
    emit({ type: 'question-required', sessionId: 'session-current', request: { questionId: 'q-4', question: '再问一个？', createdAt: '2026-11-03T00:00:00.000Z' } })
    store.questionText = '自由文本回答'
    mockedRespondQuestion.mockImplementationOnce(() => {
      throw new Error('回答包含问题候选项之外的标签')
    })
    const failed = store.submitQuestionAnswer()
    expect(failed).toBe(false)
    expect(store.pendingQuestion?.questionId).toBe('q-4')
    expect(store.runStatus).toBe('回答包含问题候选项之外的标签')
    expect(store.runStatusType).toBe('error')
  })

  it('跳过问题：按当前 questionId 调 skipQuestion 并清空草稿', async () => {
    const store = useChatStore()
    mockedCreateSession.mockResolvedValue(createSessionView('session-current'))
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()

    emit({
      type: 'question-required',
      sessionId: 'session-current',
      request: {
        questionId: 'q-skip',
        question: '这个问题不重要',
        options: [{ label: '甲' }],
        createdAt: '2026-11-03T00:00:00.000Z',
      },
    })
    store.toggleQuestionOption('甲')

    store.skipCurrentQuestion()
    expect(mockedSkipQuestion).toHaveBeenCalledWith('q-skip')
    expect(store.questionSelection).toEqual([])
  })

  it('session-created（委派会话落盘，W3/W4）：项目匹配时把事件自带的摘要 upsert 进列表', async () => {
    const store = useChatStore()
    mockedCreateSession.mockResolvedValue(createSessionView('session-current'))
    await store.createNewSession('project-1', { skipReload: true })
    const emit = captureListener()
    mockedListSessions.mockClear()

    const summary = {
      sessionId: 'session-em',
      projectId: 'project-1',
      agent: 'element-manager',
      status: 'idle',
      title: '在 elements/ 下新建回归测试',
      createdAt: '2026-10-22T12:00:00.000Z',
      updatedAt: '2026-10-22T12:00:01.000Z',
      messageCount: 0,
    } as const

    // 未打开项目（currentProject 为空）：不进列表
    useProjectStore().currentProject = null
    emit({ type: 'session-created', sessionId: 'session-em', projectId: 'project-1', summary })
    expect(store.sessions.some((s) => s.sessionId === 'session-em')).toBe(false)
    expect(mockedListSessions).not.toHaveBeenCalled()

    // 打开的项目与事件匹配：摘要直接 upsert（不重新遍历文件系统——创建方连发落盘的
    // 写窗口内再遍历会漏掉新会话，W4 真机复现）
    const projectStore = useProjectStore()
    projectStore.currentProject = { id: 'project-1' } as never
    emit({ type: 'session-created', sessionId: 'session-em', projectId: 'project-1', summary })
    expect(mockedListSessions).not.toHaveBeenCalled()
    expect(store.sessions.some((s) => s.sessionId === 'session-em')).toBe(true)
    const entry = store.sessions.find((s) => s.sessionId === 'session-em')
    expect(entry?.title).toBe('在 elements/ 下新建回归测试')
    expect(entry?.agent).toBe('element-manager')

    // 重复事件（同 id）：原地替换不重复插入
    emit({ type: 'session-created', sessionId: 'session-em', projectId: 'project-1', summary })
    expect(store.sessions.filter((s) => s.sessionId === 'session-em')).toHaveLength(1)

    // 不匹配的项目：忽略
    emit({
      type: 'session-created',
      sessionId: 'session-other',
      projectId: 'project-2',
      summary: { ...summary, sessionId: 'session-other', projectId: 'project-2' },
    })
    expect(store.sessions.some((s) => s.sessionId === 'session-other')).toBe(false)
  })
})

describe('initSessions 首选会话恢复（工作区现场恢复 §3.4）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useProjectStore().currentProject = { id: 'project-1', name: '项目一', files: [] } as never
    vi.clearAllMocks()
    mockedIsAgentRunActive.mockReturnValue(false)
    mockedSubscribeAgentEvents.mockReturnValue(() => {})
    mockedEnqueueMessage.mockResolvedValue({ sessionId: 'session-current' })
  })

  it('记录的会话存在时优先激活（不再取最近一条）', async () => {
    mockedListSessions.mockResolvedValue([
      makeSummary('session-latest', '2026-11-07T10:00:00.000Z'),
      makeSummary('session-recorded', '2026-11-07T09:00:00.000Z'),
    ])
    mockedGetSession.mockResolvedValue(createSessionView('session-recorded'))

    const store = useChatStore()
    const view = await store.initSessions('project-1', 'session-recorded')

    expect(view.sessionId).toBe('session-recorded')
    expect(store.activeSessionId).toBe('session-recorded')
    expect(mockedGetSession).toHaveBeenCalledWith('project-1', 'session-recorded', { tailMessages: HISTORY_PAGE_SIZE })
  })

  it('记录的会话已不存在（失效）时回退最近一条', async () => {
    mockedListSessions.mockResolvedValue([
      makeSummary('session-latest', '2026-11-07T10:00:00.000Z'),
    ])
    mockedGetSession.mockResolvedValue(createSessionView('session-latest'))

    const store = useChatStore()
    const view = await store.initSessions('project-1', 'session-gone')

    expect(view.sessionId).toBe('session-latest')
    expect(store.activeSessionId).toBe('session-latest')
  })

  it('记录的会话读取失败（getSession 返回 null）时同样回退最近一条', async () => {
    mockedListSessions.mockResolvedValue([
      makeSummary('session-latest', '2026-11-07T10:00:00.000Z'),
      makeSummary('session-recorded', '2026-11-07T09:00:00.000Z'),
    ])
    // 首选会话读盘失败（文件损坏），最近一条正常
    mockedGetSession.mockImplementation((_projectId, sessionId) =>
      Promise.resolve(sessionId === 'session-recorded' ? null : createSessionView(sessionId ?? '')),
    )

    const store = useChatStore()
    const view = await store.initSessions('project-1', 'session-recorded')

    expect(view.sessionId).toBe('session-latest')
    expect(store.activeSessionId).toBe('session-latest')
  })

  it('无恢复记录（undefined）时保持现有默认：激活最近一条', async () => {
    mockedListSessions.mockResolvedValue([
      makeSummary('session-latest', '2026-11-07T10:00:00.000Z'),
    ])
    mockedGetSession.mockResolvedValue(createSessionView('session-latest'))

    const store = useChatStore()
    const view = await store.initSessions('project-1')

    expect(view.sessionId).toBe('session-latest')
  })
})

describe('会话归档（交互优化计划 §3）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useProjectStore().currentProject = { id: 'project-1', name: '项目一', files: [] } as never
    vi.clearAllMocks()
    mockedIsAgentRunActive.mockReturnValue(false)
    mockedSubscribeAgentEvents.mockReturnValue(() => {})
    mockedListSessions.mockResolvedValue([])
  })

  /** 建一个含若干会话的 store：全部激活为第一条 */
  async function setupStore(summaries: ReturnType<typeof makeSummary>[]) {
    const store = useChatStore()
    mockedListSessions.mockResolvedValue(summaries)
    mockedGetSession.mockImplementation((_projectId, sessionId) =>
      Promise.resolve(createSessionView(sessionId ?? '')),
    )
    await store.initSessions('project-1')
    return store
  }

  it('归档非激活会话：列表项带上 archivedAt，不改激活现场，fallbackTo 为 null', async () => {
    const store = await setupStore([
      makeSummary('session-a', '2026-11-07T10:00:00.000Z'),
      makeSummary('session-b', '2026-11-07T09:00:00.000Z'),
    ])
    expect(store.activeSessionId).toBe('session-a')

    mockedArchiveAgentSession.mockResolvedValue(
      { ...makeSummary('session-b', '2026-11-07T09:00:00.000Z'), archivedAt: '2026-11-07T11:00:00.000Z' },
    )
    const { fallbackTo } = await store.archiveSession('project-1', 'session-b')

    expect(fallbackTo).toBeNull()
    expect(store.activeSessionId).toBe('session-a') // 归档其他会话不改现场
    expect(store.sessions.find((s) => s.sessionId === 'session-b')?.archivedAt).toBe('2026-11-07T11:00:00.000Z')
  })

  it('归档激活会话：自动切到最近的未归档会话并返回 fallbackTo', async () => {
    const store = await setupStore([
      makeSummary('session-a', '2026-11-07T10:00:00.000Z'),
      makeSummary('session-b', '2026-11-07T09:00:00.000Z'),
    ])
    expect(store.activeSessionId).toBe('session-a')

    mockedArchiveAgentSession.mockResolvedValue(
      { ...makeSummary('session-a', '2026-11-07T10:00:00.000Z'), archivedAt: '2026-11-07T11:00:00.000Z' },
    )
    const { fallbackTo } = await store.archiveSession('project-1', 'session-a')

    expect(fallbackTo).toBe('session-b') // 列表已按 updatedAt 降序，第一条未归档即最近
    expect(store.activeSessionId).toBe('session-b')
  })

  it('归档唯一的会话（全部已归档）：新建空会话兜底', async () => {
    const store = await setupStore([makeSummary('session-a', '2026-11-07T10:00:00.000Z')])
    expect(store.activeSessionId).toBe('session-a')

    mockedArchiveAgentSession.mockResolvedValue(
      { ...makeSummary('session-a', '2026-11-07T10:00:00.000Z'), archivedAt: '2026-11-07T11:00:00.000Z' },
    )
    mockedCreateSession.mockResolvedValue(createSessionView('session-new'))

    const { fallbackTo } = await store.archiveSession('project-1', 'session-a')

    expect(fallbackTo).toBe('session-new')
    expect(store.activeSessionId).toBe('session-new')
  })

  it('恢复归档：只清 archivedAt，不改激活会话', async () => {
    const store = await setupStore([
      makeSummary('session-a', '2026-11-07T10:00:00.000Z'),
      makeSummary('session-b', '2026-11-07T09:00:00.000Z', { archivedAt: '2026-11-07T08:00:00.000Z' }),
    ])
    expect(store.activeSessionId).toBe('session-a')

    mockedArchiveAgentSession.mockResolvedValue(makeSummary('session-b', '2026-11-07T09:00:00.000Z'))
    await store.unarchiveSession('project-1', 'session-b')

    const restored = store.sessions.find((s) => s.sessionId === 'session-b')
    expect(restored?.archivedAt).toBeUndefined()
    expect(store.activeSessionId).toBe('session-a') // 长期恢复不抢占现场
  })

  it('运行态集合：run-start 记入（含后台会话），run-finish 按注册表收敛', async () => {
    const store = useChatStore()
    await store.initSessions('project-1')
    const emit = captureListener()

    // 后台委派会话运行：不在激活会话也要点亮
    emit({ type: 'run-start', runId: 'run-em', sessionId: 'session-em' } as AgentUiEvent)
    expect(store.runningSessionIds.has('session-em')).toBe(true)

    // 收尾时注册表已无该 driver：移除
    mockedIsAgentRunActive.mockReturnValue(false)
    emit({
      type: 'run-finish',
      runId: 'run-em',
      sessionId: 'session-em',
      result: { projectId: 'project-1', sessionId: 'session-em', turnChanges: [], sessionChangedFileCount: 0, session: createSessionView('session-em') },
    } as unknown as AgentUiEvent)
    expect(store.runningSessionIds.has('session-em')).toBe(false)

    // 新 run 的 run-start 先于旧 driver 收尾到达时：注册表仍有 driver，不误清
    emit({ type: 'run-start', runId: 'run-x', sessionId: 'session-x' } as AgentUiEvent)
    mockedIsAgentRunActive.mockReturnValue(true)
    emit({
      type: 'run-error',
      runId: 'run-x-old',
      sessionId: 'session-x',
      error: new Error('旧 driver 的迟到报错'),
    } as unknown as AgentUiEvent)
    expect(store.runningSessionIds.has('session-x')).toBe(true)
  })
})

describe('chat store 附件（图片与文件上传施工计划 §6.5）', () => {
  const imageInput: ImageAttachmentInput = {
    type: 'image',
    fileName: '截图.webp',
    mediaType: 'image/webp',
    data: new Uint8Array([1, 2, 3]),
    width: 2000,
    height: 1500,
    thumbnail: 'data:image/png;base64,dGh1bWJuYWls',
  }
  const fileInput: FileAttachmentInput = { type: 'file', fileName: '设定集.md', data: new TextEncoder().encode('# 设定') }
  /** 限额数值照引擎的限额常量抄一份 */
  const POLICY: AttachmentPolicyView = {
    supportsImageInput: true,
    limits: {
      maxImagesPerMessage: 5,
      maxFilesPerMessage: 5,
      requestImageBudgetBytes: 20 * 1024 * 1024,
      imageMaxEdge: 2000,
      imagePrimaryQuality: 0.9,
      imageMaxBase64Bytes: 5 * 1024 * 1024,
      imageFallbackEdge: 1600,
      imageFallbackQuality: 0.75,
      referenceFileMaxBytes: 1024 * 1024,
      referenceFileExtensions: ['.md', '.txt', '.json', '.csv', '.log', '.xml', '.yaml', '.yml'],
    },
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    useProjectStore().currentProject = { id: 'project-1', name: '项目一', files: [] } as never
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    mockedListSessions.mockResolvedValue([])
    mockedIsAgentRunActive.mockReturnValue(false)
    mockedSubscribeAgentEvents.mockReturnValue(() => {})
    mockedEnqueueMessage.mockResolvedValue({ sessionId: 'session-current' })
    mockedGetAttachmentPolicy.mockReturnValue(POLICY)
  })

  it('sendMessage 把附件透传给发送入口；空数组按不带附件处理；引擎拒收时返回 false', async () => {
    const store = useChatStore()
    mockedCreateSession.mockResolvedValue(createSessionView('session-current'))
    await store.createNewSession('project-1', { skipReload: true })

    expect(await store.sendMessage('请看这两份材料', undefined, 'queue', undefined, [imageInput, fileInput])).toBe(true)
    expect(mockedEnqueueMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      text: '请看这两份材料',
      attachments: [imageInput, fileInput],
    }))

    mockedEnqueueMessage.mockClear()
    expect(await store.sendMessage('再发一条', undefined, 'queue', undefined, [])).toBe(true)
    const call = mockedEnqueueMessage.mock.calls[0]![0] as Record<string, unknown>
    expect(call.attachments).toBeUndefined()

    // 引擎校验或落盘失败：发送入口抛错 → false、状态条给出原因；附件由界面回填
    mockedEnqueueMessage.mockRejectedValueOnce(new Error('每条消息最多 5 张图片、5 个文件'))
    expect(await store.sendMessage('带附件', undefined, 'queue', undefined, [imageInput])).toBe(false)
    expect(store.runStatusType).toBe('error')
    expect(store.runStatus).toBe('每条消息最多 5 张图片、5 个文件')
  })

  it('attachmentPolicy 随激活会话所属的项目取；没有会话或项目没打开时为 null', async () => {
    const store = useChatStore()
    expect(store.attachmentPolicy).toBeNull()
    expect(mockedGetAttachmentPolicy).not.toHaveBeenCalled()

    mockedCreateSession.mockResolvedValue(createSessionView('session-current'))
    await store.createNewSession('project-1', { skipReload: true })
    await nextTick()
    expect(mockedGetAttachmentPolicy).toHaveBeenLastCalledWith('project-1')
    expect(store.attachmentPolicy).toEqual(POLICY)

    // 项目没打开（运行时里没有这个项目）：取不到 → null，输入框据此不收附件
    mockedGetAttachmentPolicy.mockImplementationOnce(() => {
      throw new Error('项目未打开')
    })
    store.sessionView = { ...store.sessionView!, projectId: 'project-2' }
    await nextTick()
    expect(store.attachmentPolicy).toBeNull()

    // 切回已有策略的项目会重新取；没有会话时清空
    store.sessionView = { ...store.sessionView!, projectId: 'project-1' }
    await nextTick()
    expect(store.attachmentPolicy).toEqual(POLICY)
    store.sessionView = null
    await nextTick()
    expect(store.attachmentPolicy).toBeNull()
    expect(mockedGetAttachmentPolicy).toHaveBeenCalledTimes(3)
  })

  it('attachmentPolicy 随项目配置重取：模型菜单切换模型后，「是否支持图片」对着新模型（§13 第 2 条）', async () => {
    const projectStore = useProjectStore()
    const store = useChatStore()
    /** 只带 selection 的配置视图：附件策略只认主模型是谁 */
    const configOf = (modelId: string): ProjectConfigView =>
      ({ models: { selection: { providerId: 'p', modelId } } }) as unknown as ProjectConfigView
    // 项目快照带着配置（changeModelSelection 写回后由 updateCurrentProjectConfig 换掉 config）
    projectStore.currentProject = { ...projectStore.currentProject!, config: configOf('vision') }
    mockedGetAttachmentPolicy.mockReturnValue({ ...POLICY, supportsImageInput: true })
    mockedCreateSession.mockResolvedValue(createSessionView('session-current'))
    await store.createNewSession('project-1', { skipReload: true })
    await nextTick()
    expect(store.attachmentPolicy?.supportsImageInput).toBe(true)

    // 切到不支持图片的模型：配置换成新对象 → 重取，输入框据此拒收图片、发送按钮禁用
    mockedGetAttachmentPolicy.mockReturnValue({ ...POLICY, supportsImageInput: false })
    projectStore.currentProject = { ...projectStore.currentProject!, config: configOf('text') }
    await nextTick()
    expect(mockedGetAttachmentPolicy).toHaveBeenCalledTimes(2)
    expect(store.attachmentPolicy?.supportsImageInput).toBe(false)

    // 换了项目对象但配置没换（例如文件树刷新）：不重取
    projectStore.currentProject = { ...projectStore.currentProject! }
    await nextTick()
    expect(mockedGetAttachmentPolicy).toHaveBeenCalledTimes(2)
  })
})
