import type { ForeshadowingStatusMode, PermissionPreset, ProjectConfig, SearchConfig } from '../types/project'
import type { ModelUsage } from '../types/ai'
import type { AgentRoleId } from '../core/agent/roles'
import type { PlanScanIssue } from '../types/plans'
import type {
  ForeshadowingScanIssue,
  ForeshadowingStatus,
  PlannedPosition,
  PlannedWindowEnd,
} from '../types/foreshadowing'
import type {
  RhythmHook,
  RhythmJudgmentSource,
  RhythmMood,
  RhythmPayoff,
  RhythmScanIssue,
  RhythmStatus,
} from '../types/rhythm'
import type { AttachmentInput, AttachmentRef, FileChangeCoords } from '../types/chat'
import type { ATTACHMENT_LIMITS } from '../core/agent/attachments'

// app 层的合法导入面（services/*、types/*）
export type { AgentRoleId } from '../core/agent/roles'

export type ProjectFileNodeView = {
  name: string
  path: string
  kind: 'file' | 'directory'
  children?: ProjectFileNodeView[]
}

export type ProjectConfigView = {
  version: number
  project: {
    name: string
    createdAt: string
    updatedAt: string
  }
  /** 多供应商多模型配置（多模型接入计划 §5.1/§6 W1）；每个模型带算好的生效配置。 */
  models: {
    providers: ProviderView[]
    selection: ProjectConfig['models']['selection']
  }
  embedding: {
    baseUrl: string
    apiKey: string
    model: string
  }
  rerank: {
    enabled: boolean
    baseUrl: string
    apiKey: string
    model: string
    mode: 'text'
    topN: number
  }
  completion: {
    enabled: boolean
    baseUrl: string
    apiKey: string
    model: string
    debounceMs: number
    maxTokens: number
  }
  search: SearchConfig
  /**
   * 要素管理员子代理覆盖配置（Phase 2 计划 D2-D5；多模型接入 D14 改引用模型）：
   * 可选块，无值 = 全继承主 Agent 当前配置（每次委派时动态取值）。类型与语义见 types/project.ts。
   */
  elementManager?: ProjectConfig['elementManager']
  /** 要素整理提醒（入口重构 W3）：模板可配 + 上次提醒时间戳；类型与语义见 types/project.ts。 */
  elementReminder?: ProjectConfig['elementReminder']
  settings: {
    ragCandidateLimit: number
    ragContextMaxItems: number
    compressionKeepRecentTurns: number
    agentMaxTurns: number
    /** 写工具权限档位（五档，判定规则见 core/agent/permission.ts） */
    permissionPreset: PermissionPreset
    embeddingTextVersion: number
    enableDebugLogging: boolean
    activeOutlinePath: string | null
    /** 伏笔看板列模式（default 4 列 / full 6 列；语义见 types/project.ts） */
    foreshadowingStatusMode: ForeshadowingStatusMode
    /** 节奏卡偏差阈值（1~10，默认 3；语义见 types/project.ts） */
    rhythmDeviationThreshold: number
  }
}

export type ProjectInfoView = ProjectConfigView['project']


/** 供应商视图：模型条目带目录解析出的生效配置与完整性问题（计划 §5.1）。 */
export type ProviderView = Omit<ProjectConfig['models']['providers'][number], 'models'> & {
  models: Array<ProjectConfig['models']['providers'][number]['models'][number] & {
    /** 生效配置 = 目录解析叠加手动配置（含推荐值）；界面直接读，不重复实现规则。 */
    effectiveConfig: import('../core/model-catalog/types').ModelConfigData
    /** 完整性问题；空数组 = 配置完整可用。 */
    issues: import('../core/model-catalog/types').CatalogIssue[]
  }>
}

export type ModelsConfigView = ProjectConfigView['models']

export type EmbeddingConfigView = ProjectConfigView['embedding']

export type RerankConfigView = ProjectConfigView['rerank']

export type CompletionConfigView = ProjectConfigView['completion']

export type SearchConfigView = ProjectConfigView['search']

export type ProjectSettingsView = ProjectConfigView['settings']

export type ProjectConfigPatch = Partial<{
  project: Partial<ProjectInfoView>
  /**
   * models 整组替换语义：带此键即替换整个 models 块（供应商列表 + 选择）。
   * 归一化（剔非法条目、清空失效选择）发生在写盘时的 normalize。
   */
  models: ProjectConfig['models']
  embedding: Partial<EmbeddingConfigView>
  rerank: Partial<RerankConfigView>
  completion: Partial<CompletionConfigView>
  search: Partial<SearchConfigView>
  /**
   * 要素管理员块为整组替换语义（与其他组的浅合并不同）：带此键即替换整块——
   * 覆盖项为空（两项都未覆盖）时写 undefined（删除块、回退全继承）；不带此键 = 保持现状。
   */
  elementManager: ProjectConfig['elementManager']
  /** 要素整理提醒块为浅合并语义（同 settings 组）：带键字段覆盖、不带保持；空串模板经 normalize 剔除回退默认。 */
  elementReminder: Partial<NonNullable<ProjectConfig['elementReminder']>>
  settings: Partial<ProjectSettingsView>
}>

