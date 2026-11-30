import type { Directory } from '../core/fs/storage'
import type { ModelProtocol } from './ai'

/**
 * 恢复/打开最近项目时目录读写权限未授予：与「没有记录」（service 返回 null）区分开，
 * 供界面给出黄色授权提醒并提供重新授权入口，不得把权限拒绝误报为失败或用户取消。
 */
export class ProjectPermissionRequiredError extends Error {
  /** 拒绝授权的目标项目名，供提醒文案展示 */
  readonly projectName: string

  constructor(message: string, projectName: string) {
    super(message)
    this.name = 'ProjectPermissionRequiredError'
    this.projectName = projectName
  }
}

/**
 * 写工具权限档位：review=仅审阅 / chapter=章节内容 / material=素材内容 /
 * chapter-material=章节+素材（默认） / full=完全访问。
 * 判定规则见 core/agent/permission.ts。
 */
export type PermissionPreset = 'review' | 'chapter' | 'material' | 'chapter-material' | 'full'

/**
 * 要素管理员专用权限档位（Phase 2 计划 D3 裁剪三档）：要素管理员被路径闸限制只能写 elements/，
 * 五档中「章节档」对它效果等同「仅审阅」（elements 改动照样全弹卡），故裁剪。
 * 值域落在 PermissionPreset 内，判定复用 decideWriteToolPermission，无独立分支。
 */
export type ElementManagerPermissionPreset = Extract<PermissionPreset, 'review' | 'material' | 'full'>

/**
 * 伏笔看板列模式（创作心智模块施工计划 §三/§七）：frontmatter 恒存 6 状态，
 * 看板列数可配——default 四列（按展示口径分组）/ full 六列（每状态一列）。
 */
export type ForeshadowingStatusMode = 'default' | 'full'

export type ProjectSummary = {
  id: string
  name: string
  updatedAt: string
  chapterCount: number
  elementCount: number
  wordCount: number
}

export type RecentProject = ProjectSummary

export type TreeNode = {
  name: string
  path: string
  kind: 'file' | 'directory'
  children?: TreeNode[]
}

/**
 * 联网搜索来源档位（决策 0006）。
 *
 * 工具契约恒定（WebSearch/WebFetch schema 不随后端变化），档位只决定
 * provider 实现与抓取能力：linkseek 系两档带抓取（含质量门控自动渲染升级），
 * Exa / Perplexity 为纯搜索 API，无抓取（浏览器直连被目标站 CORS 挡死）。
 */
export type SearchProviderKind = 'linkseek-hosted' | 'linkseek-selfhost' | 'exa' | 'perplexity'

export type SearchConfig = {
  provider: SearchProviderKind
  /**
   * 自定义服务地址：linkseek-selfhost 必填（用户实例根地址）；
   * exa / perplexity 可覆盖默认官方地址；linkseek-hosted 缺省用内置常量（部署前为占位）。
   */
  baseUrl: string
  /** selfhost / exa / perplexity 的 API Key；hosted 匿名绿灯不需要。 */
  apiKey: string
}

/**
 * 项目模型配置（多模型接入计划 §5.1，version 2）。
 *
 * 一个项目管理多个供应商、多个模型；`selection` 指向主模型。目录解析只发生在
 * core（model-catalog），盘上只存用户亲手改过的稀疏覆盖或手动完整值。
 */

/** 项目级 API 连接信息；type 是 NovAI 协议名（openai / openai-responses / anthropic / gemini）。 */
export type ModelApiConfig = {
  type: ModelProtocol
  baseUrl: string
}

/**
 * 模型级手动配置（智能配置开启 = 稀疏覆盖，只写改过的字段；关闭 = 完整手动值）。
 * 可写字段与计划 §5.1 一致：窗口、最大输出上限、档位表与映射、输入类型（视觉徽标）、启用。
 * maxOutputTokens.map 是 W3 补充的可写字段：手动模式物化时随生效值一并固化最大输出映射
 * （否则手动模式缺该映射、模型不可执行——「生效值整体转为手动管理」语义的必要部分）。
 */
export type ProviderModelManualConfig = {
  contextWindow?: number
  maxOutputTokens?: { max?: number; map?: string }
  reasoningLevel?: { values?: string[]; map?: string }
  inputFormat?: { supportsImage?: boolean; supportsVideo?: boolean; supportsPdf?: boolean }
  enabled?: boolean
}

export type ProviderModelEntry = {
  modelId: string
  enabled: boolean
  /** 智能配置开关：true = 跟随目录推荐 + config 稀疏覆盖；false = config 为完整手动值。 */
  useRecommendedConfig: boolean
  config: ProviderModelManualConfig
}

export type ProviderConfig = {
  /** 稳定唯一标识：模板创建取模板 ID（重名追加序号），自定义供应商自动生成。 */
  providerId: string
  /** 来自哪个目录模板；自定义供应商没有。 */
  templateId?: string
  name: string
  enabled: boolean
  api: ModelApiConfig
  apiKey: string
  /** 有序模型列表（拖拽排序）。 */
  models: ProviderModelEntry[]
}

/** 主模型选择；reasoningLevel 缺省取该模型档位列表的第一档。 */
export type ModelSelection = {
  providerId: string
  modelId: string
  reasoningLevel?: string
}

