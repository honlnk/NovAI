import { RELATION_LEDGER_PATH } from '../types/relation'
import { TIMELINE_LEDGER_PATH } from '../types/timeline'
import {
  createChatSession,
  enqueueChatMessage,
  runChatDriver,
  wakeChatDriver,
  stopChatDriver,
  isChatDriverActive,
  compactChatSession,
  DEFAULT_SESSION_TITLE,
  deriveSessionTitle,
  type ManualCompactionOutcome,
  type SessionEvent,
} from '../core/chat/session'
import {
  removeFromInbox,
  replaceInInbox,
  moveToNextStep,
} from '../core/chat/inbox'
import {
  saveSession,
  loadSession,
  deleteSessionFile,
  listSessionMetas,
} from '../core/chat/session-store'
import { persistAttachments } from '../core/chat/attachments-store'
import { ATTACHMENT_ONLY_TITLE } from '../core/agent/attachments'
import { getAgentRole } from '../core/agent/roles'
import type { AgentRoleId } from '../core/agent/roles'
import { deriveChatTargetFromPath } from '../core/chat/target'
import { readNovAiOverview, readOutlinePrompt, readSystemPrompt } from '../core/fs/project-fs'
import { countDiffLines } from '../core/tools/file-tools/diff-line-stats'
import type { ConfirmHandler } from '../core/agent/tool-execution'
import type {
  AskUserQuestionHandler,
  AskUserQuestionInput,
  AskUserQuestionOutput,
} from '../core/agent/ask-user-question'
import { INIT_NOVEL_PROMPT } from '../core/agent/init-novel-prompt'
import {
  ELEMENT_MANAGER_TASK_PROMPT,
  buildElementManagerTaskText,
  type DelegationSessionRunner,
  type DelegationSessionResult,
} from '../core/agent/element-manager'
import type { FileChange, WriteConfirmation } from '../core/tools/types'
import type {
  AttachmentInput,
  ChatMessage,
  ChatSessionState,
  ChatTargetContext,
  ChatTurnInput,
  FileChangeRecord,
} from '../types/chat'
import type { ProjectSnapshot } from '../types/project'

/**
 * /生成项目记忆 斜杠命令的驱动 prompt。
 * app 层通过 services 入口导入，选中命令后作为用户意图发送给 Agent，由 Agent 扫描项目并生成/更新 prompts/NovAI.md。
 */
export { INIT_NOVEL_PROMPT }

/**
 * /管理要素 斜杠命令的驱动 prompt。
 * 指示主 Agent 立即委派 DelegateToElementManager（要素管理员子代理）管理要素库，并转述其结构化汇报。
 */
export { ELEMENT_MANAGER_TASK_PROMPT }

/** 手动压缩（/压缩上下文）的结果类型，app 层据 kind 与 reason 写状态栏文案。 */
export type { ManualCompactionOutcome }

import {
  getRuntimeProject,
  requireRuntimeProject,
} from './project-runtime'
import type {
  AgentUiEvent,
  AskUserQuestionAnswerView,
  AskUserQuestionRequestView,
  ChangedFileView,
  FileChangeRecordView,
  ChatHistoryPageView,
  ChatMessageView,
  ChatSessionSummaryView,
  ChatSessionView,
  ChatTargetView,
  FileChangeConfirmationView,
  NovAiError,
  QueuedMessageView,
  RunAgentTurnResult,
  ToolNameView,
  TurnFileChangeView,
  WriteConfirmationView,
} from './types'

/**
 * 会话内存态：key 为 sessionId（一个项目可同时驻留多个历史会话）。
 * 从「单项目单会话」升级为「多会话」，支持历史会话切换。
 *
 * 用 Map 的插入顺序天然作为 LRU：访问/写入时 delete+set 把条目移到末尾（最近），
 * 超过 MAX_CACHED_SESSIONS 时从头部（最旧）淘汰。项目关闭时由 evictProjectSessions
 * 整体清理该项目条目，避免长期累积内存泄漏。
 */
const sessionMap = new Map<string, ChatSessionState>()

/** 内存驻留会话上限。超过则按 LRU 淘汰最旧条目；冷数据回退到从盘读取。 */
const MAX_CACHED_SESSIONS = 16

// 确认注册表：confirmationId -> resolve。UI 调 respondConfirmation 时取出来 resolve，
// 唤醒在 confirm 回调里 await 的 Agent Loop。条目带 sessionId：确认链按会话路由——
// 委派会话与主会话各自的待确认互不影响（一个会话收敛/出错只清理自己的）。
type PendingConfirmation = {
  projectId: string
  sessionId: string
  /** 确认卡视图快照（confirmations-updated 广播与会话徽标用） */
  view: FileChangeConfirmationView
  resolve: (decision: { accepted: boolean }) => void
}
const confirmationMap = new Map<string, PendingConfirmation>()

/** 某会话当前的待确认快照（按注册顺序）；confirmations-updated 事件的载荷。 */
function snapshotPendingConfirmations(sessionId: string): FileChangeConfirmationView[] {
  return [...confirmationMap.values()]
    .filter((pending) => pending.sessionId === sessionId)
    .map((pending) => pending.view)
}

/** 广播某会话的待确认快照（确认卡新增/被 resolve 后调用；会话列表徽标据此更新）。 */
function broadcastSessionConfirmations(sessionId: string): void {
  broadcastAgentEvent({
    type: 'confirmations-updated',
    sessionId,
    confirmations: snapshotPendingConfirmations(sessionId),
  })
}

// 提问注册表（仿确认链）：questionId -> resolve。AskUserQuestion 工具在 run 内
// await 提问回调挂起，UI 调 respondQuestion/skipQuestion 时 resolve，Agent Loop
// 以工具结果继续。与确认链同构的关键差异：resolve 前先原位补全提问卡消息的
// answer 字段（会话对象共享，session.messages 里的卡随之只读化）。
type PendingQuestion = {
  /** 提问请求 id（= 工具调用 id = 提问卡消息的 questionId） */
  questionId: string
  projectId: string
  sessionId: string
  /** 提问请求视图快照（questions-updated 广播与会话徽标用） */
  view: AskUserQuestionRequestView
  resolve: (output: AskUserQuestionOutput) => void
}
const questionMap = new Map<string, PendingQuestion>()

/** 某会话当前的待回答提问快照（按注册顺序）；questions-updated 事件的载荷。 */
function snapshotPendingQuestions(sessionId: string): AskUserQuestionRequestView[] {
  return [...questionMap.values()]
    .filter((pending) => pending.sessionId === sessionId)
    .map((pending) => pending.view)
}

/** 广播某会话的待回答快照（提问注册/resolve 后调用；会话列表徽标据此更新）。 */
function broadcastSessionQuestions(sessionId: string): void {
  broadcastAgentEvent({
    type: 'questions-updated',
    sessionId,
    questions: snapshotPendingQuestions(sessionId),
  })
}

/** 每个项目当前激活的会话 id；新建/切换/删除时维护。 */
const activeSessionByProject = new Map<string, string>()

/**
 * 会话是否处于不可淘汰状态（数据安全计划 §3-4「会话持久化」）：driver 活跃
 * （运行中）、有未决写确认（等待用户确认）或有待回答提问（等待用户回答）。
 * 这些会话被 LRU 淘汰后，归档/回答等操作会从盘读回旧副本改字段再整份写回，
 * 被收尾的运行状态覆盖（归档丢失、答案回退）；空闲会话不受保护。
 */
function isSessionEvictionProtected(sessionId: string): boolean {
  if (isChatDriverActive(sessionId)) {
    return true
  }
  for (const pending of confirmationMap.values()) {
    if (pending.sessionId === sessionId) {
      return true
    }
  }
  for (const pending of questionMap.values()) {
    if (pending.sessionId === sessionId) {
      return true
    }
  }
  return false
}

/**
 * 写入会话缓存：delete 后 set 把条目移到 Map 末尾（标记为最近使用），
 * 再在超限时淘汰最旧的未保护条目。所有缓存插入统一走这里，保证 LRU 一致性。
 * 运行中/等待确认/等待提问的会话跳过淘汰（宁可超容驻留，也不让旧副本写回）；
 * 它们回到空闲后，下一次 cacheSession 触发时会重新收敛到容量上限内。
 *
 * 导出仅供单测直接驱动缓存（验证 LRU 淘汰 / 项目级清理），业务代码不应直接调用。
 */
export function cacheSession(session: ChatSessionState) {
  sessionMap.delete(session.sessionId)
  sessionMap.set(session.sessionId, session)
  while (sessionMap.size > MAX_CACHED_SESSIONS) {
    const evictable = Array.from(sessionMap.keys()).find((id) => !isSessionEvictionProtected(id))
    if (evictable === undefined) {
      break
    }
    sessionMap.delete(evictable)
  }
}