export type ConnectionTestResultView = {
  ok: boolean
  message: string
}

/**
 * LLM 连接测试输入（多模型接入 W2 起与旧 llm 视图解耦）：设置页「模型」页签的
 * 模型行「测试连接」按供应商连接信息 + 模型 ID 组装，不经过 selection。
 */
export type LlmConnectionTestInput = {
  baseUrl: string
  apiKey: string
  model: string
  protocol: 'openai' | 'openai-responses' | 'anthropic' | 'gemini'
}

/** 拉取模型列表的输入；protocol 仅 LLM 配置使用，其余配置固定 OpenAI 兼容协议。 */
export type ListModelsInputView = {
  baseUrl: string
  apiKey: string
  protocol?: 'openai' | 'openai-responses' | 'anthropic' | 'gemini'
}

/**
 * models 为服务返回的全量列表，filtered 为按用途过滤后的子集（未指定 purpose 时两者相同）。
 * source 为 builtin 时表示结果来自内置清单（百炼 embedding / rerank 不走 API 拉取）。
 */
export type ListModelsResultView = {
  models: string[]
  filtered: string[]
  source: 'api' | 'builtin'
}

export type ModelListPurposeView = 'llm' | 'embedding' | 'rerank' | 'completion'

export type ChatTargetView = {
  type:
    | 'project'
    | 'chapter'
    | 'prompt-system'
    | 'prompt-outline'
    | 'element'
  primaryPath?: string
  groupName?: string
  displayName: string
  derivedFrom: 'selection' | 'preview' | 'instruction'
}

export type LlmStreamEventView =
  | { type: 'start' }
  | { type: 'delta'; text: string }
  | { type: 'finish'; text: string }
  | { type: 'error'; message: string }

export type LlmStreamInputView = {
  baseUrl: string
  apiKey: string
  model: string
  systemPrompt?: string
  instruction: string
}

/**
 * 对话输入框 AI 补全（FIM）事件流，与 LlmStreamEventView 同构。
 */
export type FimCompletionEventView =
  | { type: 'start' }
  | { type: 'delta'; text: string }
  | { type: 'finish'; text: string }
  | { type: 'error'; message: string }

/**
 * FIM 补全请求输入。prompt 为光标前文本（前缀），suffix 为光标后文本（后缀，提示词场景通常为空）。
 * signal 用于在用户继续打字时中断上一次未完成的请求。
 */
export type FimCompletionInputView = {
  baseUrl: string
  apiKey: string
  model: string
  prompt: string
  suffix?: string
  maxTokens?: number
  signal?: AbortSignal
}

export type ElementTypeView = 'character' | 'location' | 'entity' | 'plot' | 'worldbuilding'

export type IndexStatusView = 'empty' | 'building' | 'ready' | 'stale' | 'rebuilding' | 'error'

export type ProjectIndexMetaView = {
  projectId: string
  status: IndexStatusView
  documentCount: number
  embeddingProvider: string
  embeddingModel: string
  embeddingDim: number
  embeddingTextVersion: number
  rerankProvider?: string
  rerankModel?: string
  lastBuildAt?: string
  lastFullRebuildAt?: string
  lastError?: string
}

export type IndexBuildResultView = {
  projectId: string
  status: IndexStatusView
  indexedCount: number
  skippedCount: number
  failedCount: number
  message: string
}

export type ProjectView = {
  id: string
  name: string
  rootName: string
  files: ProjectFileNodeView[]
  config: ProjectConfigView
  activeFilePath?: string
}

export type ProjectStatusView = {
  projectId: string
  rootName: string
  canLoad: boolean
  issues: ProjectIssueView[]
}

export type LastProjectSummaryView = {
  projectId: string
  name: string
  rootName: string
  lastOpenedAt: string
  chapterCount: number
  elementCount: number
}

export type FileContentView = {
  path: string
  name: string
  format: 'markdown' | 'json' | 'text'
  content: string
  updatedAt: string
}

/* ---------- 技能（技能包 UI/UX 施工计划 §3.1 视图类型） ---------- */

/** 技能包内附属文件分类（与核心域 SkillFileKind 同值域）。 */
export type SkillFileKindView = 'text' | 'script' | 'unsupported'

