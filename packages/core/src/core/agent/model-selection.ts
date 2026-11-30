import { compileModelOptionMaps, type CompiledModelOptionMaps } from '../model-catalog/option-map'
import { novaiApiTypeToCatalogType } from '../model-catalog/api-type'
import { overlayModelConfigData } from '../model-catalog/config-overlay'
import { resolveRecommendedConfig } from '../model-catalog/model-config-rules'
import { modelCatalog } from '../model-catalog/catalog'
import type { CatalogIssue, ModelConfigData } from '../model-catalog/types'
import type { ModelProtocol, ModelUsage } from '../../types/ai'
import type { ModelSelection, ProjectConfig, ProviderConfig, ProviderModelEntry } from '../../types/project'

/**
 * 选择解析（多模型接入计划 §5.2 第 1 步）：selection → 供应商（已启用、Key 非空）
 * → 模型（已启用）→ 生效配置。任何一环缺失都返回 null，调用方统一报
 * 「请先在设置的「模型」页签添加供应商和模型」。
 */

export const MODEL_SELECTION_MISSING_MESSAGE = '请先在设置的「模型」页签添加供应商和模型'

export type ResolvedModelSelection = {
  readonly provider: ProviderConfig
  readonly modelId: string
  /** 请求档位：覆盖档或 selection 档，缺省取模型档位列表第一档（D8 默认关闭）。 */
  readonly reasoningLevel: string
  /** 生效配置 = 目录解析结果叠加该模型手动配置。 */
  readonly effective: ModelConfigData
  /** 生效配置的完整性问题；非空时该模型不可执行。 */
  readonly issues: readonly CatalogIssue[]
}

/** 生效配置可执行：完整性问题为空（含完整档位表与两个映射）。 */
export function isSelectionExecutable(selection: ResolvedModelSelection): boolean {
  return selection.issues.length === 0
}

/** 解析主模型选择；config 未配置任何可用模型时返回 null。 */
export function resolveModelSelection(config: ProjectConfig): ResolvedModelSelection | null {
  return resolveSelection(config, config.models.selection ?? undefined)
}

/**
 * 按引用解析（主 selection 或要素管理员覆盖共用）：override 为空返回 null。
 * 引用指向已停用/缺失的供应商或模型时按缺失处理（返回 null）。
 */
export function resolveSelection(
  config: ProjectConfig,
  override?: ModelSelection | null,
): ResolvedModelSelection | null {
  if (!override) {
    return null
  }
  const provider = config.models.providers.find((candidate) => candidate.providerId === override.providerId)
  if (!provider || !provider.enabled || !provider.apiKey.trim()) {
    return null
  }
  const entry = provider.models.find((candidate) => candidate.modelId === override.modelId)
  if (!entry || !entry.enabled) {
    return null
  }
  const effective = resolveProviderModelEffectiveConfig(provider, entry)
  const reasoningLevel =
    override.reasoningLevel && effective.optionSpecs?.reasoningLevel?.values?.includes(override.reasoningLevel)
      ? override.reasoningLevel
      : effective.optionSpecs?.reasoningLevel?.values?.[0]
  if (!effective.optionSpecs?.reasoningLevel?.values?.length || reasoningLevel === undefined) {
    // 档位表缺失视为配置不完整；问题列表由完整性检查给出细节
    return {
      provider,
      modelId: entry.modelId,
      reasoningLevel: '',
      effective,
      issues: [
        ...(override.reasoningLevel && !effective.optionSpecs?.reasoningLevel?.values?.includes(override.reasoningLevel)
          ? [{
              code: 'invalid-option-spec' as const,
              path: ['optionSpecs', 'reasoningLevel', 'values'],
              message: `档位 ${override.reasoningLevel} 不在该模型的档位列表中`,
            }]
          : [{
              code: 'required-field-missing' as const,
              path: ['optionSpecs', 'reasoningLevel', 'values'],
              message: '缺少必填配置 optionSpecs.reasoningLevel.values',
            }]),
      ],
    }
  }
  return {
    provider,
    modelId: entry.modelId,
    reasoningLevel,
    effective,
    issues: validateEffectiveComplete(effective),
  }
}

/**
 * 供应商内解析模型生效配置：目录规则链（模板 ID + 模型 ID + 接口类型 + 服务地址）
 * 叠加该模型的手动配置。手动完整模式（智能配置关）的 config 即完整覆盖层。
 */
export function resolveProviderModelEffectiveConfig(
  provider: ProviderConfig,
  entry: ProviderModelEntry,
): ModelConfigData {
  const recommended = entry.useRecommendedConfig
    ? resolveRecommendedConfig(modelCatalog.rules, {
        templateId: provider.templateId ?? null,
        modelId: entry.modelId,
        // NovAI 协议名 → 目录接口类型（D6），规则匹配始终用目录类型
        apiType: novaiApiTypeToCatalogType(provider.api.type),
        baseUrl: provider.api.baseUrl,
      })
    : {}
  const manual = manualConfigToOverride(entry.config)
  // 手动完整模式：条目级 enabled 就是生效配置的 enabled（目录启停不参与）
  if (!entry.useRecommendedConfig && manual.enabled === undefined) {
    manual.enabled = entry.enabled
  }
  return overlayModelConfigData(recommended, manual)
}