// ---------- 会话串行保存队列（数据安全计划 §3-4） ----------
// 同一会话的保存请求（提问、回答、归档、恢复、重命名、任务收尾）按发生顺序串行
// 执行；真正写盘前重新取权威快照（缓存命中的同一对象），先启动的旧快照不会后写盘。
// 不同会话各自一条队列互不阻塞——不以全局锁拖慢整个工作台。
const sessionSaveQueues = new Map<string, Promise<void>>()

/**
 * 把一次会话落盘排进该会话的串行队列。
 *
 * - 写盘前再查一次墓碑：删除会话与在途保存并发时，晚到的写不得复活刚删的文件；
 * - 快照取 sessionMap 里的当前对象（各路径的修改都累积在同一对象上）；已被淘汰的
 *   空闲会话回退用入队时的对象；
 * - background 标签供 fire-and-forget 路径（提问卡/回答落盘）：失败广播
 *   session-save-failed（可观测），而不是 `.catch(() => {})` 静默吞掉；缺省失败
 *   直接抛给调用方（归档/重命名等 await 路径自带界面反馈）。
 */
function enqueueSessionSave(input: {
  project: ProjectSnapshot
  session: ChatSessionState
  options?: { touchUpdatedAt?: boolean }
  /** fire-and-forget 场景标签（写入 session-save-failed 的 reason） */
  background?: string
}): Promise<void> {
  const sessionId = input.session.sessionId
  const prev = sessionSaveQueues.get(sessionId) ?? Promise.resolve()
  const run = prev
    .catch(() => {}) // 前一次失败不断链：后续保存照常执行
    .then(async () => {
      if (deletedSessionIds.has(sessionId)) {
        return
      }
      const authoritative = sessionMap.get(sessionId) ?? input.session
      await saveSession(input.project, authoritative, input.options)
    })
  sessionSaveQueues.set(sessionId, run)
  const cleanup = () => {
    if (sessionSaveQueues.get(sessionId) === run) {
      sessionSaveQueues.delete(sessionId)
    }
  }
  void run.then(cleanup, cleanup)
  const background = input.background
  if (background !== undefined) {
    void run.catch((error) => {
      broadcastAgentEvent({
        type: 'session-save-failed',
        sessionId,
        projectId: input.project.id,
        reason: background,
        message: error instanceof Error ? error.message : String(error),
      })
    })
  }
  return run
}

/**
 * 项目级清理：移除该项目的所有驻留会话 + 激活态 + 串行保存队列。
 * 供 closeProject / deleteRecentProject 在释放运行时项目时调用，避免历史会话累积泄漏。
 */
export function evictProjectSessions(projectId: string) {
  for (const [id, session] of sessionMap) {
    if (session.projectId === projectId) {
      sessionMap.delete(id)
      sessionSaveQueues.delete(id)
    }
  }
  for (const [id, tombstoneProjectId] of deletedSessionIds) {
    if (tombstoneProjectId === projectId) {
      deletedSessionIds.delete(id)
    }
  }
  activeSessionByProject.delete(projectId)
  lastActiveFilePathByProject.delete(projectId)
}

/** 测试专用：重置 module-global 缓存，避免用例间状态串扰。 */
export function _clearSessionCacheForTest() {
  sessionMap.clear()
  sessionSaveQueues.clear()
  activeSessionByProject.clear()
  lastActiveFilePathByProject.clear()
  deletedSessionIds.clear()
  confirmationMap.clear()
  questionMap.clear()
}

/** 测试专用：读取当前缓存内的 sessionId 列表（按 LRU 顺序，最近使用在末尾）。 */
export function _getCachedSessionIdsForTest(): string[] {
  return Array.from(sessionMap.keys())
}

export function deriveTargetFromPath(path?: string | null): ChatTargetView | null {
  return toChatTargetView(deriveChatTargetFromPath(path))
}

/** 新建会话；agent 指定驱动角色（缺省主角色）——直聊入口用 'element-manager' 新建要素管理员会话。 */
export async function createSession(
  projectId: string,
  options?: { agent?: AgentRoleId },
): Promise<ChatSessionView> {
  const project = requireRuntimeProject(projectId)

  const session = createChatSession(projectId, options)
  cacheSession(session)
  activeSessionByProject.set(projectId, session.sessionId)

  // 新建即落盘，确保列表能立即看到（即便用户还没发消息）
  await enqueueSessionSave({ project, session })

  return toChatSessionView(session)
}

/**
 * 取会话视图。sessionId 缺省时返回该项目当前激活会话。
 * 内存未命中时从文件系统加载并缓存，支持「冷启动后查看历史会话」。
 *
 * options.tailMessages：只返回尾部 N 条消息（长会话分页窗口，游标为 append-only
 * 数组下标）；不传返回全量。截断时 view 带 historyStart（窗口首条的全量下标）。
 */
export async function getSession(
  projectId: string,
  sessionId?: string,
  options?: { tailMessages?: number },
): Promise<ChatSessionView | null> {
  const targetId = sessionId ?? activeSessionByProject.get(projectId)
  if (!targetId) {
    return null
  }

  const session = await resolveSession(projectId, targetId)
  if (!session) {
    return null
  }

  // 若传了 sessionId 且与当前激活不同，则切换激活
  if (sessionId && activeSessionByProject.get(projectId) !== sessionId) {
    activeSessionByProject.set(projectId, sessionId)
  }

  return toChatSessionView(session, options)
}

/**
 * 往前翻一页历史：返回窗口 [start, before) 的消息视图。
 * before = 当前窗口起点（全量数组下标），钳制到 [0, 总数]；会话不存在返回 null。
 * 窗口内的 change-summary 照常从完整账本解析 changes。
 */
export async function loadOlderMessages(
  projectId: string,
  sessionId: string,
  options: { before: number; count: number },
): Promise<ChatHistoryPageView | null> {
  const session = await resolveSession(projectId, sessionId)
  if (!session) {
    return null
  }

  const total = session.messages.length
  const before = Math.min(Math.max(0, options.before), total)
  const start = Math.max(0, before - Math.max(0, options.count))
  return {
    messages: session.messages.slice(start, before).map((message) => toChatMessageView(message, session.changeLedger)),
    start,
  }
}

/** 列出项目下所有历史会话摘要（按 updatedAt 降序）。 */
export async function listSessions(
  projectId: string,
): Promise<ChatSessionSummaryView[]> {
  const project = requireRuntimeProject(projectId)
  const metas = await listSessionMetas(project)

  return metas.map((meta) => ({
    sessionId: meta.sessionId,
    projectId,
    ...(meta.agent ? { agent: meta.agent } : {}),
    title: meta.title,
    ...(meta.archivedAt ? { archivedAt: meta.archivedAt } : {}),
    status: meta.status,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    messageCount: meta.messageCount,
  }))
}

/**
 * 归档/恢复会话（交互优化计划 §3.3）：只改 archivedAt，不改 updatedAt、不停止
 * 运行中的 driver——归档是列表归类行为，会话本身照常收尾落盘（落盘的快照里
 * archivedAt 已在，driver 复写不会丢）。返回更新后的摘要视图供前端即时刷新。
 */
export async function archiveAgentSession(
  projectId: string,
  sessionId: string,
  archived: boolean,
): Promise<ChatSessionSummaryView> {
  const project = requireRuntimeProject(projectId)
  const session = await resolveSession(projectId, sessionId)
  if (!session) {
    throw new Error(`会话不存在或已删除：${sessionId}`)
  }

  if (archived) {
    session.archivedAt = new Date().toISOString()
  } else {
    delete session.archivedAt
  }
  await enqueueSessionSave({ project, session, options: { touchUpdatedAt: false } })

  return {
    sessionId: session.sessionId,
    projectId,
    ...(session.agent ? { agent: session.agent } : {}),
    ...(session.archivedAt ? { archivedAt: session.archivedAt } : {}),
    status: session.status,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messageCount: session.messages.length,
  }
}

/** 重命名会话标题（只改 state.title，不动文件名）。返回更新后的视图。 */
export async function renameSession(
  projectId: string,
  sessionId: string,
  title: string,
): Promise<ChatSessionView> {
  const project = requireRuntimeProject(projectId)
  const session = await resolveSession(projectId, sessionId)
  if (!session) {
    throw new Error(`会话不存在或已删除：${sessionId}`)
  }

  session.title = title.trim() || DEFAULT_SESSION_TITLE
  await enqueueSessionSave({ project, session })

  return toChatSessionView(session)
}

/** 已删除会话的墓碑（id → projectId）：driver 收尾、串行保存队列写盘与缓存未命中的读盘据此静默跳过，避免在途操作把刚删的会话文件复活。不用 sessionMap 存在性判断——受保护会话之外仍可能被淘汰，存在性会误伤正常收尾。 */
const deletedSessionIds = new Map<string, string>()

