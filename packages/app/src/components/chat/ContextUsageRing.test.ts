// @vitest-environment happy-dom
/**
 * 上下文用量环挂载测试（多模型接入 W3，§2.6/§5.4/D15）：
 * 环只在选了模型（有窗口）时渲染；显示值口径 = 上报值优先、估算兜底（带「估算」标记）；
 * 悬停卡片含标题、`已用/总量 (占比%)`、分段进度与来源图例；缓存命中率 ≥78% 才显示。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import type { ChatSessionViewContextUsage } from '@novai/core/services/types'
import ContextUsageRing from './ContextUsageRing.vue'

function usageFixture(overrides: Partial<ChatSessionViewContextUsage> = {}): ChatSessionViewContextUsage {
  return {
    inputTokens: 8000,
    outputTokens: 2000,
    reportedTokens: 10000,
    estimatedTokens: 9000,
    modelId: 'deepseek-flash',
    timestamp: Date.now(),
    breakdown: { systemTokens: 2000, toolsTokens: 3000, messagesTokens: 5000 },
    ...overrides,
  }
}

function mountRing(usage: ChatSessionViewContextUsage | null, contextWindow: number | undefined) {
  return mount(ContextUsageRing, { props: { usage, contextWindow } })
}

describe('渲染条件', () => {
  it('未选择模型（无窗口）不渲染', () => {
    const wrapper = mountRing(usageFixture(), undefined)
    expect(wrapper.find('[data-testid="context-usage-ring"]').exists()).toBe(false)
  })

  it('选了模型即渲染（从未上报也渲染空环）', () => {
    const wrapper = mountRing(null, 1_000_000)
    expect(wrapper.find('[data-testid="context-usage-ring"]').exists()).toBe(true)
  })
})

describe('触发器与悬停卡片', () => {
  it('悬停提示带已用与总量（上报值口径）', () => {
    const wrapper = mountRing(usageFixture(), 1_000_000)
    expect(wrapper.find('button').attributes('title')).toBe('上下文已用 10K / 总量 1M')
  })

  it('点击打开卡片：标题、占比、三段来源图例', async () => {
    const wrapper = mountRing(usageFixture(), 1_000_000)
    await wrapper.find('button').trigger('click')
    const card = wrapper.find('[data-testid="context-usage-card"]')
    expect(card.exists()).toBe(true)
    expect(card.text()).toContain('上下文容量')
    expect(card.text()).toContain('10K / 1M (1%)')
    expect(card.text()).toContain('系统提示词')
    expect(card.text()).toContain('工具定义')
    expect(card.text()).toContain('消息历史')
    // 分段宽度按分解比例（2:3:5）
    const bar = card.find('.h-2 > span')
    expect(bar.attributes('style')).toContain('width: 20%')
    // 无上报缓存数据 → 不显示命中率行
    expect(card.text()).not.toContain('平均缓存命中率')
  })

  it('无上报值时回退估算并显示「估算」标记', async () => {
    const usage = usageFixture({ reportedTokens: 0, estimatedTokens: 240_000, inputTokens: 0, outputTokens: 0, breakdown: { systemTokens: 4000, toolsTokens: 6000, messagesTokens: 10_000 } })
    const wrapper = mountRing(usage, 1_000_000)
    await wrapper.find('button').trigger('click')
    const card = wrapper.find('[data-testid="context-usage-card"]')
    expect(card.text()).toContain('240K / 1M (24%)')
    expect(card.text()).toContain('估算')
  })

  it('缓存命中率 ≥78% 才显示（§5.4 阈值）', async () => {
    const hit = usageFixture({ cachedTokens: 7800 })
    const wrapper = mountRing(hit, 1_000_000)
    await wrapper.find('button').trigger('click')
    expect(wrapper.find('[data-testid="context-usage-card"]').text()).toContain('平均缓存命中率')

    const miss = usageFixture({ cachedTokens: 3000 })
    const wrapper2 = mountRing(miss, 1_000_000)
    await wrapper2.find('button').trigger('click')
    expect(wrapper2.find('[data-testid="context-usage-card"]').text()).not.toContain('平均缓存命中率')
  })

  it('旧快照无分解数据：卡片退化为单段图例，不报错', async () => {
    const usage = usageFixture({ breakdown: undefined })
    const wrapper = mountRing(usage, 1_000_000)
    await wrapper.find('button').trigger('click')
    const card = wrapper.find('[data-testid="context-usage-card"]')
    expect(card.text()).toContain('消息历史')
    expect(card.text()).not.toContain('系统提示词')
  })
})
