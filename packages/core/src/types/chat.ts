import type { ProjectConfig, ProjectSnapshot } from './project'
import type { RetrievalResult } from './rag'
import type { ModelView } from '../core/agent/model-view'
import type { AgentRoleId } from '../core/agent/roles'
import type { DelegationSessionRunner } from '../core/agent/element-manager'
import type { ConfirmHandler } from '../core/agent/tool-execution'
import type { AskUserQuestionHandler } from '../core/agent/ask-user-question'
import type { ChangeDiff, FileChange } from '../core/tools/types'

export type ChatToolName =
  | 'ReadFile'
  | 'EditFile'
  | 'CreateFile'
  | 'RenameFile'
  | 'DeleteFile'
  | 'ListDirectory'
  | 'FindFiles'
  | 'SearchFiles'
  | 'RagSearch'
  | 'LoadElements'
  | 'LoadSkill'
  | 'ListPlans'
  | 'ReadPlan'
  | 'CreatePlan'
  | 'UpdatePlan'
  | 'DeletePlan'
  | 'ListForeshadowing'
  | 'ReadForeshadowing'
  | 'ReadForeshadowingForPlanning'
  | 'CreateForeshadowing'
  | 'UpdateForeshadowing'
  | 'DeleteForeshadowing'
  | 'ForeshadowingCheck'
  | 'ForeshadowingSync'
  | 'RhythmList'
  | 'RhythmRead'
  | 'RhythmCreate'
  | 'RhythmUpdate'
  | 'RhythmDelete'
  | 'RhythmCheck'
  | 'RhythmSync'
  | 'RhythmCurve'
  | 'RelationList'
  | 'RelationRead'
  | 'RelationCreate'
  | 'RelationUpdate'
  | 'RelationDelete'
  | 'RelationQuery'
  | 'RelationCheck'
  | 'TimelineList'
  | 'TimelineRead'
  | 'TimelineCreatePoint'
  | 'TimelineCreateSpan'
  | 'TimelineUpdate'
  | 'TimelineDelete'
  | 'GetFileChangeHistory'
  | 'WebSearch'
  | 'WebFetch'
  | 'KnowledgeLookup'
  | 'DelegateToElementManager'
  | 'AskUserQuestion'

/**
 * 图片附件引用（《图片与文件上传施工计划》D1/D2）：随消息落盘的只有路径引用与一张
 * 96px 缩略图的数据链接，图片本体在项目内部目录 `.novel/attachments/<会话 id>/`，
 * 每轮请求前才读成 base64。旧会话无附件字段，按可选字段处理。
 */
export type ImageAttachmentRef = {
  type: 'image'
  /** 项目内相对路径（`.novel/attachments/<sessionId>/<文件名>`） */
  path: string
  /** 图片类型（`image/webp` 或 `image/png`，D6 重编码后的两种输出） */
  mediaType: string
  fileName: string
  width: number
  height: number
  /** 96 像素缩略图的数据链接，历史消息直接显示 */
  thumbnail: string
}

/** 文件附件引用：参考文件存进项目 `references/` 目录（D9），消息里只存路径、文件名与大小。 */
export type FileAttachmentRef = {
  type: 'file'
  /** 项目内相对路径（`references/<文件名>`） */
  path: string
  fileName: string
  /** 文件大小（字节） */
  size: number
}

export type AttachmentRef = ImageAttachmentRef | FileAttachmentRef

/**
 * 发送入口的附件内容（界面 → 服务层，只在这次调用里存在）：图片是浏览器里重编码后的字节（D6），
 * 参考文件是原始字节。引擎校验并落盘之后，界面和会话里只剩上面的引用（AttachmentRef）。
 */
export type ImageAttachmentInput = {
  type: 'image'
  fileName: string
  /** 重编码后的图片类型：`image/png` 或 `image/webp`（D6 的两种输出） */
  mediaType: string
  /** 重编码后的图片字节 */
  data: Uint8Array
  width: number
  height: number
  /** 96 像素缩略图的数据链接（随引用落盘，历史消息直接显示） */
  thumbnail: string
}