export type SkillFileEntryView = {
  /** 相对技能文件夹的路径（不含 SKILL.md）。 */
  path: string
  size: number
  kind: SkillFileKindView
}

/** 技能行上的 warning 级诊断（名字不一致、文件过多等；技能仍对 AI 可见）。 */
export type SkillWarningView = {
  code: string
  message: string
}

/** 合格技能（AI 可见）：列表行、展开清单与 #技能 弹层用它。 */
export type SkillView = {
  /** 技能身份：文件夹名。 */
  name: string
  /** frontmatter name（与文件夹名不同时保留作展示参考）。 */
  displayName?: string
  description: string
  whenToUse?: string
  directory: string
  skillFilePath: string
  files: SkillFileEntryView[]
  filesOmitted?: number
  warnings: SkillWarningView[]
}

/** 被跳过的技能（error 级诊断，AI 看不见）：列表末尾灰显，行内给人话原因。 */
export type BrokenSkillView = {
  name: string
  directory: string
  /** 人话原因 + 修复提示（如「缺少描述……补上 description 即可」）。 */
  reason: string
  code: string
  /** SKILL.md 路径（存在时可点开修复）。 */
  skillFilePath?: string
}

export type SkillListView = {
  skills: SkillView[]
  broken: BrokenSkillView[]
}

/** 导入候选：所选文件夹（单技能）或其一级子文件夹（合集）中含 SKILL.md 的技能。 */
export type SkillImportCandidateView = {
  folderName: string
  /** 目标 skills/<folderName> 已存在（UI 标「同名已存在」不可勾选）。 */
  hasConflict: boolean
}

/**
 * 准备好的一次导入（《存储层抽离施工计划》§4.4）：界面只拿来源编号，不拿目录。
 * 编号交给 importSkills 与 releaseSkillImport；同一项目只保留一个没释放的来源。
 */
export type SkillImportSourceView = {
  /** 来源编号：随后导入与释放都凭它。 */
  sourceId: string
  /** 来源文件夹名（对话框标题用）。 */
  sourceName: string
  /** 导入来源形态：根下有 SKILL.md 为单技能，否则扫描一级子文件夹。 */
  mode: 'single' | 'collection'
  candidates: SkillImportCandidateView[]
}

/** 导入结果：逐个成功/跳过（同名已存在，不覆盖）。 */
export type SkillImportOutcomeView = {
  imported: string[]
  skipped: Array<{ folderName: string; reason: 'exists' }>
}

/** 计划卡片状态（与核心域 PlanStatus 同值域；View 层显式声明避免 app 导入核心内部实现）。 */
export type PlanStatusView = 'inbox' | 'planned' | 'in-progress' | 'done' | 'on-hold'

/** 计划卡片摘要：列表、看板列与 AI ListPlans 使用，不携带全部正文。 */
export type PlanCardSummaryView = {
  id: string
  status: PlanStatusView
  order: number
  createdAt: string
  updatedAt: string
  title: string
  summary: string
  sourcePath: string
}

/** 完整计划卡片（详情编辑与 AI ReadPlan 使用）。 */
export type PlanCardView = PlanCardSummaryView & {
  body: string
  /** 读取时文件全文 hash：保存时回传做冲突检测（外部修改守卫）。 */
  contentHash: string
}

/** 看板视图：常驻四栏 + on-hold（由调用方决定是否展示）与目录扫描异常报告。 */
export type PlanBoardView = {
  columns: Readonly<Record<PlanStatusView, readonly PlanCardSummaryView[]>>
  issues: readonly PlanScanIssueView[]
}

export type PlanScanIssueView = PlanScanIssue

/** 伏笔卡片状态（与核心域 ForeshadowingStatus 同值域：六状态精确值，四列视图由 UI 折叠）。 */
export type ForeshadowingStatusView = ForeshadowingStatus

/**
 * 伏笔卡片摘要：看板列、列表与 AI ListForeshadowing 使用，不携带正文分节。
 * 必须含 plantedAt/payoffWindow/isRedHerring：看板卡片与「该收了」高亮依赖它们。
 */
export type ForeshadowingCardSummaryView = {
  id: string
  name: string
  status: ForeshadowingStatusView
  order: number
  createdAt: string
  updatedAt: string
  /** 埋设章节（完整路径「卷/章」）。 */
  plantedAt: string
  /** 预计回收窗口（可读旧字段；结构化数据存在时以 payoffStart/payoffEnd 为有效值）。 */
  payoffWindow: readonly [string, string] | null
  /** 结构化计划窗口起点；null = 卡片尚无结构化数据（旧卡，按旧窗口读取）。 */
  payoffStart: PlannedPosition | null
  /** 结构化计划窗口终点；null 同上。 */
  payoffEnd: PlannedWindowEnd | null
  /** 是否故意误导（红鲱鱼）。 */
  isRedHerring: boolean
  /**
   * 暗示历史（再提及的章节「卷/章」列表）：章节侧栏「本章相关伏笔」实时反查依赖它，
   * 摘要也必须携带（否则非埋设章看不到相关伏笔）。
   */
  relatedChapters: string[]
  /** 摘要（读者视角正文首个非标题非空行，不含作者真相）。 */
  summary: string
  sourcePath: string
}

