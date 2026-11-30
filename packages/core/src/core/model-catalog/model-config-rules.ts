import type { CatalogRule, ModelConfigData } from './types'
import { overlayModelConfigData } from './config-overlay'

/**
 * 规则合成（计划 §2.2，移植自 ZCode ModelConfigRules.resolve 的语义）。
 *
 * 给定模型身份（模板 ID、模型 ID、接口类型、服务地址），按快照里的固定顺序
 * 逐条匹配并叠加：① 模型 → ② 模型 × 接口类型 → ③ 模型 × 接口类型 × 服务地址
 * → ④ 模板 × 模型 → ⑤ NovAI 补充规则（已按该顺序在 catalog.ts 里排好）。
 * 「账号供应商 × 模型」一类规则没有 NovAI 身份，不进快照、不评估。
 */
export interface ResolveModelIdentityInput {
  readonly templateId?: string | null
  readonly modelId: string
  /** ZCode 目录的接口类型（openai-chat-completions / openai-responses / anthropic-messages / gemini）。 */
  readonly apiType?: string | null
  readonly baseUrl?: string | null
}

export function resolveRecommendedConfig(
  rules: readonly CatalogRule[],
  input: ResolveModelIdentityInput,
): ModelConfigData {
  let result: ModelConfigData = {}
  const baseUrl = input.baseUrl == null ? undefined : normalizeBaseUrlForRuleMatch(input.baseUrl)
  for (const rule of rules) {
    if (rule.layer === 'template-model') {
      if (rule.templateId === input.templateId && rule.modelId === input.modelId) {
        result = overlayModelConfigData(result, rule.config)
      }
      continue
    }
    // 模型名不分大小写；接口类型与服务地址区分大小写。
    if (!matchesRule(rule.modelMatch, input.modelId, true)) continue
    if (rule.layer === 'model-api' || rule.layer === 'provider-site') {
      if (rule.apiTypeMatch !== undefined) {
        if (input.apiType == null || !matchesRule(rule.apiTypeMatch, input.apiType)) continue
      }
    }
    if (rule.layer === 'provider-site') {
      if (baseUrl === undefined || !matchesRule(rule.baseUrlMatch, baseUrl)) continue
    }
    result = overlayModelConfigData(result, rule.config)
  }
  return result
}

/** 模式按 ^(?:pattern)$ 整体匹配；ignoreCase 只用于模型名（ZCode 同款语义）。 */
export function matchesRule(pattern: string, value: string, ignoreCase = false): boolean {
  return new RegExp(`^(?:${pattern})$`, ignoreCase ? 'i' : undefined).test(value)
}

/**
 * 服务地址先归一化再参与匹配：去尾部斜杠、去默认端口（URL 序列化自带）、保留 path/query。
 * 移植自 ZCode normalizeBaseURLForRuleMatch；解析失败返回 undefined，该规则跳过站点匹配。
 */
export function normalizeBaseUrlForRuleMatch(value: string): string | undefined {
  try {
    const parsed = new URL(value)
    const suffix = `${parsed.search}${parsed.hash}`
    const serialized = parsed.toString()
    const endpoint = suffix.length === 0 ? serialized : serialized.slice(0, -suffix.length)
    return `${endpoint.replace(/\/+$/, '')}${suffix}`
  } catch {
    return undefined
  }
}