/** 扁平手动字段 → 生效配置形状的稀疏覆盖（§5.1 可写字段一一对应）。 */
function manualConfigToOverride(config: ProviderModelEntry['config']): ModelConfigData {
  return {
    ...(config.enabled !== undefined ? { enabled: config.enabled } : {}),
    ...(config.contextWindow !== undefined || config.inputFormat
      ? {
          properties: {
            ...(config.contextWindow !== undefined ? { contextWindow: config.contextWindow } : {}),
            ...(config.inputFormat ? { inputFormat: { ...config.inputFormat } } : {}),
          },
        }
      : {}),
    ...(config.reasoningLevel || config.maxOutputTokens
      ? {
          optionSpecs: {
            ...(config.reasoningLevel ? { reasoningLevel: { ...config.reasoningLevel } } : {}),
            ...(config.maxOutputTokens ? { maxOutputTokens: { ...config.maxOutputTokens } } : {}),
          },
        }
      : {}),
  }
}

/**
 * 生效配置的执行完整性检查：只拦请求装配与压缩策略真正消费的字段（启用、窗口、
 * 档位表与两个映射）。能力位等展示类字段的全量完整性由 model-catalog-service
 * 的视图检查负责，不在执行路径上拦。
 */
function validateEffectiveComplete(config: ModelConfigData): readonly CatalogIssue[] {
  const issues: string[] = []
  if (config.enabled === undefined) issues.push('enabled')
  if (config.properties?.contextWindow === undefined) issues.push('properties.contextWindow')
  const reasoning = config.optionSpecs?.reasoningLevel ?? undefined
  if (!reasoning?.values?.length) issues.push('optionSpecs.reasoningLevel.values')
  if (!reasoning?.map) issues.push('optionSpecs.reasoningLevel.map')
  const maxOutput = config.optionSpecs?.maxOutputTokens ?? undefined
  if (maxOutput?.max === undefined) issues.push('optionSpecs.maxOutputTokens.max')
  if (!maxOutput?.map) issues.push('optionSpecs.maxOutputTokens.map')
  return issues.map((path) => ({
    code: 'required-field-missing' as const,
    path: path.split('.'),
    message: `生效配置缺少必填项 ${path}`,
  }))
}

/**
 * 一次模型调用的请求选项：两个映射表达式按模型编译一次（§5.2 第 2 步），
 * 每个请求绑定本轮的档位与最大输出。
 */
export type ModelRequestOptions = {
  readonly applyOptionMaps: (
    body: Record<string, unknown>,
    values: { reasoningLevel: string; maxOutputTokens: number },
  ) => Record<string, unknown>
  readonly reasoningLevel: string
  readonly maxOutputTokens: number
}

/** 编译生效配置的两个映射表达式；映射缺失时抛错（完整性检查应当先行拦截）。 */
export function buildModelRequestOptions(
  selection: ResolvedModelSelection,
  values: { reasoningLevel: string; maxOutputTokens: number },
): ModelRequestOptions {
  const specs = selection.effective.optionSpecs
  if (!specs?.reasoningLevel?.map || !specs?.maxOutputTokens?.map) {
    throw new Error(MODEL_SELECTION_MISSING_MESSAGE)
  }
  const compiled = compileModelOptionMaps({
    reasoningLevel: { map: specs.reasoningLevel.map },
    maxOutputTokens: { map: specs.maxOutputTokens.map },
  })
  // 适配器的请求体是宽松 Record（线格式各异），这里做一次边界收窄
  return {
    applyOptionMaps: (body, optionValues) =>
      compiled.apply(
        body as Parameters<CompiledModelOptionMaps['apply']>[0],
        optionValues,
      ) as Record<string, unknown>,
    reasoningLevel: values.reasoningLevel,
    maxOutputTokens: values.maxOutputTokens,
  }
}

/** 辅助请求（压缩摘要等）档位固定取第一档（D8）。 */
export function firstReasoningLevel(selection: ResolvedModelSelection): string {
  return selection.effective.optionSpecs?.reasoningLevel?.values?.[0] ?? ''
}

/** 从选择读 NovAI 协议名（供应商 api.type）。 */
export function selectionProtocol(selection: ResolvedModelSelection): ModelProtocol {
  return selection.provider.api.type
}

/** 请求档位 → 旧四档枚举（off/low/high/max），只用于兼容投影写回 v1 语义的界面字段。 */
export function reasoningLevelToLegacyEffort(level: string): 'off' | 'low' | 'high' | 'max' {
  if (level === 'disabled' || level === 'none' || level === 'off') return 'off'
  if (level === 'low') return 'low'
  if (level === 'high') return 'high'
  if (level === 'max' || level === 'xhigh') return 'max'
  return 'off'
}

/** 已用 Token = 输入 + 输出（§5.4）。 */
export function usageTotalTokens(usage: ModelUsage): number {
  return usage.inputTokens + usage.outputTokens
}
