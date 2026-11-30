import type { ModelConfigData } from '../model-catalog/types'

/**
 * 压缩策略常量与换算（多模型接入计划 §5.3 / D18，照搬 ZCode）：
 *
 * - 有效窗口 = 窗口 − min(最大输出（缺省 32000）, 21000)：输出预留封顶 21000；
 * - 触发阈值 = 有效窗口 − 13000；
 * - 主调用最大输出 = min(模型上限, 窗口 − 当前估算用量 − 1000)：防输出把窗口顶爆；
 * - 辅助调用最大输出 = min(调用方给定值, 模型上限)。
 *
 * 以窗口 1,000,000、最大输出 384000 计：有效窗口 979,000，触发阈值 966,000。
 */

/** 输出预留封顶：窗口减去它得到有效窗口（再大的最大输出也不再多预留）。 */
export const COMPACTION_OUTPUT_RESERVE_CAP = 21000

/** 最大输出缺省值：目录没写上限时的兜底（ZCode 同款）。 */
export const FALLBACK_MAX_OUTPUT_TOKENS = 32000

/** 触发阈值与有效窗口的固定余量。 */
export const COMPACTION_THRESHOLD_MARGIN = 13000

/** 主调用最大输出的窗口余量。 */
export const REQUEST_OUTPUT_HEADROOM = 1000

/** 模型最大输出上限：生效配置缺省时回退 32000。 */
export function modelMaxOutputTokens(config: ModelConfigData): number {
  return config.optionSpecs?.maxOutputTokens?.max ?? FALLBACK_MAX_OUTPUT_TOKENS
}

/** 模型上下文窗口；生效配置缺省时回退兜底窗口（与目录兜底一致）。 */
export function modelContextWindow(config: ModelConfigData): number {
  return config.properties?.contextWindow ?? 1000000
}

/** 自动压缩触发阈值 = 窗口 − min(最大输出, 21000) − 13000。 */
export function computeCompactionThreshold(config: ModelConfigData): number {
  const reserve = Math.min(modelMaxOutputTokens(config), COMPACTION_OUTPUT_RESERVE_CAP)
  const threshold = modelContextWindow(config) - reserve - COMPACTION_THRESHOLD_MARGIN
  return Math.max(threshold, 1000)
}

/** 主调用最大输出 = min(模型上限, 窗口 − 当前估算用量 − 1000)，下限钳到 1000。 */
export function computeMainMaxOutput(config: ModelConfigData, pressureTokens: number): number {
  const window = modelContextWindow(config)
  const byWindow = window - pressureTokens - REQUEST_OUTPUT_HEADROOM
  return Math.max(Math.min(modelMaxOutputTokens(config), byWindow), 1000)
}

/** 辅助调用最大输出 = min(调用方给定值, 模型上限)，下限钳到 1000。 */
export function computeAuxMaxOutput(config: ModelConfigData, requested: number): number {
  return Math.max(Math.min(requested, modelMaxOutputTokens(config)), 1000)
}