/**
 * 完整伏笔卡片（详情编辑使用）。直接携带作者真相：UI 是作者本人的界面，
 * truth-hidden 防线（写正文链路只见 readerBody）在 AI 工具链路上，不在 view 层。
 */
export type ForeshadowingCardView = ForeshadowingCardSummaryView & {
  relatedCharacters: string[]
  relatedEntities: string[]
  /** 实际回收章节；未回收为 null。 */
  resolvedAt: string | null
  /** 放弃原因（避免日后误以为漏写）；未放弃为 null。 */
  abandonedReason: string | null
  /** 读者视角正文（正文去掉「作者真相」节）。 */
  readerBody: string
  /** 作者真相正文（无该节时为空串）。 */
  authorTruth: string
  /** 读取时文件全文 hash：保存时回传做冲突检测（外部修改守卫）。 */
  contentHash: string
}

/** 伏笔看板视图：列固定为六个 frontmatter 状态精确值 + 目录扫描异常报告。 */
export type ForeshadowingBoardView = {
  columns: Readonly<Record<ForeshadowingStatusView, readonly ForeshadowingCardSummaryView[]>>
  issues: readonly ForeshadowingScanIssueView[]
}

export type ForeshadowingScanIssueView = ForeshadowingScanIssue

/** 节奏卡状态（与核心域 RhythmStatus 同值域：三列看板 规划中/已写/偏差）。 */
export type RhythmStatusView = RhythmStatus

/**
 * 节奏卡摘要：看板列与 AI RhythmList 使用，不携带正文。必须含计划值/实际值/
 * 偏差标记：看板卡片（冲突强度着色、实际值对比、偏差列）与章节侧栏反查依赖它们。
 */
export type RhythmCardSummaryView = {
  id: string
  name: string
  status: RhythmStatusView
  order: number
  createdAt: string
  updatedAt: string
  /** 关联章节（如 第083章）。 */
  chapterRef: string
  plannedConflict: number
  plannedMood: RhythmMood
  plannedHook: RhythmHook
  plannedPayoff: RhythmPayoff
  actualConflict: number | null
  actualMood: RhythmMood | null
  actualHook: RhythmHook | null
  actualPayoff: RhythmPayoff | null
  deviationFlag: boolean
  /** 判定来源（阶段 4 §五.1）：看板「作者校正」标记与阈值提示读同一份有效结果。 */
  judgmentSource: RhythmJudgmentSource
  /** 最近一次判定采用的冲突阈值与当前项目阈值不一致（轻量提示「阈值已变化，可重新检查」）。 */
  thresholdPending: boolean
  /** 摘要（正文「节奏意图」节首个非空行）。 */
  summary: string
  sourcePath: string
}

/** 完整节奏卡（详情编辑使用）：补齐计划角色/备注、实际自评、偏差说明与正文三节。 */
export type RhythmCardView = RhythmCardSummaryView & {
  plannedCharacters: string[]
  plannedNote: string | null
  actualNote: string | null
  deviationNote: string | null
  /** 作者校正的偏差说明（作者模式的有效说明；恢复自动后为历史说明）。 */
  authorDeviationNote: string | null
  /** 最近一次判定采用的冲突阈值；null = 旧卡未记录（按默认 3 解释）。 */
  lastJudgmentThreshold: number | null
  /** 节奏意图正文。 */
  intentBody: string
  /** 上下文衔接正文。 */
  linkBody: string
  /** 作者备注正文。 */
  authorNoteBody: string
  /** 读取时文件全文 hash：保存时回传做冲突检测（外部修改守卫）。 */
  contentHash: string
}

/** 节奏看板视图：列固定为三个状态精确值 + 目录扫描异常报告。 */
export type RhythmBoardView = {
  columns: Readonly<Record<RhythmStatusView, readonly RhythmCardSummaryView[]>>
  issues: readonly RhythmScanIssueView[]
}

export type RhythmScanIssueView = RhythmScanIssue

export type ProjectIssueView =
  | 'missing-config'
  | 'invalid-config'
  | 'missing-manifest'
  | 'invalid-manifest'
  | 'missing-prompts-system'
  | 'missing-prompts-outlines'
  | 'missing-chapters'
  | 'missing-elements'
  | 'missing-internal-directory'