/** 删除会话：先停 driver（运行中的会话被删后，收尾落盘会把刚删的文件复活），再排空该会话的串行保存队列（删除必然落在最后一次保存之后），最后删文件 + 移出内存；若删的是激活会话则激活置空（由前端决定后续切到哪条）。 */
export async function deleteSession(projectId: string, sessionId: string): Promise<void> {
  const project = requireRuntimeProject(projectId)

  stopChatDriver(sessionId)
  deletedSessionIds.set(sessionId, projectId)
  // 挂起的提问一并取消（resolve 为 cancelled）：注册表不能遗留指向已删会话的条目
  cancelPendingSessionQuestions(sessionId)
  // 排空在途保存：写与删同经队列定序，删文件不会插进两次保存之间
  const pending = sessionSaveQueues.get(sessionId)
  if (pending) {
    await pending.catch(() => {})
  }
  await deleteSessionFile(project, sessionId)
  sessionMap.delete(sessionId)
  sessionSaveQueues.delete(sessionId)

  if (activeSessionByProject.get(projectId) === sessionId) {
    activeSessionByProject.delete(projectId)
  }
}

/**
 * 取会话状态：内存优先，未命中则从盘读入并缓存。
 * 这是 sessionMap 多会话化后的统一读取入口。已删会话（墓碑）缓存未命中时
 * 不得从盘读回——在途写复活文件后，这里会把已删会话重新加载进保存流程。
 */
async function resolveSession(
  projectId: string,
  sessionId: string,
): Promise<ChatSessionState | null> {
  const cached = sessionMap.get(sessionId)
  if (cached) {
    // 命中即回插，刷新 LRU 顺序（最近使用移到末尾）
    cacheSession(cached)
    return cached
  }

  if (deletedSessionIds.has(sessionId)) {
    return null
  }

  const project = requireRuntimeProject(projectId)
  const loaded = await loadSession(project, sessionId)
  if (!loaded) {
    return null
  }

  cacheSession(loaded)
  return loaded
}

// ---------- 事件总线（driver 后台跑，UI 靠订阅收事件；不再随单次调用 await 整轮） ----------

type AgentEventListener = (event: AgentUiEvent) => void
const agentEventListeners = new Set<AgentEventListener>()

/** 订阅 Agent 全局事件流（事件带 sessionId 路由，订阅方自行过滤激活会话）；返回退订函数。 */
export function subscribeAgentEvents(listener: AgentEventListener): () => void {
  agentEventListeners.add(listener)
  return () => {
    agentEventListeners.delete(listener)
  }
}

function broadcastAgentEvent(event: AgentUiEvent): void {
  for (const listener of agentEventListeners) {
    listener(event)
  }
}

/** 收件箱视图：next-turn → queued（排队），next-step → steering（插话），全量快照（队列很短）。 */
function toQueueView(session: ChatSessionState): QueuedMessageView[] {
  return [
    ...(session.inbox?.nextTurn ?? []).map((message) => ({ ...message, placement: 'queued' as const })),
    ...(session.inbox?.nextStep ?? []).map((message) => ({ ...message, placement: 'steering' as const })),
  ]
}

function broadcastQueueUpdated(session: ChatSessionState): void {
  broadcastAgentEvent({ type: 'queue-updated', sessionId: session.sessionId, queue: toQueueView(session) })
}

/**
 * 每个项目最近一次入队时的激活文件（唤醒快照的兜底来源）：主路径是消息级快照
 * （QueuedMessage.activeFilePath，排队多条各用各的）；仅旧队列消息无字段、或
 * steer-only 轮没有 followup 可携带时，driver 起跑才回退读这里。
 */
const lastActiveFilePathByProject = new Map<string, string | null>()

/**
 * 发送入口（入队永远先于唤醒）：消息先耐久入队会话收件箱，再唤醒 driver，立即返回。
 * - mode 'queue'：next-turn 排队，每条独占一个未来 turn（空闲时效果等同直接发送）；
 * - mode 'steer'：next-step 插话，下一个 step 边界整批生效。
 * driver 活着时不重复唤醒（core 闩锁：它在抽干点自己取；停止竞态由 pendingWake 兜底）。
 * 带附件时先落盘再入队（《图片与文件上传施工计划》§6.6）：校验不过或写文件失败在这里抛错，
 * 消息不入队，界面把草稿和附件放回输入框。
 */
export async function enqueueMessage(input: {
  projectId: string
  sessionId?: string
  text: string
  /**
   * 气泡显示文本（显示/指令分离，交互优化计划 §3.2）：斜杠命令发送时由 app 层传
   * 用户原草稿，text 为展开后的驱动 prompt。缺省即普通消息（渲染 text）。
   */
  displayLabel?: string
  quote?: string
  mode: 'queue' | 'steer'
  /** 发送时打开的文件路径（隐式上下文，目标解析用快照） */
  activeFilePath?: string | null
  /** 匿名联网配额身份（托管 linkseek 绿灯），由 app 层生成后随消息注入 */
  webClientId?: string
  /** 附件内容：图片是重编码后的字节，参考文件是原始字节；落盘后入队的消息只带引用 */
  attachments?: AttachmentInput[]
}): Promise<{ sessionId: string }> {
  const project = requireRuntimeProject(input.projectId)

  const session = input.sessionId
    ? await resolveSession(input.projectId, input.sessionId)
    : await resolveActiveOrCreate(input.projectId)
  if (!session) {
    throw new Error(`会话不存在或已删除：${input.sessionId}`)
  }

  // 附件只有主智能体收（D5）：要素管理员直聊没有附件入口，这里再兜一道
  if (input.attachments && input.attachments.length > 0 && session.agent && session.agent !== 'main') {
    throw new Error('当前会话的角色不支持附件')
  }
  // 先落盘、再入队：这里抛错则消息不入队
  const attachments = input.attachments && input.attachments.length > 0
    ? await persistAttachments(project.fs, session.sessionId, input.attachments)
    : undefined

  cacheSession(session)
  activeSessionByProject.set(input.projectId, session.sessionId)
  if (input.activeFilePath !== undefined) {
    lastActiveFilePathByProject.set(input.projectId, input.activeFilePath)
  }

  // 首轮标题快照：唤醒前记下「此前无用户消息」与首批文本，driver 收尾时派生标题
  const hadNoUserMessage = !session.messages.some((m) => m.role === 'user')
  const titleBeforeRun = session.title

  // 呈现归属在发送那一刻定（dsh 同款）：driver 在跑 → 真排队，排队栏要立刻显示它；
  // 空闲 → 唤醒后首批即被取走开跑，不算排队。装配 turn 输入要读文件，唤醒有一段
  // 窗口，空闲发送在这段窗口里不得以「排队」形态广播（排队栏会闪一下再跳成气泡）
  const driverActive = isChatDriverActive(session.sessionId)

  enqueueChatMessage(session, input.mode === 'steer' ? 'next-step' : 'next-turn', {
    text: input.text,
    quote: input.quote,
    // 消息级快照：排队执行时按「发送那一刻」的文件解析目标，不被后来的入队覆盖
    ...(input.activeFilePath !== undefined ? { activeFilePath: input.activeFilePath } : {}),
    // 显示/指令分离：气泡、队列与自动标题用用户原草稿，内部 prompt 不外露
    ...(input.displayLabel !== undefined ? { displayLabel: input.displayLabel } : {}),
    ...(attachments ? { attachments } : {}),
  })
  // 耐久入队先于唤醒（刷新后队列还在，不自动消费）
  await enqueueSessionSave({ project, session })
  if (driverActive) {
    broadcastQueueUpdated(session)
  }

  void wakeSessionDriver({
    project,
    session,
    webClientId: input.webClientId,
    titleContext: {
      hadNoUserMessage,
      titleBeforeRun,
      // 自动标题取用户原草稿（斜杠命令显示命令名+参数，不暴露内部 prompt 全文）；
      // 只有附件没写字时没有原句可取，标题用「附件消息」（D8）
      firstUserText: deriveTitleSourceText(input.displayLabel ?? input.text, Boolean(attachments)),
    },
  }).catch((error) => {
    // 唤醒在 driver-start 之前失败（装配 turn 输入读文件出错）：消息已耐久入队，
    // 补发排队快照让它留在排队栏可见，而不是静默消失
    broadcastQueueUpdated(session)
    console.error('唤醒 driver 失败，消息保留在队列中', error)
  })
  return { sessionId: session.sessionId }
}

/** 自动标题的来源文本：斜杠命令取显示草稿；只有附件没写字时用「附件消息」兜底（D8）。 */
function deriveTitleSourceText(draft: string, hasAttachments: boolean): string {
  if (!draft.trim() && hasAttachments) {
    return ATTACHMENT_ONLY_TITLE
  }
  return draft
}