export type FileAttachmentInput = {
  type: 'file'
  fileName: string
  /** 文件原始字节；引擎校验扩展名、大小、UTF-8 与零字节后解码落盘 */
  data: Uint8Array
}

export type AttachmentInput = ImageAttachmentInput | FileAttachmentInput

export type UserTextMessage = {
  id: string
  role: 'user'
  kind: 'text'
  text: string
  /**
   * 气泡显示文本（交互优化计划 §3.2 显示/指令分离）：斜杠命令发送时存用户原草稿
   * （如「/管理要素 整理人物」），text 则是展开后的驱动 prompt（内部指令，不得
   * 出现在气泡、队列或自动标题里）。可选字段：普通消息/旧会话无此字段，渲染 text。
   */
  displayLabel?: string
  /** 用户在内容面板选中的引用内容，作为独立引用块展示在用户气泡内 */
  quote?: string
  /** 插话（steer）标记：渲染与普通用户气泡零视觉区别，仅供任务组分组规则判定（不是组边界）。 */
  steered?: boolean
  /** 随消息发送的附件引用（图片 + 参考文件）；无附件的消息与旧会话无此字段。 */
  attachments?: AttachmentRef[]
  createdAt: string
}

export type AssistantTextMessage = {
  id: string
  role: 'assistant'
  kind: 'text'
  text: string
  /**
   * 思考流文本（reasoning 模型的思考过程）：随会话落盘供 UI 展示，
   * 并按协议要求随历史回传（DeepSeek 工具轮硬要求 reasoning_content、anthropic 回传
   * thinking block）。思考后直接调工具的轮次 text 为空、仅带 reasoning。
   */
  reasoning?: string
  /**
   * anthropic 思考块签名：随会话落盘，回传 thinking block 时携带
   * （真 Anthropic 思考模式验签；DeepSeek anthropic 端点不校验但回传安全）。
   */
  thinkingSignature?: string
  createdAt: string
}

export type AssistantActionSummaryMessage = {
  id: string
  role: 'assistant'
  kind: 'action-summary'
  summary: string
  targetPath?: string
  relatedPaths?: string[]
  createdAt: string
}

export type ToolCallMessage = {
  id: string
  role: 'system'
  kind: 'tool-call'
  toolName: ChatToolName
  inputSummary: string
  /** 与 tool-result 配对的调用 id（event.call.id）；旧会话消息无此字段，UI 各自独立成行 */
  toolCallId?: string
  /** 事件归属：要素管理员子代理的工具行带 elementManager，渲染层据此折叠为嵌套要素管理员任务组 */
  agent?: 'element-manager'
  createdAt: string
}

export type ToolResultMessage = {
  id: string
  role: 'system'
  kind: 'tool-result'
  toolName: ChatToolName
  ok: boolean
  resultSummary: string
  /** 与 tool-call 配对的调用 id（event.call.id）；旧会话消息无此字段，UI 各自独立成行 */
  toolCallId?: string
  /** 事件归属：要素管理员子代理的工具行带 elementManager，渲染层据此折叠为嵌套要素管理员任务组 */
  agent?: 'element-manager'
  createdAt: string
}

export type ErrorMessage = {
  id: string
  role: 'system'
  kind: 'error'
  message: string
  recoverable: boolean
  createdAt: string
}

export type ContextSummaryMessage = {
  id: string
  role: 'system'
  kind: 'context-summary'
  summary: string
  createdAt: string
}

/**
 * 轮次安全阀提示（agentMaxTurns 达到上限）：永不折叠进任务组——
 * 它是「本轮为什么停在这」的用户可见结论，不是过程消息。
 * 历史会话里同文案的旧消息 kind 为 context-summary，仍按过程折叠，不迁移。
 */
export type TurnLimitMessage = {
  id: string
  role: 'system'
  kind: 'turn-limit'
  summary: string
  createdAt: string
}

