/**
 * 思考档位中文文案（多模型接入计划 §2.6，照搬 ZCode 的档位名映射）：
 * 关闭类值统一显示「关闭」，开启类显示「开启」，表内命名档按映射，表外值原样显示。
 * 输入框模型菜单滑杆（W3）与设置页要素管理档位选择（W2）共用这一份。
 */
const CLOSED_LEVEL_VALUES = new Set(['disabled', 'false', 'no', 'none', 'nothink', 'no-think', 'no_think', 'off'])
const OPEN_LEVEL_VALUES = new Set(['enable', 'enabled', 'on', 'true'])

const NAMED_LEVEL_LABELS: Record<string, string> = {
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  'extra-high': '极高',
  extra_high: '极高',
  xhigh: '极高',
  max: '最高',
  ultra: '极致',
}

/** 档位显示名；未知值原样显示（供应商自定义档位名）。 */
export function reasoningLevelLabel(level: string): string {
  const key = level.trim().toLowerCase()
  if (CLOSED_LEVEL_VALUES.has(key)) return '关闭'
  if (OPEN_LEVEL_VALUES.has(key)) return '开启'
  return NAMED_LEVEL_LABELS[key] ?? level
}