/** 排队消息操作：编辑 / 删除（撤回）/ 立即插话（仅运行中可用，否则报错由 UI toast）。 */
export async function updateQueuedMessage(input: {
  projectId: string
  sessionId: string
  id: string
  /** edit：text 为展开后的驱动指令，displayLabel 为新显示草稿（编辑重推导，app 层负责展开） */
  action: { kind: 'edit'; text: string; displayLabel?: string } | { kind: 'remove' } | { kind: 'steer' }
}): Promise<void> {
  const project = requireRuntimeProject(input.projectId)
  const session = await resolveSession(input.projectId, input.sessionId)
  if (!session) {
    throw new Error(`会话不存在或已删除：${input.sessionId}`)
  }

  if (input.action.kind === 'edit') {
    session.inbox = replaceInInbox(session.inbox, input.id, input.action.text, input.action.displayLabel)
  } else if (input.action.kind === 'remove') {
    session.inbox = removeFromInbox(session.inbox, input.id)
  } else {
    // 升级为插话：driver 活着才有下一抽干点；它会话对象共享，下一 step 边界自然生效，无需唤醒
    if (!isChatDriverActive(session.sessionId)) {
      throw new Error('仅运行中可把排队消息升级为插话')
    }
    session.inbox = moveToNextStep(session.inbox, input.id)
  }

  await enqueueSessionSave({ project, session })
  broadcastQueueUpdated(session)
}

/**
 * 停止指定会话的运行：abort 当前 turn + 清闩锁；队列保留不自动续跑。
 * 挂起提问按取消、挂起确认按拒绝 resolve（§8：停止运行后服务层收敛等待状态，
 * 不留下永久等待；abort 中断的 confirm await 只丢弃 Promise，注册表条目由此处清出）。
 */
export function stopAgentRun(sessionId: string): void {
  stopChatDriver(sessionId)
  cancelPendingSessionQuestions(sessionId)
  rejectPendingSessionConfirmations(sessionId)
}

/** 指定会话的 driver 是否活着（store 切换会话时恢复 isRunning 用）。 */
export function isAgentRunActive(sessionId: string): boolean {
  return isChatDriverActive(sessionId)
}

/**
 * 手动压缩会话上下文（/压缩上下文）：驱动器空闲时把当前模型视图的早期历史
 * 浓缩为检查点摘要并落盘；压缩产生的 context-summary 消息即时广播给 UI。
 * 运行中的会话拒绝手动压缩——driver 正持有同一视图，并发改写会互相踩。
 */
export async function compactSession(input: {
  projectId: string
  sessionId: string
}): Promise<ManualCompactionOutcome> {
  const project = requireRuntimeProject(input.projectId)
  const session = await resolveSession(input.projectId, input.sessionId)
  if (!session) {
    throw new Error(`会话不存在或已删除：${input.sessionId}`)
  }
  if (isChatDriverActive(session.sessionId)) {
    throw new Error('会话运行中不能手动压缩，请等待本轮结束或先停止运行')
  }

  // 特化角色（要素管理员直聊）用其覆盖模型配置生成摘要，与运行时口径一致
  const role = getAgentRole(session.agent)
  const effectiveConfig = role.mergeConfig?.(project.config) ?? project.config

  const outcome = await compactChatSession({ session, config: effectiveConfig })

  // 本地命令状态行（§3.2）：执行结果落成紧凑消息随会话持久化，刷新后在原位可查。
  // 排队中/执行中不落消息（状态栏就地反馈）；driver 忙的拒绝在 UI 层提示，不落盘。
  const statusLine: ChatMessage = {
    id: createMessageId(),
    role: 'system',
    kind: 'local-command',
    command: '/压缩上下文',
    outcome: outcome.kind === 'compacted' ? 'completed' : outcome.kind === 'noop' && outcome.reason === 'nothing-to-compact' ? 'noop' : 'failed',
    summary: outcome.kind === 'compacted'
      ? `已压缩 ${outcome.compactedMessageCount} 条早期消息（约 ${outcome.originalTokens} → ${outcome.summaryTokens} token）`
      : outcome.kind === 'noop' && outcome.reason === 'nothing-to-compact'
        ? '没有可压缩的早期历史，未做修改'
        : '压缩摘要未通过校验，上下文未改动',
    ...(outcome.kind === 'noop' && outcome.reason === 'summary-rejected'
      ? { detail: '生成的摘要内容未通过长度/格式校验（宁缺毋滥防线），本次上下文保持原样，可稍后重试。' }
      : {}),
    createdAt: new Date().toISOString(),
  }
  session.messages = [...session.messages, statusLine]
  await enqueueSessionSave({ project, session })
  emitMessageEvent(statusLine, session.sessionId, session.changeLedger)

  if (outcome.kind === 'compacted') {
    const summary = session.messages[session.messages.length - 2]
    if (summary) {
      emitMessageEvent(summary, session.sessionId, session.changeLedger)
    }
  }
  return outcome
}

type DriverTitleContext = {
  hadNoUserMessage: boolean
  titleBeforeRun: string
  firstUserText: string
}

/**
 * 组装某会话一次运行的 turn input（主会话与委派会话共用）：角色配置合成
 * （要素管理员的模型/权限档覆盖，每次取当时值、运行中定格；合成后的 project 快照让
 * 权限判定与工具执行同步用该角色档位）+ 提示词家族读取 + 按会话路由的确认链。
 * 指令走收件箱首批，driver 不直接消费 instruction。
 */
async function buildSessionTurnInput(input: {
  project: ProjectSnapshot
  session: ChatSessionState
  /** 覆盖「最近入队时激活文件」回退（委派会话显式传 null：任务自包含，不吃主会话现场）。 */
  activeFilePath?: string | null
}): Promise<ChatTurnInput> {
  const { project, session } = input

  const role = getAgentRole(session.agent)
  const effectiveConfig = role.mergeConfig?.(project.config) ?? project.config
  const effectiveProject = effectiveConfig === project.config
    ? project
    : { ...project, config: effectiveConfig }

  // 大纲与项目记忆：走 user-role 注入链路，特化角色是否注入由 runDriverTurn 按角色声明取舍
  // （system 恒定对前缀缓存友好，记忆是背景可被用户当轮指令压过）。
  const outlinePath = project.config.settings.activeOutlinePath ?? null
  const outlineContent = await readOutlinePrompt(project.fs, outlinePath)
  const novaiOverview = await readNovAiOverview(project.fs)
  // 写工具确认回调：构造预览 → 广播 confirmation-required → 等 UI 调 respondConfirmation。
  // 非主角色会话的确认卡带角色标签（「要素管理员」），UI 区分请求方。
  const confirm: ConfirmHandler = (request) =>
    requestConfirmation(
      session.sessionId,
      project.id,
      role.id === 'main' ? request : { ...request, agentLabel: role.displayName },
    )

  // 主动提问回调：仅主智能体（要素管理员直聊/委派不问用户，工具面里也没装该工具）。
  // 构造 → 广播 question-required → 等 UI 调 respondQuestion/skipQuestion → resolve 回灌。
  const askUser: AskUserQuestionHandler | undefined = role.id === 'main'
    ? (input) => requestQuestion(session.sessionId, project.id, input)
    : undefined

  return {
    // 指令走收件箱首批，driver 不直接消费 instruction/quote
    instruction: '',
    project: effectiveProject,
    config: effectiveConfig,
    systemPrompt: await readSystemPrompt(project.fs),
    novaiOverview,
    outline: { path: outlinePath, content: outlineContent },
    activeFilePath: input.activeFilePath !== undefined
      ? input.activeFilePath
      : lastActiveFilePathByProject.get(project.id) ?? null,
    confirm,
    ...(askUser ? { askUser } : {}),
  }
}

/**
 * driver 运行事件转发器（主会话与委派会话共用）：流式 delta 原样广播（携会话 id 供
 * UI 路由）、收件箱快照广播、账本高水位实时 file-changed、message 事件转 view 广播。
 */