export type ToolNameView =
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

export type ToolCallView = {
  id: string
  name: ToolNameView
  inputSummary: string
  input?: unknown
  createdAt: string
}

export type ToolResultView = {
  callId: string
  name: ToolNameView
  ok: boolean
  resultSummary: string
  output?: unknown
  error?: NovAiError
  createdAt: string
}

export type ChangedFileView =
  | {
      type: 'created'
      path: string
    }
  | {
      type: 'updated'
      path: string
    }
  | {
      type: 'renamed'
      fromPath: string
      toPath: string
    }
  | {
      type: 'deleted'
      path: string
      trashPath?: string
      /** 被删行数（只带数字不带内容；旧账本记录无此字段，视为 0） */
      linesRemoved?: number
    }

/**
 * 改动账本记录的视图（change-summary 面板数据：按 runId 从账本解析后装进消息 view）。
 * diff 仅 created/updated 有。
 */
export type FileChangeRecordView = {
  id: string
  runId: string
  at: string
  change: ChangedFileView
  diff?: {
    oldText: string
    newText: string
    linesAdded: number
    linesRemoved: number
  }
  /**
   * 定位坐标与前后版本（交互优化计划 §7）：EditFile/CreateFile 写盘时由工具层产出。
   * 旧记录/删除改名无此字段——界面降级为片段差异，不伪造高亮。
   */
  coords?: FileChangeCoords
  /** 改动归属：要素管理员子代理的记录带 elementManager（写回面板归属标记）；主 Agent 记录无此字段 */
  agent?: 'element-manager'
}

/**
 * 写回面板的文件级聚合视图：一轮内同一文件的多次操作折叠为一个文件行
 * （面板回答「此次任务改了哪些文件、每个文件总共改了什么」，而非平铺操作流水）。
 */
export type TurnFileChangeView = {
  /** 聚合 key = 最终路径（renamed 取 toPath） */
  path: string
  /** 含 renamed 记录时携带原路径（面板展示 fromPath → toPath） */
  fromPath?: string
  /**
   * 净状态：末次内容操作为 deleted → deleted；首次为 created（无论中间是否改名）→ created；
   * 含 renamed → renamed；其余 → updated。
   */
  status: 'created' | 'updated' | 'renamed' | 'deleted'
  /** 该文件本轮各片段 diff 行数之和（按 oldText/newText 实时重算，与展开渲染同源；历史账本旧口径数字自愈） */
  linesAdded: number
  linesRemoved: number
  /** 该文件本轮的全部原始改动记录（账本顺序）；面板展开渲染片段 diff 用 */
  records: FileChangeRecordView[]
}

export type ChatMessageView =
  | {
      id: string
      role: 'user'
      kind: 'text'
      text: string
      /** 气泡显示文本（显示/指令分离）：斜杠命令时为用户原草稿；缺省渲染 text */
      displayLabel?: string
      /** 引用的选中内容，渲染为用户气泡内的独立引用块 */
      quote?: string
      /** 插话产生的用户消息：渲染与普通气泡相同，仅作分组边界判定的数据标记（不是组边界） */
      steered?: boolean
      /** 附件引用（《图片与文件上传施工计划》D2）：图片带路径与缩略图，参考文件带路径与大小；旧消息无此字段 */
      attachments?: AttachmentRef[]
      createdAt: string
    }
  | {
      id: string
      role: 'assistant'
      kind: 'text' | 'action-summary'
      text: string
      /** 思考流文本（reasoning 模型输出；展示 + 按协议要求随历史回传）。思考后直接调工具的轮次 text 为空、仅带 reasoning。 */
      reasoning?: string
      /** anthropic 思考块签名（回传 thinking block 时携带；仅 UI 会话重建用，渲染层不消费）。 */
      thinkingSignature?: string
      targetPath?: string
      relatedPaths?: string[]
      createdAt: string
    }
  | {
      id: string
      role: 'system'
      kind: 'ask-user-question'
      questionId: string
      question: string
      header?: string
      options?: Array<{ label: string; description?: string }>
      multiSelect?: boolean
      /** 用户回答（存在则卡片只读展示；缺省 = 待回答） */
      answer?: AskUserQuestionAnswerView
      createdAt: string
    }
  | {
      id: string
      role: 'system'
      kind: 'change-summary'
      runId: string
      aborted?: boolean
      /** 本轮改动按文件聚合（面板数据，从会话账本按 runId 解析后聚合；账本缺该 runId 时为空数组，UI 降级渲染） */
      files: TurnFileChangeView[]
      createdAt: string
    }
  | {
      id: string
      role: 'system'
      kind: 'tool-call'
      text: string
      toolName: ToolNameView
      /** 与 tool-result 配对的调用 id；旧会话消息无此字段，UI 各自独立成行不报错 */
      toolCallId?: string
      /** 事件归属：要素管理员子代理的工具行带 elementManager，渲染层折叠为嵌套要素管理员任务组 */
      agent?: 'element-manager'
      createdAt: string
    }
  | {
      id: string
      role: 'system'
      kind: 'tool-result'
      text: string
      ok: boolean
      toolName: ToolNameView
      /** 与 tool-call 配对的调用 id；旧会话消息无此字段，UI 各自独立成行不报错 */
      toolCallId?: string
      /** 事件归属：要素管理员子代理的工具行带 elementManager，渲染层折叠为嵌套要素管理员任务组 */
      agent?: 'element-manager'
      createdAt: string
    }
  | {
      id: string
      role: 'system'
      kind: 'context-summary' | 'turn-limit' | 'error'
      text: string
      createdAt: string
    }
  | {
      id: string
      role: 'system'
      kind: 'local-command'
      /** 命令名（如「/压缩上下文」） */
      command: string
      outcome: 'completed' | 'noop' | 'failed'
      /** 一行结果说明 */
      text: string
      /** 失败详情（展开区展示、可复制） */
      detail?: string
      createdAt: string
    }

