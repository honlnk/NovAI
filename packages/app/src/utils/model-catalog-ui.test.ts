import { describe, expect, it } from 'vitest'

import {
  formatContextWindow,
  nextCustomProviderName,
  nextProviderId,
  providerBadgeChar,
  randomCustomProviderId,
} from './model-catalog-ui'
import { reasoningLevelLabel } from '../constants/reasoning-levels'

describe('formatContextWindow（窗口徽标）', () => {
  it('百万窗口显示 M、千位显示 K、其余原样；缺省为 —', () => {
    expect(formatContextWindow(1_000_000)).toBe('1M')
    expect(formatContextWindow(1_050_000)).toBe('1.1M')
    expect(formatContextWindow(200_000)).toBe('200K')
    expect(formatContextWindow(384_000)).toBe('384K')
    expect(formatContextWindow(8000)).toBe('8K')
    expect(formatContextWindow(512)).toBe('512')
    expect(formatContextWindow(undefined)).toBe('—')
  })
})

describe('providerBadgeChar / 命名与 ID 生成', () => {
  it('徽标取名称首字', () => {
    expect(providerBadgeChar('DeepSeek')).toBe('D')
    expect(providerBadgeChar(' 自定义供应商 2 ')).toBe('自')
    expect(providerBadgeChar('  ')).toBe('自')
  })

  it('自定义供应商命名取最小不冲突序号', () => {
    expect(nextCustomProviderName([])).toBe('自定义供应商')
    expect(nextCustomProviderName(['自定义供应商'])).toBe('自定义供应商 2')
    expect(nextCustomProviderName(['自定义供应商', '自定义供应商 2'])).toBe('自定义供应商 3')
  })

  it('模板 ID 重名追加序号；自定义供应商 ID 随机且不冲突', () => {
    expect(nextProviderId('deepseek', [])).toBe('deepseek')
    expect(nextProviderId('deepseek', ['deepseek'])).toBe('deepseek-2')
    expect(nextProviderId('deepseek', ['deepseek', 'deepseek-2'])).toBe('deepseek-3')
    const id = randomCustomProviderId(['custom-abc123'])
    expect(id).not.toBe('custom-abc123')
    expect(id.startsWith('custom-')).toBe(true)
  })
})

describe('reasoningLevelLabel（档位中文文案，§2.6 照搬 ZCode）', () => {
  it('关闭类值统一「关闭」，开启类「开启」', () => {
    for (const value of ['disabled', 'off', 'none', 'false', 'no', 'no-think', 'DISABLED']) {
      expect(reasoningLevelLabel(value)).toBe('关闭')
    }
    for (const value of ['enabled', 'on', 'true', 'enable']) {
      expect(reasoningLevelLabel(value)).toBe('开启')
    }
  })

  it('命名档按映射，未知值原样显示', () => {
    expect(reasoningLevelLabel('minimal')).toBe('极低')
    expect(reasoningLevelLabel('low')).toBe('低')
    expect(reasoningLevelLabel('medium')).toBe('中')
    expect(reasoningLevelLabel('high')).toBe('高')
    expect(reasoningLevelLabel('xhigh')).toBe('极高')
    expect(reasoningLevelLabel('extra-high')).toBe('极高')
    expect(reasoningLevelLabel('max')).toBe('最高')
    expect(reasoningLevelLabel('ultra')).toBe('极致')
    expect(reasoningLevelLabel('custom-tier')).toBe('custom-tier')
  })
})