function createSessionEventForwarder(session: ChatSessionState, ledgerBaseline: number) {
  // file-changed 实时广播的高水位：message 事件到达时把账本新增段立即广播出去，
  // 前端据此在运行中刷新文件树 / 重读打开的文件（旧实现攒到 driver-finish 批量补发）。
  let emittedLedgerCount = ledgerBaseline
  return (event: SessionEvent) => {
    // 流式 delta 原样广播（携会话 id 供 UI 路由），不进 emitMessageEvent
    if (event.type === 'message-delta') {
      broadcastAgentEvent({
        type: 'message-delta',
        sessionId: session.sessionId,
        messageId: event.messageId,
        text: event.text,
      })
      return
    }
    if (event.type === 'message-reasoning-delta') {
      broadcastAgentEvent({
        type: 'message-reasoning-delta',
        sessionId: session.sessionId,
        messageId: event.messageId,
        text: event.text,
      })
      return
    }
    // 服务商用量的界面事件（多模型接入计划 §5.4）：输入框用量环与悬停卡片读取；
    // usage 缺省 = 上报值已失效（压缩重置），界面回退 estimatedTokens 估算显示
    if (event.type === 'model-usage') {
      broadcastAgentEvent({
        type: 'model-finish',
        sessionId: session.sessionId,
        step: event.step,
        toolCallCount: event.toolCallCount,
        ...(event.finishReason ? { finishReason: event.finishReason } : {}),
        ...(event.usage ? { usage: event.usage } : {}),
        ...(event.estimatedTokens !== undefined ? { estimatedTokens: event.estimatedTokens } : {}),
        ...(event.breakdown ? { breakdown: event.breakdown } : {}),
      })
      return
    }
    // 收件箱被抽干（首批 claim / steer 抽干点）→ 全量快照广播
    if (event.type === 'inbox-updated') {
      broadcastQueueUpdated(event.session)
      return
    }
    // 账本追加紧排在 tool-result 的 pushMessage 之前（session.ts），故 message 事件
    // 到达时新记录必已在账本里：按高水位把新增段立即广播，不等整轮收敛。
    const ledger = event.session.changeLedger ?? []
    for (; emittedLedgerCount < ledger.length; emittedLedgerCount += 1) {
      broadcastAgentEvent({
        type: 'file-changed',
        projectId: session.projectId,
        sessionId: session.sessionId,
        file: toFileChangeRecordView(ledger[emittedLedgerCount]),
      })
    }
    emitMessageEvent(event.message, event.session.sessionId, event.session.changeLedger)
  }
}

/**
 * driver 成功收敛的统一收尾（wake 生命周期与委派会话共用）：已删会话静默丢弃 →
 * 标题派生 → 落盘 → run-finish。file-changed 已在运行中按高水位实时广播过，
 * 收尾不补发；run-finish 的 session.changedFiles 仍是权威清单，前端收到后整体覆盖。
 */
async function finalizeSuccessfulRun(options: {
  project: ProjectSnapshot
  session: ChatSessionState
  ledgerBaseline: number
  titleContext?: DriverTitleContext
  /** 本次连续运行的标识（driver-start 时生成）：随 run-finish 广播，UI 据此识别过期收尾 */
  runId: string
}): Promise<void> {
  const { project, session, ledgerBaseline } = options

  // 会话已删（deleteSession 停止 driver 后的优雅收尾）：静默丢弃——
  // 此时 saveSession 会把刚删的会话文件复活，广播也会指向不存在的会话。
  if (deletedSessionIds.has(session.sessionId)) {
    rejectPendingSessionConfirmations(session.sessionId)
    cancelPendingSessionQuestions(session.sessionId)
    return
  }

  // 标题派生（首个含用户消息的 turn）
  const titleContext = options.titleContext
  if (titleContext?.hadNoUserMessage && titleContext.titleBeforeRun === DEFAULT_SESSION_TITLE) {
    session.title = deriveSessionTitle(titleContext.firstUserText)
  }
  cacheSession(session)
  await enqueueSessionSave({ project, session })

  const turnChanges = (session.changeLedger ?? []).slice(ledgerBaseline).map(toFileChangeRecordView)
  const result: RunAgentTurnResult = {
    projectId: project.id,
    sessionId: session.sessionId,
    targetPath: session.currentTarget?.primaryPath,
    turnChanges,
    sessionChangedFileCount: countSessionChangedFiles(session),
    session: toChatSessionView(session),
  }
  broadcastAgentEvent({ type: 'run-finish', runId: options.runId, sessionId: session.sessionId, result })
}

/** driver 出错的统一收尾：清理该会话未决确认与提问（避免注册表泄漏/UI 卡等待态）→ 落盘 → run-error。 */
async function handleFailedRun(options: {
  project: ProjectSnapshot
  session: ChatSessionState
  error: unknown
  /** 本次连续运行的标识（driver-start 时生成）：随 run-error 广播，UI 据此识别过期收尾 */
  runId: string
}): Promise<void> {
  const { project, session } = options
  rejectPendingSessionConfirmations(session.sessionId)
  cancelPendingSessionQuestions(session.sessionId)
  // 会话已删：静默丢弃（saveSession 会复活刚删的会话文件，广播也会指向不存在的会话）。
  if (deletedSessionIds.has(session.sessionId)) {
    return
  }
  await enqueueSessionSave({ project, session })
  broadcastAgentEvent({ type: 'run-error', runId: options.runId, sessionId: session.sessionId, error: toNovAiError(options.error) })
}

/**
 * 唤醒指定会话的 driver（组装本 wake 的 input 后交给 core 的 wakeChatDriver）。
 * 立即返回（fire-and-forget）；driver 生命周期事件经 onLifecycle 转成 run-start/run-finish/run-error 广播。
 */
async function wakeSessionDriver(options: {
  project: ProjectSnapshot
  session: ChatSessionState
  titleContext: DriverTitleContext
  webClientId?: string
}): Promise<void> {
  const { project, session, titleContext } = options

  // 账本基线：本次连续运行产生的记录 = 收尾时 slice(ledgerBaseline)（喂 turnChanges）
  const ledgerBaseline = session.changeLedger?.length ?? 0

  const turnInput = await buildSessionTurnInput({ project, session })

  // 本次连续运行的标识：driver-start 时生成一次，start/finish/error 三处广播同值——
  // UI 据此识别收尾事件是否属于当前运行（F8 运行身份），不受「停止后立即重发」的
  // 旧 driver 晚到收尾干扰
  let runId = createRunId()

  wakeChatDriver({
    session,
    input: {
      ...turnInput,
      // 匿名联网配额身份：沿 ChatTurnInput → ToolRuntime 链注入 WebSearch/WebFetch
      ...(options.webClientId ? { webClientId: options.webClientId } : {}),
      // 委派会话驱动器：主智能体的 DelegateToElementManager 靠它创建并驱动特化角色真会话
      runDelegationSession: delegationSessionRunner,
    },
    onEvent: createSessionEventForwarder(session, ledgerBaseline),
    onLifecycle(event) {
      if (event.type === 'driver-start') {
        // 会话已删（删除与在途唤醒并发）：不广播 run-start——UI 的运行标记不复活；
        // driver 会继续跑到收尾，finalize/handleFailed 的墓碑静默兜底
        if (deletedSessionIds.has(session.sessionId)) {
          return
        }
        runId = createRunId()
        broadcastAgentEvent({ type: 'run-start', runId, sessionId: session.sessionId })
        return
      }
      void (async () => {
        if (event.type === 'driver-error') {
          await handleFailedRun({ project, session, error: event.error, runId })
          return
        }
        await finalizeSuccessfulRun({ project, session, ledgerBaseline, titleContext, runId })
      })()
    },
  })
}

/**
 * 委派会话驱动器（service 层实现，注入主角色的 ChatTurnInput）：委派 = 创建并驱动一个
 * 要素管理员真会话。创建（落盘 + session-created 广播；不抢项目的激活会话位，用户仍停在
 * 主会话）→ 任务入队 → runChatDriver 直接驱动到收敛（await；错误走 handleFailedRun）→
 * finalizeSuccessfulRun 收尾 → 从会话消息里摘出汇报摘要返回给委派工具。
 * 主 Agent 只拿摘要（不污染主上下文），完整过程留在委派会话里。
 */
const delegationSessionRunner: DelegationSessionRunner = async (input) => {
  const { project, signal } = input
  const taskText = buildElementManagerTaskText(input.task, input.scope)

  // 创建并落盘委派会话：标题直接取任务首句（不等收尾派生），列表立即可读
  const session = createChatSession(project.id, { agent: 'element-manager' })
  session.title = deriveSessionTitle(input.task)
  cacheSession(session)
  await enqueueSessionSave({ project, session }) // 原地盖 updatedAt：内存与落盘同值
  broadcastAgentEvent({
    type: 'session-created',
    sessionId: session.sessionId,
    projectId: project.id,
    // 载荷自带列表摘要：前端 upsert 即刻入列，不依赖再遍历文件系统（写窗口内不可靠）
    summary: {
      sessionId: session.sessionId,
      projectId: project.id,
      agent: 'element-manager',
      status: session.status,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      messageCount: session.messages.length,
    },
  })

  // 任务入队（收件箱首批）→ 落盘 + 队列快照广播（用户此刻打开委派会话能看到排队中的任务）
  enqueueChatMessage(session, 'next-turn', { text: taskText })
  await enqueueSessionSave({ project, session })
  broadcastQueueUpdated(session)

  const ledgerBaseline = session.changeLedger?.length ?? 0
  const turnInput = await buildSessionTurnInput({ project, session, activeFilePath: null })
  // 运行身份（F8）：委派会话的 start/finish/error 同值 runId
  const runId = createRunId()
  broadcastAgentEvent({ type: 'run-start', runId, sessionId: session.sessionId })

  try {
    // 主 driver 的停止信号随 input 传入：用户停主会话时，委派会话一并优雅停止
    await runChatDriver({
      session,
      input: { ...turnInput, ...(signal ? { signal } : {}) },
      onEvent: createSessionEventForwarder(session, ledgerBaseline),
    })
  } catch (error) {
    await handleFailedRun({ project, session, error, runId })
    return toDelegationResult(session, true)
  }

  await finalizeSuccessfulRun({ project, session, ledgerBaseline, runId })
  return toDelegationResult(session)
}

