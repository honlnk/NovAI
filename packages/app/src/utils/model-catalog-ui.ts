/** 模型页签的展示辅助（多模型接入 W2）。 */

/** 上下文窗口徽标文案：1,000,000 → 1M；200,000 → 200K；不足千位原样。 */
export function formatContextWindow(value: number | undefined): string {
  if (value === undefined) return '—'
  if (value >= 1_000_000) {
    const millions = value / 1_000_000
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`
  }
  if (value >= 1000) {
    const thousands = value / 1000
    return `${Number.isInteger(thousands) ? thousands : thousands.toFixed(1)}K`
  }
  return String(value)
}

/** 供应商文字徽标字符（D13：名称首字）。 */
export function providerBadgeChar(name: string): string {
  return name.trim().charAt(0) || '自'
}

/** 「自定义供应商 N」命名：N 取最小的不与现有名称冲突的正整数（「自定义供应商」本身视为 1）。 */
export function nextCustomProviderName(existingNames: readonly string[]): string {
  const taken = new Set(existingNames)
  if (!taken.has('自定义供应商')) return '自定义供应商'
  let index = 2
  while (taken.has(`自定义供应商 ${index}`)) index += 1
  return `自定义供应商 ${index}`
}

/** 供应商 ID 生成：模板创建取模板 ID（重名追加序号），自定义供应商随机串，均保证不与现有冲突。 */
export function nextProviderId(base: string, existingIds: readonly string[]): string {
  const taken = new Set(existingIds)
  if (!taken.has(base)) return base
  let index = 2
  while (taken.has(`${base}-${index}`)) index += 1
  return `${base}-${index}`
}

/** 自定义供应商的随机 ID（与 core normalize 的 createProviderId 同款形态）。 */
export function randomCustomProviderId(existingIds: readonly string[]): string {
  const taken = new Set(existingIds)
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const candidate = `custom-${Math.random().toString(36).slice(2, 8)}`
    if (!taken.has(candidate)) return candidate
  }
  return `custom-${Date.now().toString(36)}`
}