export type ChatSessionView = {
  sessionId: string
  projectId: string
  /** 会话角色（缺省即主角色）：驱动该会话的智能体声明（角色横幅 / 输入框文案用） */
  agent?: AgentRoleId
  status: 'idle' | 'running' | 'waiting-user' | 'awaiting-confirmation' | 'error'
  messages: ChatMessageView[]
  /**
   * 历史窗口起点：messages[0] 在全量数组中的下标（游标即 append-only 数组下标）。
   * 仅在 getSession 传 tailMessages 且发生截断时存在；缺省/0 表示已是全部历史。
   * 前端据此推导 hasMore = historyStart > 0。
   */
  historyStart?: number
  currentTargetPath?: string
  /** 会话级改动清单（按目标路径去重，从改动账本派生；重载后不丢） */
  changedFiles: ChangedFileView[]
  /** 会话级改动文件总数（changedFiles 的长度，从改动账本派生） */
  changedFileCount?: number
  /** 收件箱队列快照（QueueDock 切换会话时重建用） */
  queuedMessages?: QueuedMessageView[]
  /** 当前会话最近一次模型调用的用量快照（§5.4 随会话落盘；输入框用量环重载恢复用）。 */
  contextUsage?: ChatSessionViewContextUsage
  /** 会话标题，可选以兼容旧 view */
  title?: string
  createdAt?: string
  updatedAt?: string
}

/** 会话视图的用量快照形状（core 会话状态 contextUsage 的透传，多模型计划 §5.4/D15）。 */
export type ChatSessionViewContextUsage = {
  inputTokens: number
  outputTokens: number
  cachedTokens?: number
  reportedTokens: number
  estimatedTokens: number
  modelId: string
  timestamp: number
  breakdown?: import('../core/agent/model-view').ModelUsageBreakdown
}

/**
 * 一页更早历史（loadOlderMessages 的返回体）：窗口 [start, before) 的消息视图与新起点。
 * messages 为空且 start 为 0 表示没有更早历史。
 */
export type ChatHistoryPageView = {
  messages: ChatMessageView[]
  start: number
}

/**
 * 历史会话列表项：只携带列表展示所需的摘要字段，不含完整消息体。
 * listSessions 返回该数组，供前端对话分类面板渲染。
 */
export type ChatSessionSummaryView = {
  sessionId: string
  projectId: string
  /** 会话角色（缺省即主角色）：列表角色小标签的依据 */
  agent?: AgentRoleId
  title: string
  /** 归档时间（缺省即未归档）：列表筛选「已归档」的依据 */
  archivedAt?: string
  /** 会话状态（落盘快照）：「进行中/待处理」筛选与状态展示的依据 */
  status: 'idle' | 'running' | 'waiting-user' | 'awaiting-confirmation' | 'error'
  createdAt: string
  updatedAt: string
  messageCount: number
}