/** 从委派会话消息摘出运行结果：汇报 = 最后一条非空 assistant 文本，停止以末个 change-summary 为准。 */
function toDelegationResult(session: ChatSessionState, failed = false): DelegationSessionResult {
  let report = ''
  let aborted = false
  for (let i = session.messages.length - 1; i >= 0; i -= 1) {
    const message = session.messages[i]
    if (!report && message.role === 'assistant' && message.kind === 'text' && message.text.trim()) {
      report = message.text
    }
    if (!aborted && message.kind === 'change-summary') {
      aborted = message.aborted === true
    }
    if (report && aborted) {
      break
    }
  }
  return {
    sessionId: session.sessionId,
    report: failed
      ? `⚠️ 要素管理任务执行失败（详见要素管理员会话）${report ? `\n\n${report}` : ''}`
      : report,
    aborted,
    toolCallCount: session.messages.filter((message) => message.kind === 'tool-call').length,
  }
}

/**
 * 取当前激活会话；没有激活则新建并落盘。enqueueMessage 在未显式传 sessionId 时走此路径。
 */
async function resolveActiveOrCreate(projectId: string): Promise<ChatSessionState> {
  const activeId = activeSessionByProject.get(projectId)
  if (activeId) {
    const cached = await resolveSession(projectId, activeId)
    if (cached) {
      return cached
    }
  }

  const project = requireRuntimeProject(projectId)
  const session = createChatSession(projectId)
  cacheSession(session)
  activeSessionByProject.set(projectId, session.sessionId)
  await enqueueSessionSave({ project, session })
  return session
}

/**
 * 构造一次写工具确认：广播 confirmation-required 事件，返回 Promise 等待 respondConfirmation。
 * Agent Loop 在 confirm 回调里 await 它，从而在用户决定前暂停。
 */
function requestConfirmation(
  sessionId: string,
  projectId: string,
  request: { call: { id: string; name: ToolNameView }; confirmation: WriteConfirmation; agentLabel?: string },
): Promise<{ accepted: boolean }> {
  const confirmationId = createRunId()
  const view: FileChangeConfirmationView = {
    id: confirmationId,
    toolName: request.call.name,
    title: buildConfirmationTitle(request.confirmation),
    summary: buildConfirmationSummary(request.confirmation),
    confirmation: toWriteConfirmationView(request.confirmation),
    ...(request.agentLabel ? { agentLabel: request.agentLabel } : {}),
  }

  // 先注册后广播：监听方可能在事件回调里立即 respondConfirmation（测试/UI 即时响应），
  // 注册必须先于 confirmation-required 广播可达。
  return new Promise<{ accepted: boolean }>((resolve) => {
    confirmationMap.set(confirmationId, { projectId, sessionId, view, resolve })
    broadcastAgentEvent({ type: 'confirmation-required', sessionId, request: view })
    // 待确认快照随注册广播：非激活会话（委派中的要素管理员会话）据此点亮列表徽标
    broadcastSessionConfirmations(sessionId)
  })
}

/**
 * UI 调用：响应对某次写工具确认的接受/拒绝，唤醒等待中的 Agent Loop。
 * expectedSessionId 供调用方自证会话归属（§8 按会话路由不串答）：携带且与注册时不符
 * 视为误触，不 resolve 不广播。
 */
export function respondConfirmation(confirmationId: string, accepted: boolean, expectedSessionId?: string) {
  const pending = confirmationMap.get(confirmationId)
  if (!pending) {
    return
  }
  if (expectedSessionId !== undefined && pending.sessionId !== expectedSessionId) {
    return
  }
  confirmationMap.delete(confirmationId)
  pending.resolve({ accepted })
  broadcastSessionConfirmations(pending.sessionId)
}

/** 清理某会话的全部未决确认，按拒绝 resolve（该会话 driver 出错/被删/收敛异常时调用）。 */
function rejectPendingSessionConfirmations(sessionId: string) {
  for (const [id, pending] of confirmationMap) {
    if (pending.sessionId === sessionId) {
      confirmationMap.delete(id)
      pending.resolve({ accepted: false })
    }
  }
  broadcastSessionConfirmations(sessionId)
}

/**
 * 构造一次主动提问（仿确认链）：注册挂起 Promise → 广播 question-required →
 * Agent Loop 在 askUser 回调里 await 它，直到 UI 调 respondQuestion/skipQuestion。
 * questionId 由调用方（AskUserQuestion 工具 run）生成并透传，与工具调用 id 同值——
 * 提问卡消息据此关联。
 */
function requestQuestion(
  sessionId: string,
  projectId: string,
  input: { question: AskUserQuestionInput; toolCallId: string },
): Promise<AskUserQuestionOutput> {
  const questionId = input.toolCallId || createRunId()
  const view: AskUserQuestionRequestView = {
    questionId,
    question: input.question.question,
    ...(input.question.header ? { header: input.question.header } : {}),
    ...(input.question.options ? { options: input.question.options.map((option) => ({ ...option })) } : {}),
    ...(input.question.multiSelect ? { multiSelect: true } : {}),
    createdAt: new Date().toISOString(),
  }

  // 先注册后广播：监听方可能在事件回调里立即 respondQuestion（测试/UI 即时响应），
  // 注册必须先于 question-required 广播可达（与确认链同款次序约定）。
  return new Promise<AskUserQuestionOutput>((resolve) => {
    questionMap.set(questionId, { questionId, projectId, sessionId, view, resolve })

    // 提问卡消息：在校验已过、挂起已注册的点成卡（session 层只留普通工具行）。
    // 位置在提问工具行之后（工具行由 session.ts 先推）、工具结果之前——卡片即
    // 用户交互主体，答案由 finalizeQuestion 据 questionId 原位补全。
    // 会话被 LRU 淘汰时不推卡（罕见；question-required 事件本身带全部渲染数据）。
    const session = sessionMap.get(sessionId)
    if (session) {
      const card: ChatMessage = {
        id: createMessageId(),
        role: 'system',
        kind: 'ask-user-question',
        questionId,
        question: view.question,
        ...(view.header ? { header: view.header } : {}),
        ...(view.options ? { options: view.options.map((option) => ({ ...option })) } : {}),
        ...(view.multiSelect ? { multiSelect: true } : {}),
        createdAt: view.createdAt,
      }
      session.messages = [...session.messages, card]
      session.updatedAt = new Date().toISOString()
      broadcastAgentEvent({
        type: 'message',
        sessionId,
        message: toChatMessageView(card, session.changeLedger),
      })
      // 问题提出即落盘（不等回答/收尾）：等待期间刷新页面后，历史中的问题保持可见
      // （计划「停止、异常与刷新」——未回答卡片标记等待已中断，靠的就是这份持久化）。
      // fire-and-forget 走串行队列 + background 标签：失败广播可观测事件，不静默吞掉。
      const project = getRuntimeProject(projectId)
      if (project) {
        void enqueueSessionSave({ project, session, background: '提问卡落盘' })
      }
    }

    broadcastAgentEvent({ type: 'question-required', sessionId, request: view })
    // 待回答快照随注册广播：非激活会话据此点亮列表徽标（与 confirmations-updated 同构）
    broadcastSessionQuestions(sessionId)
  })
}

/**
 * UI 调用：提交对某次提问的回答（所选标签 + 自由文本）。校验规则（计划「输入校验」）：
 * 至少一个所选标签或非空文本；标签必须在原问题的候选项内；多选完整保留。
 * 回答先原位补全提问卡消息（卡片只读化 + 广播），再 resolve 唤醒等待中的 Agent Loop。
 */
export function respondQuestion(input: {
  questionId: string
  selectedLabels: string[]
  text: string
}): void {
  const pending = questionMap.get(input.questionId)
  if (!pending) {
    return
  }

  const selected = input.selectedLabels.map((label) => label.trim()).filter(Boolean)
  const unknown = selected.filter(
    (label) => !(pending.view.options ?? []).some((option) => option.label === label),
  )
  if (unknown.length > 0) {
    throw new Error(`回答包含问题候选项之外的标签：${unknown.join('、')}`)
  }
  const text = input.text.trim()
  if (selected.length === 0 && !text) {
    throw new Error('回答不能为空：请至少选择一个候选项或填写补充说明')
  }

  finalizeQuestion(pending, {
    selectedLabels: selected,
    text,
    outcome: 'answered',
  })
}

