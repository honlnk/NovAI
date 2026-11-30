import { modelCatalog } from '../core/model-catalog/catalog'
import { resolveRecommendedConfig } from '../core/model-catalog/model-config-rules'
import { overlayModelConfigData } from '../core/model-catalog/config-overlay'
import type { CatalogIssue, ModelConfigData } from '../core/model-catalog/types'

/**
 * 模型目录服务（计划 §5.5）：对界面暴露两个纯函数——列出供应商模板、按模型身份
 * 解析配置。规则解析只发生在 core；界面拿到的每个模型都带算好的生效配置。
 */

/** NovAI 四协议 → ZCode 目录接口类型（D6）。gemini 是补充文件自造的接口类型。 */
const NOVAI_API_TYPE_TO_CATALOG_TYPE = {
  openai: 'openai-chat-completions',
  'openai-responses': 'openai-responses',
  anthropic: 'anthropic-messages',
  gemini: 'gemini',
} as const

export type NovaiApiType = keyof typeof NOVAI_API_TYPE_TO_CATALOG_TYPE

export function isNovaiApiType(value: string): value is NovaiApiType {
  return value in NOVAI_API_TYPE_TO_CATALOG_TYPE
}

export interface ProviderTemplateView {
  readonly templateId: string
  readonly nameZhCN: string
  readonly nameEnUS: string
  /** 目录接口类型（openai-chat-completions / openai-responses / anthropic-messages）。 */
  readonly catalogApiType: string
  /** 对应的 NovAI 协议名（D6 映射后的结果）。 */
  readonly novaiApiType: NovaiApiType
  readonly baseUrl: string
  readonly apiKeyManagementUrl?: string
  readonly builtinModelIds: readonly string[]
}

export interface ResolveModelConfigInput {
  /** 模板 ID；自定义供应商没有。 */
  readonly templateId?: string | null
  readonly modelId: string
  /** NovAI 协议名（openai / openai-responses / anthropic / gemini）。 */
  readonly apiType: NovaiApiType
  readonly baseUrl: string
  /** 该模型的手动配置（稀疏覆盖）；智能配置开启时通常是 undefined。 */
  readonly personalConfig?: ModelConfigData | null
}

export interface ModelCatalogResolutionView {
  /** 目录解析结果（推荐配置）。 */
  readonly recommended: ModelConfigData
  /** 生效配置 = 推荐配置叠加手动配置。 */
  readonly effective: ModelConfigData
  /** 生效配置的完整性问题（缺哪块补哪块；空数组 = 完整可用）。 */
  readonly issues: readonly CatalogIssue[]
}

/** 列出目录里的全部供应商模板（D13：界面用名称首字做文字徽标，logo 字段不透出）。 */
export function listProviderTemplates(): readonly ProviderTemplateView[] {
  return modelCatalog.templates.map((template) => {
    const novaiApiType = catalogTypeToNovai(template.apiType)
    return {
      templateId: template.templateId,
      nameZhCN: template.nameZhCN,
      nameEnUS: template.nameEnUS,
      catalogApiType: template.apiType,
      novaiApiType,
      baseUrl: template.baseUrl,
      ...(template.apiKeyManagementUrl ? { apiKeyManagementUrl: template.apiKeyManagementUrl } : {}),
      builtinModelIds: template.builtinModelIds,
    }
  })
}

/**
 * 按模型身份解析配置：目录规则链得出推荐配置，叠加手动配置得出生效配置，
 * 并给出完整性问题列表（完成度检查与 ZCode completeModelConfigDataSchema 同口径）。
 */
export function resolveModelConfig(input: ResolveModelConfigInput): ModelCatalogResolutionView {
  const recommended = resolveRecommendedConfig(modelCatalog.rules, {
    templateId: input.templateId ?? null,
    modelId: input.modelId,
    apiType: NOVAI_API_TYPE_TO_CATALOG_TYPE[input.apiType],
    baseUrl: input.baseUrl,
  })
  const effective = overlayModelConfigData(recommended, input.personalConfig ?? undefined)
  return {
    recommended,
    effective,
    issues: validateComplete(effective),
  }
}

function catalogTypeToNovai(catalogType: string): NovaiApiType {
  for (const [novaiType, catalog] of Object.entries(NOVAI_API_TYPE_TO_CATALOG_TYPE)) {
    if (catalog === catalogType) return novaiType as NovaiApiType
  }
  // 目录校验已把接口类型约束在四种之内；gemini 模板不会出现在 ZCode 模板表里，
  // 走到这里说明上游目录新增了未知类型，保守归到 openai 兼容并在调用处按需覆盖。
  return 'openai'
}

/** 完整性检查：enabled、properties 全量、optionSpecs 两个映射齐全才算可用。 */
function validateComplete(config: ModelConfigData): CatalogIssue[] {
  const issues: CatalogIssue[] = []
  const push = (code: CatalogIssue['code'], path: readonly string[], message: string) =>
    issues.push({ code, path, message })
  const missing = (path: readonly string[], field: string) =>
    push('required-field-missing', [...path, field], `缺少必填配置 ${[...path, field].join('.')}`)

  if (config.enabled === undefined) missing([], 'enabled')
  const properties = config.properties ?? undefined
  if (!properties) {
    missing([], 'properties')
  } else {
    if (properties.contextWindow === undefined) missing(['properties'], 'contextWindow')
    for (const field of [
      'requiresMfjsToolSchema',
      'supportsToolCall',
      'supportsJsonSchemaOutput',
      'supportsNativeWebSearch',
      'supportsMidConversationSystem',
    ] as const) {
      if (properties[field] === undefined) missing(['properties'], field)
    }
    const inputFormat = properties.inputFormat === null ? undefined : properties.inputFormat
    if (!inputFormat) {
      missing(['properties'], 'inputFormat')
    } else {
      for (const field of [
        'supportsText',
        'supportsImage',
        'supportsVideo',
        'supportsAudio',
        'supportsPdf',
      ] as const) {
        if (inputFormat[field] === undefined) missing(['properties', 'inputFormat'], field)
      }
    }
    const outputFormat = properties.outputFormat === null ? undefined : properties.outputFormat
    if (!outputFormat) {
      missing(['properties'], 'outputFormat')
    } else if (outputFormat.supportsText === undefined) {
      missing(['properties', 'outputFormat'], 'supportsText')
    }
  }
  const optionSpecs = config.optionSpecs ?? undefined
  if (!optionSpecs) {
    missing([], 'optionSpecs')
  } else {
    const reasoning = optionSpecs.reasoningLevel === null ? undefined : optionSpecs.reasoningLevel
    if (!reasoning) {
      missing(['optionSpecs'], 'reasoningLevel')
    } else {
      if (!reasoning.values || reasoning.values.length === 0) {
        missing(['optionSpecs', 'reasoningLevel'], 'values')
      }
      if (!reasoning.map) missing(['optionSpecs', 'reasoningLevel'], 'map')
    }
    const maxOutput = optionSpecs.maxOutputTokens === null ? undefined : optionSpecs.maxOutputTokens
    if (!maxOutput) {
      missing(['optionSpecs'], 'maxOutputTokens')
    } else {
      if (maxOutput.max === undefined) missing(['optionSpecs', 'maxOutputTokens'], 'max')
      if (!maxOutput.map) missing(['optionSpecs', 'maxOutputTokens'], 'map')
    }
  }
  return issues
}