/** 发送入口参数：入队先于唤醒，立即返回；mode = 'queue' 排队（空闲等同直接发送）/ 'steer' 插话。 */
export type EnqueueMessageInput = {
  projectId: string
  sessionId?: string
  text: string
  /** 气泡显示文本（显示/指令分离）：斜杠命令发送时传用户原草稿，text 为展开后的驱动 prompt */
  displayLabel?: string
  /** 引用的选中内容，随消息入队快照 */
  quote?: string
  mode: 'queue' | 'steer'
  /** 发送时打开的文件路径（隐式上下文快照，目标解析用） */
  activeFilePath?: string | null
  /**
   * 附件内容（《图片与文件上传施工计划》§6.5）：图片是重编码后的字节，参考文件是原始字节。
   * 引擎校验并落盘之后，入队的消息只带路径引用和缩略图；落盘失败则整条消息不入队、调用抛错。
   * 只有主智能体会话收附件（D5）。
   */
  attachments?: AttachmentInput[]
}

/** 排队消息操作：edit 行内编辑 / remove 撤回 / steer 升级为插话（仅运行中可用）。 */
export type UpdateQueuedMessageInput = {
  projectId: string
  sessionId: string
  id: string
  action: { kind: 'edit'; text: string; displayLabel?: string } | { kind: 'remove' } | { kind: 'steer' }
}

/** QueueDock 渲染用排队消息视图：placement = queued（next-turn 排队）/ steering（next-step 插话）。 */
export type QueuedMessageView = {
  id: string
  text: string
  /** 气泡显示文本（显示/指令分离）：斜杠命令排队时为用户原草稿；缺省渲染 text */
  displayLabel?: string
  quote?: string
  /** 排队消息的附件引用（已落盘）：排队行显示图标与数量；行内编辑只改文字 */
  attachments?: AttachmentRef[]
  at: string
  placement: 'queued' | 'steering'
}

/**
 * 附件策略（《图片与文件上传施工计划》§6.5）：当前主模型是否支持图片输入（门控的界面出口，
 * 读模型目录给主模型的生效配置，与输入框「视觉」徽标同源），以及各限额数值——界面只用这一处
 * 拿数值，不在界面里另写一份。主模型换了要重新取。
 */
export type AttachmentPolicyView = {
  supportsImageInput: boolean
  limits: typeof ATTACHMENT_LIMITS
}

/**
 * 一次连续运行（driver run）的收尾结果。
 * turnChanges = 本次运行期间账本新增记录（跨 turn 全量，含 diff）；
 * sessionChangedFileCount = 会话级去重总数（喂右下角）。
 */
export type RunAgentTurnResult = {
  projectId: string
  sessionId: string
  targetPath?: string
  turnChanges: FileChangeRecordView[]
  sessionChangedFileCount: number
  session: ChatSessionView
}

export type WriteConfirmationView =
  | { kind: 'create'; path: string; content: string }
  | { kind: 'edit'; path: string; oldText: string; newText: string; /** 全部替换：确认面板按候选原文在当前文件的所有出现处预览 */ replaceAll?: boolean }
  | { kind: 'rename'; fromPath: string; toPath: string }
  | { kind: 'delete'; path: string }

/** 提问卡的用户回答视图（answer 存在则卡片只读）。 */
export type AskUserQuestionAnswerView = {
  selectedLabels: string[]
  text: string
  outcome: 'answered' | 'cancelled'
  answeredAt: string
}

/** 待回答请求视图（question-required 事件载荷与会话快照共用）。 */
export type AskUserQuestionRequestView = {
  /** 提问请求 id（= 工具调用 id = 提问卡消息的 questionId） */
  questionId: string
  question: string
  header?: string
  options?: Array<{ label: string; description?: string }>
  multiSelect?: boolean
  createdAt: string
}

export type FileChangeConfirmationView = {
  id: string
  toolName: ToolNameView
  title: string
  summary: string
  /** 写工具执行前的预览数据，用于 UI 展示 diff。 */
  confirmation: WriteConfirmationView
  /** 归属标签（如「要素管理员」）：要素管理员子代理触发的确认卡与主 Agent 共用同一张卡，标签区分请求方 */
  agentLabel?: string
}