/**
 * 本地命令状态行（交互优化计划 §3.2）：/压缩上下文 等客户端命令执行后在消息流里
 * 的紧凑反馈位（图标 + 命令名 + 状态），随会话落盘持久保留。
 * 只落终态（completed 已完成 / noop 未执行：没有可处理内容未做修改 / failed 失败）；
 * 排队中/执行中是过程态，由状态栏与输入区就地反馈，不落消息。
 */
export type LocalCommandMessage = {
  id: string
  role: 'system'
  kind: 'local-command'
  /** 命令名（显示用，如「/压缩上下文」） */
  command: string
  outcome: 'completed' | 'noop' | 'failed'
  /** 一行结果说明（状态行副文案） */
  summary: string
  /** 失败详情（展开区展示、可复制；不存异常堆栈） */
  detail?: string
  createdAt: string
}

/**
 * 改动汇总消息（取代 action-summary 生态位；任务完成 diff 面板在消息流里的占位）。
 * 只存 runId：面板数据渲染时从会话 changeLedger 按 runId 解析，不重复存 diff。
 * 随消息持久化，重载后每一轮的面板都在原位。
 */
export type ChangeSummaryMessage = {
  id: string
  role: 'system'
  kind: 'change-summary'
  runId: string
  /** 被停止的轮次：有改动渲染为面板并带「已停止」标记，无改动渲染为一行「本轮已被用户停止」 */
  aborted?: boolean
  createdAt: string
}

/**
 * 主动提问卡（《Agent 主动提问工具计划》）：AskUserQuestion 工具调用在消息流里的
 * 独立卡片位。问题提出时 push（answer 缺省 = 待回答），用户作答/跳过后原位补全
 * answer 字段（历史重读仍可见问题、答案与结局）。卡片不折叠进普通工具过程组
 * ——它是用户可见的交互主体，不是过程噪音。旧会话无此消息类型，按普通历史读取。
 */
export type AskUserQuestionMessage = {
  id: string
  role: 'system'
  kind: 'ask-user-question'
  /** 提问请求 id（questionMap 的键；与 tool-call 消息的 toolCallId 同值） */
  questionId: string
  question: string
  header?: string
  options?: Array<{ label: string; description?: string }>
  multiSelect?: boolean
  /** 用户回答（补全后卡片只读）：所选候选项标签（多选完整保留）+ 自由文本 + 结局 */
  answer?: {
    selectedLabels: string[]
    text: string
    outcome: 'answered' | 'cancelled'
    /** ISO 时间 */
    answeredAt: string
  }
  createdAt: string
}

export type ChatMessage =
  | UserTextMessage
  | AssistantTextMessage
  | AssistantActionSummaryMessage
  | ToolCallMessage
  | ToolResultMessage
  | ErrorMessage
  | ContextSummaryMessage
  | TurnLimitMessage
  | LocalCommandMessage
  | ChangeSummaryMessage
  | AskUserQuestionMessage

export type ChatTargetContext = {
  type: 'chapter' | 'prompt-system' | 'prompt-outline' | 'element' | 'project'
  primaryPath?: string
  groupName?: string
  displayName: string
  derivedFrom: 'preview' | 'selection' | 'explicit-user-intent'
}

export type ChatSessionStatus = 'idle' | 'running' | 'waiting-user' | 'awaiting-confirmation' | 'error'

/** 收件箱里的一条排队消息（followup 或 steer）。 */
export type QueuedMessage = {
  id: string
  text: string
  /**
   * 气泡显示文本（显示/指令分离）：斜杠命令排队时存用户原草稿，text 是展开后的
   * 驱动 prompt。可选字段：旧队列消息无此字段，渲染 text。
   */
  displayLabel?: string
  /** 排队时快照的引用内容 */
  quote?: string
  /**
   * 入队时打开的文件路径快照：每条消息执行时用它解析「当前文件」，
   * 而不是用执行那一刻（或最后一次入队时）的文件——排队多条时各用各的。
   * 可选字段：旧会话队列无此字段，执行时回退到唤醒 driver 时的快照。
   */
  activeFilePath?: string | null
  /**
   * 入队时随消息的附件引用（图片已落盘到本会话目录、参考文件已写进 references/）；
   * 排队消息的附件只随消息走，不支持行内编辑（明确不做清单）。
   */
  attachments?: AttachmentRef[]
  /** 入队时间（ISO） */
  at: string
}