/** UI 调用：跳过某次提问。返回明确取消结局，Agent 在不获得答案的情况下自行调整。 */
export function skipQuestion(questionId: string): void {
  const pending = questionMap.get(questionId)
  if (!pending) {
    return
  }
  finalizeQuestion(pending, { selectedLabels: [], text: '', outcome: 'cancelled' })
}

/**
 * 回答收尾：出注册表 → 原位补全提问卡消息的 answer 字段（历史可见；卡片只读化）
 * → 广播更新后的消息与徽标 → resolve 唤醒 Agent Loop。
 * 会话可能已被 LRU 淘汰出缓存（读不到对象时跳过补全，只 resolve——工具结果仍正确回灌）。
 */
function finalizeQuestion(
  pending: PendingQuestion,
  answer: { selectedLabels: string[]; text: string; outcome: 'answered' | 'cancelled' },
): void {
  questionMap.delete(pending.questionId)

  const session = sessionMap.get(pending.sessionId)
  if (session) {
    const card = session.messages.find(
      (message) => message.kind === 'ask-user-question' && message.questionId === pending.questionId,
    )
    if (card && card.kind === 'ask-user-question') {
      const answerView: AskUserQuestionAnswerView = {
        selectedLabels: answer.selectedLabels,
        text: answer.text,
        outcome: answer.outcome,
        answeredAt: new Date().toISOString(),
      }
      session.messages = session.messages.map((message) =>
        message === card
          ? { ...message, answer: answerView }
          : message,
      )
      // 补全后的卡片消息即时广播（在位卡片翻只读态），再随收尾落盘
      broadcastAgentEvent({
        type: 'message',
        sessionId: pending.sessionId,
        message: toChatMessageView(
          session.messages.find(
            (m) => m.kind === 'ask-user-question' && m.questionId === pending.questionId,
          )!,
          session.changeLedger,
        ),
      })
    }
    // 回答落盘（不等 driver 收尾：停止/异常路径下答案也已在卡上）。
    // fire-and-forget 走串行队列 + background 标签：失败广播可观测事件，不静默吞掉。
    const project = getRuntimeProject(pending.projectId)
    if (project) {
      void enqueueSessionSave({ project, session, background: '回答落盘' })
    }
  }

  pending.resolve({
    selectedLabels: answer.selectedLabels,
    text: answer.text,
    outcome: answer.outcome,
  })
  broadcastSessionQuestions(pending.sessionId)
}

/**
 * 清理某会话的全部未决提问，按取消 resolve（停止/删除/出错时调用）。
 * 卡片消息保持无 answer 状态——旧等待请求不能再提交；刷新/重开后 UI 把无 answer
 * 且不在待回答快照里的卡片标记为「等待已中断」（计划「停止、异常与刷新」）。
 */
function cancelPendingSessionQuestions(sessionId: string) {
  for (const [id, pending] of questionMap) {
    if (pending.sessionId === sessionId) {
      questionMap.delete(id)
      pending.resolve({ selectedLabels: [], text: '', outcome: 'cancelled' })
    }
  }
  broadcastSessionQuestions(sessionId)
}

function toWriteConfirmationView(confirmation: WriteConfirmation): WriteConfirmationView {
  switch (confirmation.kind) {
    case 'create':
      return { kind: 'create', path: confirmation.path, content: confirmation.content }
    case 'edit':
      return {
        kind: 'edit',
        path: confirmation.path,
        oldText: confirmation.oldText,
        newText: confirmation.newText,
        ...(confirmation.replaceAll === true ? { replaceAll: true } : {}),
      }
    case 'rename':
      return { kind: 'rename', fromPath: confirmation.fromPath, toPath: confirmation.toPath }
    case 'delete':
      return { kind: 'delete', path: confirmation.path }
  }
}

function buildConfirmationTitle(confirmation: WriteConfirmation): string {
  switch (confirmation.kind) {
    case 'create':
      return `新建文件：${confirmation.path}`
    case 'edit':
      return `修改文件：${confirmation.path}`
    case 'rename':
      return `重命名：${confirmation.fromPath} → ${confirmation.toPath}`
    case 'delete':
      if (confirmation.path.startsWith(RELATION_LEDGER_PATH)) {
        return `删除关系：${confirmation.path}`
      }
      return confirmation.path.startsWith(TIMELINE_LEDGER_PATH)
        ? `删除事件：${confirmation.path}`
        : `删除文件：${confirmation.path}`
  }
}

function buildConfirmationSummary(confirmation: WriteConfirmation): string {
  switch (confirmation.kind) {
    case 'create':
      return `将新建 ${confirmation.path}（${confirmation.content.length} 字符）`
    case 'edit':
      return `将修改 ${confirmation.path}（替换 ${confirmation.oldText.length} 字符）`
    case 'rename':
      return `将 ${confirmation.fromPath} 重命名为 ${confirmation.toPath}`
    case 'delete':
      // 账本条目删除只移除账本里的一条，账本文件不进回收站
      if (confirmation.path.startsWith(RELATION_LEDGER_PATH)) {
        return '将从关系账本删除这一条关系（账本文件保留，不进回收站）'
      }
      return confirmation.path.startsWith(TIMELINE_LEDGER_PATH)
        ? '将从时间线账本删除这一个事件（区间事件两端同删，账本文件保留，不进回收站）'
        : `将删除 ${confirmation.path}（移入回收站）`
  }
}

function emitMessageEvent(
  message: ChatMessage,
  sessionId: string,
  ledger?: FileChangeRecord[],
) {
  const view = toChatMessageView(message, ledger)
  broadcastAgentEvent({ type: 'message', sessionId, message: view })

  if (message.kind === 'tool-call') {
    broadcastAgentEvent({
      type: 'tool-call',
      sessionId,
      toolCall: {
        id: message.id,
        name: message.toolName,
        inputSummary: message.inputSummary,
        createdAt: message.createdAt,
      },
    })
  }

  if (message.kind === 'tool-result') {
    broadcastAgentEvent({
      type: 'tool-result',
      sessionId,
      toolResult: {
        callId: message.id,
        name: message.toolName,
        ok: message.ok,
        resultSummary: message.resultSummary,
        error: message.ok ? undefined : {
          code: 'TOOL_EXECUTION_FAILED',
          message: message.resultSummary,
          recoverable: true,
        },
        createdAt: message.createdAt,
      },
    })
  }
}

function toChatSessionView(session: ChatSessionState, options?: { tailMessages?: number }): ChatSessionView {
  // 窗口切片：tailMessages 只影响 messages 视图；账本/清单/队列始终全量派生，
  // 窗口内 change-summary 的 changes 也照常从完整账本解析（map 时按 runId 匹配）。
  const start = options?.tailMessages === undefined
    ? 0
    : Math.max(0, session.messages.length - Math.max(0, options.tailMessages))
  return {
    sessionId: session.sessionId,
    projectId: session.projectId,
    ...(session.agent ? { agent: session.agent } : {}),
    status: session.status,
    messages: session.messages.slice(start).map((message) => toChatMessageView(message, session.changeLedger)),
    ...(start > 0 ? { historyStart: start } : {}),
    currentTargetPath: session.currentTarget?.primaryPath,
    changedFiles: collectSessionChangedFiles(session),
    changedFileCount: countSessionChangedFiles(session),
    queuedMessages: toQueueView(session),
    // 最近一次模型调用用量快照（§5.4）：输入框用量环在会话切换/重载时恢复显示
    ...(session.contextUsage ? { contextUsage: { ...session.contextUsage } } : {}),
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  }
}

/** 会话级改动清单：按目标路径去重（renamed 取 toPath），同路径保留最后一次变更类型。 */
function collectSessionChangedFiles(session: ChatSessionState): ChangedFileView[] {
  const byPath = new Map<string, ChangedFileView>()
  for (const record of session.changeLedger ?? []) {
    const view = toChangedFileView(record.change)
    const key = view.type === 'renamed' ? view.toPath : view.path
    byPath.set(key, view)
  }
  return [...byPath.values()]
}

/** 会话级改动文件总数：按目标路径去重（renamed 取 toPath），从改动账本派生——免疫压缩，重载不丢。 */
function countSessionChangedFiles(session: ChatSessionState): number {
  const paths = new Set<string>()
  for (const record of session.changeLedger ?? []) {
    paths.add(record.change.type === 'renamed' ? record.change.toPath : record.change.path)
  }
  return paths.size
}

/**
 * 本轮改动按文件聚合（写回面板数据）：一轮内同一文件的多次操作折叠为一个文件行。
 * 账本顺序扫描；renamed 把已有组迁到 toPath（改名前后的内容修改归同一文件）。
 * 净状态按首/末次内容操作判定：末次为 deleted → deleted（新建后又删除也归此列——
 * 丢弃整组会让面板降级成「改动记录缺失」，误导为数据异常；保留为删除行、
 * 新建记录留在 records 里，点开可见完整经过）；删除后又重建 → updated（文件本轮前已存在）。
 */