export type ProjectConfig = {
  version: number
  project: {
    name: string
    createdAt: string
    updatedAt: string
  }
  /**
   * 多供应商多模型配置（version 2 新增）。旧 `llm` 段与 `settings.conversationTokenLimit`
   * 在读入时迁移（§7）：内存完成、下次保存落盘为 v2、旧字段不再写回。
   */
  models: {
    providers: ProviderConfig[]
    /** 当前主模型选择；未配置（空数组/指向缺失）为 null。 */
    selection: ModelSelection | null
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
  /**
   * 对话输入框 AI 补全（FIM）配置。
   *
   * 默认关闭，需用户在设置中主动开启并填写 DeepSeek FIM 的地址、Key、模型，
   * 开启后才会在对话输入框触发 ghost text 补全。与主 LLM 独立，互不影响。
   */
  completion: {
    enabled: boolean
    baseUrl: string
    apiKey: string
    model: string
    debounceMs: number
    maxTokens: number
  }
  /** 联网搜索（WebSearch/WebFetch 工具的后端配置）；默认托管档零配置可用。 */
  search: SearchConfig
  /**
   * 要素管理员子代理覆盖配置（《要素园丁 Phase 2 施工计划》D2-D5，多模型接入 D14 改引用）。
   * 整块可选：无此块 = 模型与权限全继承主 Agent。
   */
  elementManager?: {
    /**
     * 引用已配置的模型（D14）：未定义 = 跟随主 Agent 当前选择；
     * reasoningLevel 未定义 = 跟随主 Agent 当前档位（整理是高认知负荷任务，常配更强模型/更高档，D4）。
     */
    model?: {
      providerId: string
      modelId: string
      reasoningLevel?: string
    }
    /** 未定义 = 继承 settings.permissionPreset；只接受三档（D3）。 */
    permissionPreset?: ElementManagerPermissionPreset
  }
  /**
   * 要素整理提醒（入口重构 W3）：独立于 elementManager 覆盖块（那边是「空=删块回退继承」
   * 的整组替换语义，混进提醒状态会被设置页误删）。整块可选：无此块 = 默认模板、从未提醒。
   */
  elementReminder?: {
    /** 提醒落输入框的模板文案；{章节名列表} 占位符由代码填充为真实章节名 */
    template?: string
    /** 上次展示提醒的时间戳（ms）：其后没有新章节则不再重复提醒（同一批新增只提醒一次） */
    lastRemindedAt?: number
  }
  settings: {
    ragCandidateLimit: number
    ragContextMaxItems: number
    compressionKeepRecentTurns: number
    /** Agent 轮次安全阀（模型调用×工具执行的回合数）：0 = 不限；>0 时超限优雅收尾可续接。 */
    agentMaxTurns: number
    /** 写工具权限档位：哪些修改免确认；结构操作除 full 档外一律弹卡。旧配置缺省回填默认档。 */
    permissionPreset: PermissionPreset
    embeddingTextVersion: number
    enableDebugLogging: boolean
    /**
     * 当前激活的写作大纲路径（相对于项目根，如 prompts/outlines/outline-001.md）。
     * 留空时不附加任何大纲；已激活时随最新 user 消息动态附带，切换/关闭当轮即生效
     * （W2 注入机制 + W3 改名迁移；旧配置 activeScenePromptPath 读取时自动映射）。
     */
    activeOutlinePath: string | null
    /**
     * 伏笔看板列模式（创作心智模块 §七）：default=4 列分组 / full=6 状态列；
     * 旧配置缺省回填 default。
     */
    foreshadowingStatusMode: ForeshadowingStatusMode
    /**
     * 节奏卡偏差阈值（创作心智模块 §四）：|计划冲突强度 - 实际| ≥ 阈值判偏差；
     * 1~10 整数，旧配置缺省回填 3。影响 RhythmUpdate 回写判定与节奏看板落偏差列。
     */
    rhythmDeviationThreshold: number
  }
}

export type ProjectManifest = {
  version: number
  projectId: string
  createdAt: string
  lastOpenedAt: string
}

export type ProjectIssue =
  | 'missing-config'
  | 'invalid-config'
  | 'missing-manifest'
  | 'invalid-manifest'
  | 'missing-prompts-system'
  | 'missing-prompts-outlines'
  | 'missing-chapters'
  | 'missing-elements'
  | 'missing-internal-directory'

export type ProjectInspection = {
  rootName: string
  issues: ProjectIssue[]
  canLoad: boolean
}

export type ProjectSnapshot = {
  id: string
  name: string
  rootName: string
  /** 项目根目录。对它用相对路径发动作；底下是浏览器还是别的什么，引擎不知道（《存储层抽离施工计划》§4.3）。 */
  fs: Directory
  config: ProjectConfig
  manifest: ProjectManifest
  tree: TreeNode[]
  metadata: RecentProject
}

/**
 * 项目打开类动作（打开 / 恢复 / 新建）的加载阶段。核心只报事实，阶段文案与进度权重由界面决定。
 */
export type ProjectLoadPhase = 'permission' | 'structure' | 'scan' | 'activate'

export type ProjectLoadProgress = {
  phase: ProjectLoadPhase
  /** 阶段内已知总量时的已完成数与总量（structure / activate 恒有）。 */
  current?: number
  total?: number
  /** scan 阶段累计发现的文件数与文件夹数（跨目录递归累加）。 */
  files?: number
  directories?: number
  /** structure：刚处理完的目录或文件；scan：正在列出的目录，项目根目录为空串。 */
  currentPath?: string
  /** 仅 activate 阶段最后一步携带，供界面显示项目名。 */
  projectName?: string
}

export type ProjectLoadReporter = (progress: ProjectLoadProgress) => void

export type ProjectFileContent = {
  path: string
  name: string
  content: string
  format: 'markdown' | 'json' | 'text'
  updatedAt: string
}
