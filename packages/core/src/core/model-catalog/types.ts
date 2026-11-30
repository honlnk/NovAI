/**
 * 内置模型目录的数据契约。
 *
 * 稀疏（规则里只写要覆盖的字段）与完整（叠加完成后的生效配置）共用同一组形状，
 * 与 ZCode 的 modelConfigDataSchema / rule-data-schema 对齐；本仓库按 D4 手写校验，
 * 不引入 zod。null 的含义是「清空该子块」，undefined / 字段缺省的含义是「继承下层」。
 */

// ---------- 模型配置 ----------

export interface ModelInputFormatData {
  supportsText?: boolean
  supportsImage?: boolean
  supportsVideo?: boolean
  supportsAudio?: boolean
  supportsPdf?: boolean
}

export interface ModelOutputFormatData {
  supportsText?: boolean
}

export interface ModelPropertiesData {
  requiresMfjsToolSchema?: boolean
  contextWindow?: number
  inputFormat?: ModelInputFormatData | null
  outputFormat?: ModelOutputFormatData | null
  supportsToolCall?: boolean
  supportsJsonSchemaOutput?: boolean
  supportsNativeWebSearch?: boolean
  supportsMidConversationSystem?: boolean
}

/** 推理档位选项：values 按语义强度从低到高排列，map 是档位 → 请求字段的映射表达式。 */
export interface EnumOptionSpecData {
  values?: readonly string[]
  map?: string
}

/** 最大输出选项：max 是上限，map 是数值 → 请求字段的映射表达式。 */
export interface LimitOptionSpecData {
  max?: number
  map?: string
}

export interface ModelOptionSpecsData {
  reasoningLevel?: EnumOptionSpecData | null
  maxOutputTokens?: LimitOptionSpecData | null
}

export interface ModelConfigData {
  enabled?: boolean
  properties?: ModelPropertiesData | null
  optionSpecs?: ModelOptionSpecsData | null
}

// ---------- 规则（文件里的原始形状） ----------

export interface ModelRuleData {
  modelMatch: string
  config: ModelConfigData
}

export interface ModelApiRuleData {
  modelMatch: string
  apiTypeMatch: string
  config: ModelConfigData
}

export interface ProviderSiteRuleData {
  modelMatch: string
  apiTypeMatch?: string
  baseUrlMatch: string
  config: ModelConfigData
}

export interface TemplateModelRuleData {
  templateId: string
  modelId: string
  config: ModelConfigData
}

/** 账号供应商 × 模型规则：NovAI 没有账号供应商身份，校验入库但不参与解析。 */
export interface ProviderModelRuleData {
  providerId: string
  modelId: string
  config: ModelConfigData
}

export interface BuiltinModelConfigRulesData {
  modelRules: ModelRuleData[]
  modelApiRules: ModelApiRuleData[]
  providerSiteRules: ProviderSiteRuleData[]
  templateModelRules: TemplateModelRuleData[]
  builtinProviderModelRules: ProviderModelRuleData[]
}

export interface ProviderTemplateRuleData {
  templateId: string
  templateNameMap: { 'zh-CN': string; 'en-US': string }
  config: {
    access?: { type: string; apiKeyManagementUrl?: string } | null
    api: { type: string; baseUrl: string }
    builtinModelIds?: string[]
    logo?: unknown
  }
}

/** 目录文件外壳：{ schemaVersion, revision, config }。 */
export interface CatalogFileData {
  schemaVersion: number
  revision: number
  config: {
    providerConfigRules?: {
      templateRules?: ProviderTemplateRuleData[]
    }
    modelConfigRules?: BuiltinModelConfigRulesData
  }
}

// ---------- 运行时快照（冻结） ----------

/** 解析时按数组顺序逐条匹配叠加；账号供应商 × 模型规则不进这个列表。 */
export type CatalogRule =
  | { readonly layer: 'model'; readonly modelMatch: string; readonly config: ModelConfigData }
  | {
      readonly layer: 'model-api'
      readonly modelMatch: string
      readonly apiTypeMatch: string
      readonly config: ModelConfigData
    }
  | {
      readonly layer: 'provider-site'
      readonly modelMatch: string
      readonly apiTypeMatch?: string
      readonly baseUrlMatch: string
      readonly config: ModelConfigData
    }
  | {
      readonly layer: 'template-model'
      readonly templateId: string
      readonly modelId: string
      readonly config: ModelConfigData
    }

export interface ProviderTemplateData {
  readonly templateId: string
  readonly nameZhCN: string
  readonly nameEnUS: string
  readonly apiType: string
  readonly baseUrl: string
  readonly apiKeyManagementUrl?: string
  readonly builtinModelIds: readonly string[]
}

export interface ModelCatalogSnapshot {
  readonly revision: number
  readonly rules: readonly CatalogRule[]
  readonly templates: readonly ProviderTemplateData[]
}

// ---------- 问题 ----------

export interface CatalogIssue {
  readonly code:
    | 'required-field-missing'
    | 'invalid-config'
    | 'invalid-option-spec'
    | 'invalid-pattern'
    | 'invalid-url'
    | 'invalid-expression'
  readonly path: readonly string[]
  readonly message: string
}