function collectTurnFileChanges(records: FileChangeRecord[]): TurnFileChangeView[] {
  type Group = {
    path: string
    fromPath?: string
    renamed: boolean
    /** 首/末次内容操作类型（renamed 不参与净状态判定） */
    firstContentType?: 'created' | 'updated' | 'deleted'
    lastContentType?: 'created' | 'updated' | 'deleted'
    records: FileChangeRecord[]
  }
  const groups = new Map<string, Group>()

  for (const record of records) {
    const change = record.change
    if (change.type === 'renamed') {
      const existing = groups.get(change.fromPath)
      if (existing) {
        groups.delete(change.fromPath)
        existing.path = change.toPath
        existing.fromPath = existing.fromPath ?? change.fromPath
        existing.renamed = true
        existing.records.push(record)
        groups.set(change.toPath, existing)
      } else {
        groups.set(change.toPath, {
          path: change.toPath,
          fromPath: change.fromPath,
          renamed: true,
          records: [record],
        })
      }
      continue
    }

    const group = groups.get(change.path) ?? { path: change.path, renamed: false, records: [] }
    group.firstContentType = group.firstContentType ?? change.type
    group.lastContentType = change.type
    group.records.push(record)
    groups.set(change.path, group)
  }

  const files: TurnFileChangeView[] = []
  for (const group of groups.values()) {
    const status = group.lastContentType === 'deleted'
      ? 'deleted'
      : group.firstContentType === 'created'
        ? 'created'
        : group.renamed
          ? 'renamed'
          : 'updated'
    const views = group.records.map(toFileChangeRecordView)
    // 行数不按记录里存的值求和，而对 oldText/newText 实时重算：
    // 与展开的 DiffLines 渲染同源必然一致，且历史账本里旧净差口径的数字随之自愈
    let linesAdded = 0
    let linesRemoved = 0
    for (const record of views) {
      // 删除记录无片段 diff，行数取删除时落账的 linesRemoved（旧账本无此字段，贡献 0）
      if (record.change.type === 'deleted') {
        linesRemoved += record.change.linesRemoved ?? 0
        continue
      }
      if (!record.diff) {
        continue
      }
      const stats = countDiffLines(record.diff.oldText, record.diff.newText)
      linesAdded += stats.linesAdded
      linesRemoved += stats.linesRemoved
    }
    files.push({
      path: group.path,
      ...(group.fromPath ? { fromPath: group.fromPath } : {}),
      status,
      linesAdded,
      linesRemoved,
      records: views,
    })
  }
  return files
}

function toChatMessageView(message: ChatMessage, ledger?: FileChangeRecord[]): ChatMessageView {
  if (message.kind === 'text') {
    return {
      id: message.id,
      role: message.role,
      kind: 'text',
      text: message.text,
      // 显示/指令分离：user text 消息的气泡显示文本（斜杠命令原草稿）；assistant 无此字段
      ...('displayLabel' in message && message.displayLabel !== undefined ? { displayLabel: message.displayLabel } : {}),
      // 仅 user text 消息有 quote/steered；assistant text 无此字段，undefined 自动忽略
      quote: 'quote' in message ? message.quote : undefined,
      steered: 'steered' in message ? message.steered : undefined,
      // 仅 user text 消息有附件引用（《图片与文件上传施工计划》D2）；旧消息无此字段
      ...('attachments' in message && message.attachments ? { attachments: message.attachments } : {}),
      // 思考流仅 assistant text 消息携带（随会话落盘展示，并按协议要求随历史回传）
      ...('reasoning' in message && message.reasoning ? { reasoning: message.reasoning } : {}),
      ...('thinkingSignature' in message && message.thinkingSignature
        ? { thinkingSignature: message.thinkingSignature }
        : {}),
      createdAt: message.createdAt,
    }
  }

  if (message.kind === 'action-summary') {
    return {
      id: message.id,
      role: 'assistant',
      kind: 'action-summary',
      text: message.summary,
      targetPath: message.targetPath,
      relatedPaths: message.relatedPaths,
      createdAt: message.createdAt,
    }
  }

  if (message.kind === 'local-command') {
    return {
      id: message.id,
      role: 'system',
      kind: 'local-command',
      command: message.command,
      outcome: message.outcome,
      text: message.summary,
      ...(message.detail ? { detail: message.detail } : {}),
      createdAt: message.createdAt,
    }
  }

  if (message.kind === 'ask-user-question') {
    return {
      id: message.id,
      role: 'system',
      kind: 'ask-user-question',
      questionId: message.questionId,
      question: message.question,
      ...(message.header ? { header: message.header } : {}),
      ...(message.options ? { options: message.options.map((option) => ({ ...option })) } : {}),
      ...(message.multiSelect ? { multiSelect: true } : {}),
      ...(message.answer ? { answer: { ...message.answer } } : {}),
      createdAt: message.createdAt,
    }
  }

  if (message.kind === 'tool-call') {
    return {
      id: message.id,
      role: 'system',
      kind: 'tool-call',
      text: message.inputSummary,
      toolName: message.toolName,
      ...(message.toolCallId ? { toolCallId: message.toolCallId } : {}),
      ...(message.agent ? { agent: message.agent } : {}),
      createdAt: message.createdAt,
    }
  }

  if (message.kind === 'tool-result') {
    return {
      id: message.id,
      role: 'system',
      kind: 'tool-result',
      text: message.resultSummary,
      ok: message.ok,
      toolName: message.toolName,
      ...(message.toolCallId ? { toolCallId: message.toolCallId } : {}),
      ...(message.agent ? { agent: message.agent } : {}),
      createdAt: message.createdAt,
    }
  }

  if (message.kind === 'context-summary') {
    return {
      id: message.id,
      role: 'system',
      kind: 'context-summary',
      text: message.summary,
      createdAt: message.createdAt,
    }
  }

  if (message.kind === 'turn-limit') {
    return {
      id: message.id,
      role: 'system',
      kind: 'turn-limit',
      text: message.summary,
      createdAt: message.createdAt,
    }
  }

  if (message.kind === 'change-summary') {
    // 面板数据按 runId 从账本解析并按文件聚合（消息本体只存 runId，不重复存 diff）；
    // 账本缺该 runId（异常旧数据）时 files 为空数组，UI 降级为一行文本。
    const files = collectTurnFileChanges(
      (ledger ?? []).filter((record) => record.runId === message.runId),
    )
    return {
      id: message.id,
      role: 'system',
      kind: 'change-summary',
      runId: message.runId,
      aborted: message.aborted,
      files,
      createdAt: message.createdAt,
    }
  }

  return {
    id: message.id,
    role: 'system',
    kind: 'error',
    text: message.message,
    createdAt: message.createdAt,
  }
}

function toFileChangeRecordView(record: FileChangeRecord): FileChangeRecordView {
  return {
    id: record.id,
    runId: record.runId,
    at: record.at,
    change: toChangedFileView(record.change),
    ...(record.diff ? { diff: { ...record.diff } } : {}),
    ...(record.coords ? { coords: record.coords } : {}),
    ...(record.agent ? { agent: record.agent } : {}),
  }
}

function toChangedFileView(change: FileChange): ChangedFileView {
  // core 的 FileChange 与 service 的 ChangedFileView 形状一致；
  // 显式映射而非直接透传，避免 service 层依赖 core 工具内部类型的结构。
  if (change.type === 'renamed') {
    return { type: 'renamed', fromPath: change.fromPath, toPath: change.toPath }
  }

  if (change.type === 'deleted') {
    return { type: 'deleted', path: change.path, trashPath: change.trashPath, ...(change.linesRemoved !== undefined ? { linesRemoved: change.linesRemoved } : {}) }
  }

  return { type: change.type, path: change.path }
}

function toNovAiError(error: unknown): NovAiError {
  return {
    code: 'UNKNOWN_ERROR',
    message: error instanceof Error ? error.message : 'Agent 执行失败',
    recoverable: true,
    detail: error,
  }
}

function createRunId() {
  return `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

/** 提问卡消息 id（与 core 的 createId('message') 同款形态，service 层独立生成）。 */
function createMessageId() {
  return `message-${Math.random().toString(36).slice(2, 10)}`
}

function toChatTargetView(target: ChatTargetContext | null): ChatTargetView | null {
  if (!target) {
    return null
  }

  return {
    type: target.type,
    primaryPath: target.primaryPath,
    groupName: target.groupName,
    displayName: target.displayName,
    derivedFrom: target.derivedFrom === 'explicit-user-intent'
      ? 'instruction'
      : target.derivedFrom,
  }
}
