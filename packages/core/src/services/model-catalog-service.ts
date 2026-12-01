import { modelCatalog } from '../core/model-catalog/catalog'
import { resolveRecommendedConfig } from '../core/model-catalog/model-config-rules'
import { overlayModelConfigData } from '../core/model-catalog/config-overlay'
import type { CatalogIssue, ModelConfigData } from '../core/model-catalog/types'

/** 目录数据契约透出（设置页弹窗占位与徽标读取生效配置字段时使用）。 */
export type { CatalogIssue, ModelConfigData }

/**
 * 模型目录服务（计划 §5.5）：对界面暴露两个纯函数——列出供应商模板、按模型身份
 * 解析配置。规则解析只发生在 core；界面拿到的每个模型都带算好的生效配置。
 */

import { catalogTypeToNovaiApiType, novaiApiTypeToCatalogType, type NovaiApiType } from '../core/model-catalog/api-type'

export type { NovaiApiType }
export { isNovaiApiType } from '../core/model-catalog/api-type'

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
    apiType: novaiApiTypeToCatalogType(input.apiType),
    baseUrl: input.baseUrl,
  })
  const effective = overlayModelConfigData(recommended, input.personalConfig ?? undefined)
  return {
    recommended,
    effective,
    issues: validateComplete(effective),
  }
}

/**
 * 「已匹配到智能配置」判定（ZCode 弹窗绿条同款语义）：该模型身份在目录里有专属规则，
 * 而非只落到兜底规则。做法：用同一接口类型与服务地址、一个必然无匹配的模型 ID 解析
 * 纯兜底基线，两边推荐配置不等即说明有专属规则命中（含模板 × 模型规则）。
 */
export function isRecommendedFromCatalog(input: Omit<ResolveModelConfigInput, 'modelId' | 'personalConfig'> & {
  modelId: string
}): boolean {
  const toIdentity = (modelId: string) => ({
    templateId: input.templateId ?? null,
    modelId,
    apiType: novaiApiTypeToCatalogType(input.apiType),
    baseUrl: input.baseUrl,
  })
  const recommended = resolveRecommendedConfig(modelCatalog.rules, toIdentity(input.modelId))
  const baseline = resolveRecommendedConfig(modelCatalog.rules, toIdentity('\u0000no-such-model'))
  return !modelConfigDataEquals(recommended, baseline)
}

/** 生效配置的浅结构深比较（目录配置是纯 JSON 数据；键顺序无关）。 */
function modelConfigDataEquals(a: ModelConfigData, b: ModelConfigData): boolean {
  return jsonValueEquals(a as unknown, b as unknown)
}

function jsonValueEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => jsonValueEquals(item, b[index]))
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const aRecord = a as Record<string, unknown>
    const bRecord = b as Record<string, unknown>
    const aKeys = Object.keys(aRecord)
    const bKeys = Object.keys(bRecord)
    return aKeys.length === bKeys.length && aKeys.every((key) => jsonValueEquals(aRecord[key], bRecord[key]))
  }
  return false
}

function catalogTypeToNovai(catalogType: string): NovaiApiType {
  return catalogTypeToNovaiApiType(catalogType)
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