/**
 * 双队列收件箱（照抄 dsh 语义）：
 * - nextTurn：followup 排队消息，每条独占一个未来 turn；
 * - nextStep：steer 插话，下一个 step 边界整批生效。
 * 随会话 JSON 落盘（普通字段，不引入事件溯源）；刷新/重开后保留但不自动消费。
 */
export type InboxState = {
  nextTurn: QueuedMessage[]
  nextStep: QueuedMessage[]
}

/**
 * 改动定位的版本标识（交互优化计划 §7「前后内容版本」）：FNV-1a 内容哈希 +
 * 写盘时刻 mtime。界面据此校验「记录坐标描述的版本 == 面板当前版本」，失配降级。
 */
export type FileChangeVersion = {
  contentHash: string
  updatedAt: string
}

/**
 * 一处替换的行范围（1-based 闭区间，统一源码行口径）；空范围 end = start - 1
 * （空文件填充 oldEnd=0；替换为空 newEnd = newStart - 1）。
 */
export type FileChangeRange = {
  oldStart: number
  oldEnd: number
  newStart: number
  newEnd: number
}

/** 一次写盘的定位信息：逐处范围 + 前后版本（created 无 beforeVersion） */
export type FileChangeCoords = {
  ranges: FileChangeRange[]
  beforeVersion?: FileChangeVersion
  afterVersion?: FileChangeVersion
}

/**
 * 改动账本的一条记录（append-only，与 modelView 彻底无关 → 天然免疫压缩）。
 * diff 仅 created/updated 有；renamed/deleted 无（删除原文去回收站 trashPath 看）。
 */
export type FileChangeRecord = {
  id: string
  /** 哪一轮任务产生（driver 每 turn 一个 runId） */
  runId: string
  /** ISO 时间 */
  at: string
  change: FileChange
  diff?: ChangeDiff
  /**
   * 定位坐标与前后版本（§7，可选）：EditFile/CreateFile 写盘时由工具层产出；
   * 旧记录/删除改名无此字段——界面降级为片段差异，不伪造高亮。
   */
  coords?: FileChangeCoords
  /** 改动归属：要素管理员子代理的写入带 elementManager（轮次归属标记，写回面板展示用）；主 Agent 记录无此字段 */
  agent?: 'element-manager'
}

