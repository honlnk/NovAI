import type { ModelConfigData } from './types'

/**
 * 叠加语义（计划 §2.2，移植自 ZCode ConfigOverlay）：
 * 后层写了的字段覆盖，没写的保留；写了 null 表示清空；对象递归叠加。
 *
 * 目录数据是纯 JSON，用同一个深合并函数表达 ZCode 逐类封装的 overlay：
 * - next 缺字段 → 继承 base；
 * - next 写 null → 结果为 null（清空）；
 * - 两边都是普通对象 → 递归合并；
 * - 其余（布尔、数字、字符串、数组）→ 整体替换。
 */
export function overlayJsonData<T>(base: T | undefined, next: T | undefined): T | undefined {
  if (next === undefined) return base
  if (next === null || base === null || base === undefined) return next
  if (isPlainJsonObject(base) && isPlainJsonObject(next)) {
    const result: Record<string, unknown> = { ...base }
    for (const [key, nextValue] of Object.entries(next)) {
      result[key] = overlayJsonData(
        (base as Record<string, unknown>)[key],
        nextValue,
      )
    }
    return result as T
  }
  return next
}

/** 目录解析结果叠加该模型的手动配置（稀疏覆盖），得出生效配置（计划 §5.1）。 */
export function overlayModelConfigData(
  base: ModelConfigData | undefined,
  next: ModelConfigData | undefined,
): ModelConfigData {
  return (overlayJsonData(base ?? {}, next ?? {}) ?? {}) as ModelConfigData
}

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
