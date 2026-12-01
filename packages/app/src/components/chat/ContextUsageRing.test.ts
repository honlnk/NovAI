// @vitest-environment happy-dom
/**
 * 上下文用量环挂载测试（多模型接入 W3，§2.6/§5.4/D15）：
 * 环只在选了模型（有窗口）时渲染；显示值口径 = 上报值优先、估算兜底（带「估算」标记）；
 * 悬停卡片含标题、`已用/总量 (占比%)`、分段进度与来源图例；缓存命中率 ≥78% 才显示；
 * 卡片开关按指针类型分流（触屏仿真体检抓过：tap 的 pointerenter 开卡、同一次点按的 click 又关卡）。
 */
import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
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

describe('卡片开关按指针类型分流', () => {
  const cardExists = (wrapper: ReturnType<typeof mountRing>) => wrapper.find('[data-testid="context-usage-card"]').exists()
  const pointer = (el: Element, type: string, pointerType: string) =>
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType }))

  it('触屏触点（触屏仿真体检抓过）：环按钮 44×44；窄屏下根节点 static，卡片挂到输入区外壳铺满一行', () => {
    const wrapper = mountRing(usageFixture(), 1_000_000)
    const root = wrapper.find('[data-testid="context-usage-ring"]').element
    expect(root.classList.contains('max-sm:static')).toBe(true)
    const button = wrapper.find('button').element
    for (const cls of ['pointer-coarse:h-11', 'pointer-coarse:w-11']) {
      expect(button.classList.contains(cls)).toBe(true)
    }
  })

  it('鼠标：enter 开、leave 关', async () => {
    const wrapper = mountRing(usageFixture(), 1_000_000)
    const root = wrapper.find('[data-testid="context-usage-ring"]').element
    pointer(root, 'pointerenter', 'mouse')
    await nextTick()
    expect(cardExists(wrapper)).toBe(true)
    pointer(root, 'pointerleave', 'mouse')
    await nextTick()
    expect(cardExists(wrapper)).toBe(false)
  })

  it('触屏点按：enter 不开卡（否则同一次点按的 click 会把它切回关闭），click 开、再点关卡、离开不关卡', async () => {
    const wrapper = mountRing(usageFixture(), 1_000_000)
    const root = wrapper.find('[data-testid="context-usage-ring"]').element
    const button = wrapper.find('button')
    // 真机事件次序：pointerenter → pointerdown → pointerup → click
    pointer(root, 'pointerenter', 'touch')
    await nextTick()
    expect(cardExists(wrapper)).toBe(false)
    button.trigger('click')
    await nextTick()
    expect(cardExists(wrapper)).toBe(true)
    expect(button.attributes('aria-expanded')).toBe('true')
    pointer(root, 'pointerleave', 'touch')
    await nextTick()
    expect(cardExists(wrapper)).toBe(true)
    button.trigger('click')
    await nextTick()
    expect(cardExists(wrapper)).toBe(false)
    expect(button.attributes('aria-expanded')).toBe('false')
  })

  it('触控笔同触屏：靠点按开关', async () => {
    const wrapper = mountRing(usageFixture(), 1_000_000)
    const root = wrapper.find('[data-testid="context-usage-ring"]').element
    pointer(root, 'pointerenter', 'pen')
    await nextTick()
    expect(cardExists(wrapper)).toBe(false)
    wrapper.find('button').trigger('click')
    await nextTick()
    expect(cardExists(wrapper)).toBe(true)
  })

  it('点组件外部关闭', async () => {
    const wrapper = mountRing(usageFixture(), 1_000_000)
    wrapper.find('button').trigger('click')
    await nextTick()
    expect(cardExists(wrapper)).toBe(true)
    pointer(document.body, 'pointerdown', 'touch')
    await nextTick()
    expect(cardExists(wrapper)).toBe(false)
  })
})