export type ChatSessionState = {
  sessionId: string
  projectId: string
  /** 会话角色（roles.ts 注册表的键）：驱动该会话的智能体声明；缺省即主角色。 */
  agent?: AgentRoleId
  messages: ChatMessage[]
  /**
   * 双队列收件箱。可选字段：旧会话 JSON 无此字段，视为空队列，无需迁移。
   */
  inbox?: InboxState
  /**
   * 改动账本：append-only，随会话 JSON 落盘。可选字段：旧会话无此字段，视为空数组，无需迁移。
   * 「本轮改了哪些文件」的唯一可靠来源（修复压缩丢清单 + 总结只报一个文件两个 bug）。
   */
  changeLedger?: FileChangeRecord[]
  /**
   * 模型视图：发给 LLM 的消息序列唯一来源，持久化的是压缩后的当前视图。
   * 与显示层 messages（全量 transcript）彻底分离。旧会话文件的 agentMessages
   * 在加载时迁移到此字段。
   */
  modelView?: ModelView
  /**
   * 最近一次模型调用的服务商用量的会话快照（多模型计划 §5.4，随会话落盘）：
   * reportedTokens = 输入 + 输出；estimatedTokens 为上报时的视图估算（压缩后用估算兜底）；
   * breakdown 为来源分解（D15 三分类：系统提示词/工具定义/消息历史，占比展示用）。
   * 旧会话 JSON 无此字段视为未上报（输入框回退字符估算）。
   */
  contextUsage?: {
    inputTokens: number
    outputTokens: number
    cachedTokens?: number
    reportedTokens: number
    estimatedTokens: number
    modelId: string
    timestamp: number
    breakdown?: import('../core/agent/model-view').ModelUsageBreakdown
  }
  status: ChatSessionStatus
  currentTarget: ChatTargetContext | null
  lastRagResult: RetrievalResult | null
  /** 当前会话已注入的 system message（身份 + 结构 + 工具规则 + 已修改的 system.md）hash，用于检测同会话内 system 变化并刷新。 */
  systemPromptHash?: string
  /** 项目记忆 reminder 的内容 hash：digest 按需注入（首轮或内容变化时注入/重注，被压缩吞掉后重插）。 */
  novaiOverviewDigest?: string
  /** 角色约束文档（ELEMENT.md 类）reminder 的内容 hash：首轮注入、内容变化重注、被压缩吞掉后重插。 */
  constraintDocDigest?: string
  /** 要素目录 reminder 的 digest（name+summary 集，决策 0007）：要素集变化时原位替换、被压缩吞掉后重插。 */
  elementCatalogDigest?: string
  /** 技能目录 reminder 的 digest（name+截断展示描述）：技能集变化时原位替换、被压缩吞掉后重插；旧会话无此字段按首注处理。 */
  skillCatalogDigest?: string
  /** 最近一轮生效的大纲路径（null=未选择）；变化时向持久化历史追加切换留痕。 */
  lastOutlinePath?: string | null
  /** 会话标题，列表展示用；新建默认“新对话”，首轮用户消息后自动用首句截断更新 */
  title: string
  /**
   * 归档时间（ISO）。可选字段：旧会话无此字段视为未归档，无需迁移。
   * 归档/恢复只改此字段，不改变 updatedAt（原活动时间保留，列表排序不受归档影响）。
   */
  archivedAt?: string
  /** 会话创建时间（ISO），落盘与列表排序用 */
  createdAt: string
  /** 会话最近更新时间（ISO），每轮保存刷新；列表按此降序 */
  updatedAt: string
}

export type ToolRuntimeContext = {
  project: ProjectSnapshot
  config: ProjectConfig
  target: ChatTargetContext | null
  session: ChatSessionState
}

export type ToolDefinition<TInput, TOutput> = {
  name: ChatToolName
  description: string
  validateInput: (input: unknown) => TInput
  call: (input: TInput, context: ToolRuntimeContext) => Promise<TOutput>
  summarizeInput: (input: TInput) => string
  summarizeOutput: (output: TOutput) => string
}

export type ChatTurnInput = {
  instruction: string
  /** 本轮引用的选中内容，会注入到发给模型的 user context */
  quote?: string
  project: ProjectSnapshot
  config: ProjectConfig
  systemPrompt: string
  /** 项目总览（prompts/NovAI.md）原文；非空且非未动骨架时以 user-role reminder 注入（digest 按需）。 */
  novaiOverview?: string
  /** 当前激活大纲（prompts/outlines/ 下文件）；path 为空 = 未选择/关闭。 */
  outline?: { path: string | null; content: string }
  activeFilePath?: string | null
  /** 用户停止信号，透传到 Agent Loop。 */
  signal?: AbortSignal
  /** 写工具确认回调，透传到 Agent Loop。 */
  confirm?: ConfirmHandler
  /** 联网搜索匿名身份（app 层 localStorage UUID），透传到工具运行时（托管档绿灯配额键）。 */
  webClientId?: string
  /**
   * 委派会话驱动器（service 层实现并注入）：主智能体的 DelegateToElementManager
   * 工具靠它创建并驱动特化角色真会话。未注入时该工具直接报错（测试/只读场景）。
   */
  runDelegationSession?: DelegationSessionRunner
  /**
   * 主动提问回调（service 层实现并注入）：主智能体的 AskUserQuestion 工具靠它
   * 向用户提问并等待回答。未注入时该工具直接报错（测试/只读/非主角色场景）。
   */
  askUser?: AskUserQuestionHandler
}

export type ChatTurnResult = {
  session: ChatSessionState
  target: ChatTargetContext | null
}