export type AgentUiEvent =
  | { type: 'run-start'; runId: string; sessionId: string }
  /**
   * driver 出错收尾（数据安全计划 F8 运行身份）：runId 标识本次连续运行——
   * 停止后立即重发时旧 driver 的收尾可能晚于新 run 的事件到达，UI 据此识别
   * 过期收尾，不接受其整份快照。
   */
  | { type: 'run-error'; runId: string; sessionId: string; error: NovAiError }
  /** driver 一次连续运行收敛（抽干收工/停止收尾）；多 turn 时只在最后发一次。 */
  | { type: 'run-finish'; runId: string; sessionId: string; result: RunAgentTurnResult }
  | { type: 'message'; sessionId: string; message: ChatMessageView }
  /** 模型流式输出的文本增量（瞬态渲染态）；同一条 assistant 消息共享稳定 messageId，最终由 message 事件原位落盘。 */
  | { type: 'message-delta'; sessionId: string; messageId: string; text: string }
  /** 思考流增量（瞬态渲染态）；与正文 delta 共享 messageId，思考先于正文，正文开始即收起思考块。 */
  | { type: 'message-reasoning-delta'; sessionId: string; messageId: string; text: string }
  | { type: 'model-start'; sessionId: string; step: number }
  /**
   * 模型调用收敛（§5.4）：带服务商上报用量时 store 按会话保存为显示值；
   * usage 缺省 = 上报值已失效（压缩重置），界面按 estimatedTokens 回退估算显示。
   */
  | {
    type: 'model-finish'
    sessionId: string
    step: number
    toolCallCount: number
    finishReason?: string
    usage?: ModelUsage
    estimatedTokens?: number
    breakdown?: import('../core/agent/model-view').ModelUsageBreakdown
  }
  | { type: 'tool-call'; sessionId: string; toolCall: ToolCallView }
  | { type: 'tool-result'; sessionId: string; toolResult: ToolResultView }
  /** 写工具落盘后广播（载荷为完整账本记录）；文件树刷新用。 */
  | { type: 'file-changed'; projectId: string; sessionId: string; file: FileChangeRecordView }
  /** 收件箱任何变化（入队/抽干/编辑/删除）时广播全量快照。 */
  | { type: 'queue-updated'; sessionId: string; queue: QueuedMessageView[] }
  | { type: 'confirmation-required'; sessionId: string; request: FileChangeConfirmationView }
  /**
   * 某会话的待确认快照（新增/resolve 后广播）：会话列表据此给非激活会话（如委派中的
   * 要素管理员会话）打「待确认」徽标；激活会话的确认卡仍以 confirmation-required 为准。
   */
  | { type: 'confirmations-updated'; sessionId: string; confirmations: FileChangeConfirmationView[] }
  /**
   * 主动提问到达：Agent 在任务中途向用户提了一个问题，等待回答（questionMap 挂起）。
   * UI 据此渲染提问卡可交互态并等待期间改道普通输入；回答经 respondQuestion 提交。
   */
  | { type: 'question-required'; sessionId: string; request: AskUserQuestionRequestView }
  /**
   * 某会话的待回答快照（提问注册/resolve 后广播）：会话列表据此打「待回答」徽标，
   * 切换会话后仍能恢复等待态（与 confirmations-updated 同构）。
   */
  | { type: 'questions-updated'; sessionId: string; questions: AskUserQuestionRequestView[] }
  /**
   * 服务端新落盘了一个会话（委派会话在主会话运行中创建）：载荷自带列表摘要，
   * 前端直接 upsert 进会话列表——事件后再遍历文件系统会在创建方连发落盘的
   * 写窗口内漏掉新会话文件，不可靠。
   */
  | { type: 'session-created'; sessionId: string; projectId: string; summary: ChatSessionSummaryView }
  /**
   * 会话后台保存失败（fire-and-forget 路径，如提问卡/回答落盘）：没有调用方接收
   * 异常，失败必须广播给 UI 可观测展示，不得静默吞掉（数据安全计划 §3-4）。
   * reason 说明是哪条链路的保存（如「提问卡落盘」「回答落盘」）。
   */
  | { type: 'session-save-failed'; sessionId: string; projectId: string; reason: string; message: string }

export type NovAiErrorCode =
  | 'PROJECT_NOT_OPEN'
  | 'PROJECT_PERMISSION_DENIED'
  | 'FILE_NOT_FOUND'
  | 'FILE_WRITE_FAILED'
  | 'MODEL_CONFIG_MISSING'
  | 'MODEL_REQUEST_FAILED'
  | 'TOOL_INPUT_INVALID'
  | 'TOOL_EXECUTION_FAILED'
  | 'RAG_INDEX_EMPTY'
  | 'RAG_REQUEST_FAILED'
  | 'RUN_ABORTED'
  | 'UNKNOWN_ERROR'

export type NovAiError = {
  code: NovAiErrorCode
  message: string
  recoverable: boolean
  detail?: unknown
}

/**
 * 浏览器环境自检的阻塞原因；检测优先级见 environment-service 的 detectBlocker。
 */
export type EnvironmentBlockerReason =
  | 'embedded-webview'
  | 'insecure-context'
  | 'file-system-access-missing'
  | 'css-engine-outdated'

/**
 * 浏览器环境自检报告（同步快照，页面生命周期内不会变化）。
 * usable=false 时 UI 应整页提示不可用，blockerMessage 为可直接展示的中文说明；
 * userAgent 仅供排障留档，不参与判定。
 */
export type EnvironmentReportView = {
  usable: boolean
  blocker: EnvironmentBlockerReason | null
  blockerMessage: string
  userAgent: string
}
