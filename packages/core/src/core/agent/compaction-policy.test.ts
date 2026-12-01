import { describe, expect, it } from 'vitest'
import {
  computeAuxMaxOutput,
  computeCompactionThreshold,
  computeMainMaxOutput,
} from './compaction-policy'
import type { ModelConfigData } from '../model-catalog/types'

const config = (contextWindow: number, maxOutput?: number): ModelConfigData => ({
  properties: { contextWindow },
  optionSpecs: {
    reasoningLevel: { values: ['disabled', 'enabled'], map: '{}' },
    maxOutputTokens: { max: maxOutput ?? 128000, map: '{}' },
  },
})

describe('压缩阈值（A6，D18 照搬 ZCode 常量）', () => {
  it('窗口 1,000,000 → 阈值 966,000（有效窗口 = 1000000 − min(384000, 21000) = 979000；再减 13000）', () => {
    expect(computeCompactionThreshold(config(1000000, 384000))).toBe(966000)
  })

  it('手动窗口 64,000（最大输出未覆盖，回退缺省 32000）→ 阈值 30,000', () => {
    // 64000 − min(32000, 21000) − 13000 = 30000
    expect(computeCompactionThreshold(config(64000))).toBe(30000)
  })

  it('小窗口触发下限保护（阈值钳到 ≥ 1000）', () => {
    // 15000 − 21000 − 13000 为负 → 钳 1000
    expect(computeCompactionThreshold(config(15000, 128000))).toBe(1000)
  })
})

describe('主调用最大输出预检上限（§5.2 / D17）', () => {
  it('min(模型上限, 窗口 − 估算用量 − 1000)', () => {
    expect(computeMainMaxOutput(config(1000000, 384000), 500000)).toBe(384000)
    expect(computeMainMaxOutput(config(100000, 128000), 50000)).toBe(49000)
    // 用量逼近窗口：钳到下限 1000
    expect(computeMainMaxOutput(config(100000, 128000), 99000)).toBe(1000)
  })
})

describe('辅助调用最大输出（§5.2）', () => {
  it('min(调用方需求, 模型上限)，下限 1000', () => {
    expect(computeAuxMaxOutput(config(1000000, 384000), 8192)).toBe(8192)
    expect(computeAuxMaxOutput(config(100000, 4096), 8192)).toBe(4096)
    expect(computeAuxMaxOutput(config(100000, 128000), 100)).toBe(1000)
  })
})
