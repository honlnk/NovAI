// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { h, nextTick, ref } from 'vue'
import type { VueWrapper } from '@vue/test-utils'
import { mount } from '@vue/test-utils'

import { BOTTOM_TOLERANCE_PX, isScrolledToBottom, useChatFollow } from './useChatFollow'

/**
 * 消息列表的跟随判定（《移动端 UI 适配优化计划》施工日志「v2.1.4 发布与正式站真机验证」
 * 新发现第 1、7 项）：像素比为 3 的屏幕上列表真正贴底时会算出「距底 0.33px」，按不大于 0
 * 死卡会被判成未跟随；对话面板从看板页切回来是全新挂载，滚动位停在顶部而状态是跟随中。
 */
describe('isScrolledToBottom', () => {
  /** vivo 真机（像素比 3）实测：列表真正到底时的三个数 */
  const PHONE_AT_BOTTOM = { scrollHeight: 3678, scrollTop: 3248.667, clientHeight: 429 }

  it('真机贴底数值（距底 0.333）算贴底', () => {
    expect(isScrolledToBottom(PHONE_AT_BOTTOM)).toBe(true)
  })

  it('两个高度的取整误差方向相反、叠加到 1px 多时仍算贴底', () => {
    expect(isScrolledToBottom({ scrollHeight: 3678, scrollTop: 3248.8, clientHeight: 428 })).toBe(true)
  })

  it('距底恰好等于容差算贴底，再多一点就不算', () => {
    expect(isScrolledToBottom({ scrollHeight: 1000, scrollTop: 569, clientHeight: 429 })).toBe(true)
    expect(isScrolledToBottom({ scrollHeight: 1000, scrollTop: 568.9, clientHeight: 429 })).toBe(false)
  })

  it('内容不足一页、没有滚动条：距底为负，算贴底', () => {
    expect(isScrolledToBottom({ scrollHeight: 200, scrollTop: 0, clientHeight: 429 })).toBe(true)
  })

  it('容差小于一指的滑动距离：上翻 3px 即不算贴底', () => {
    expect(BOTTOM_TOLERANCE_PX).toBeLessThan(3)
    expect(isScrolledToBottom({ scrollHeight: 1000, scrollTop: 568, clientHeight: 429 })).toBe(false)
  })
})

describe('useChatFollow', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  /**
   * 挂一个带滚动容器的宿主组件。测试环境不做布局，滚动相关的三个数用普通属性模拟
   * （赋值滚动位不会自动被夹到最大滚动位，由用例自己维护）。
   */
  function setup(initial: { scrollHeight: number; clientHeight: number }) {
    const metrics = { scrollHeight: initial.scrollHeight, clientHeight: initial.clientHeight, scrollTop: 0 }
    const container = ref<HTMLElement | null>(null)
    let follow!: ReturnType<typeof useChatFollow>
    const Host = {
      setup() {
        follow = useChatFollow(container)
        return () => h('div', { ref: container, class: 'list', onScroll: () => follow.syncFollowState() }, '消息')
      },
    }
    const wrapper: VueWrapper = mount(Host, { attachTo: document.body })
    const element = wrapper.find('.list').element as HTMLElement
    for (const key of ['scrollHeight', 'clientHeight', 'scrollTop'] as const) {
      Object.defineProperty(element, key, {
        configurable: true,
        get: () => metrics[key],
        set: key === 'scrollTop' ? (value: number) => { metrics.scrollTop = value } : undefined,
      })
    }
    return { wrapper, element, metrics, follow }
  }

  it('挂载后回到与跟随状态一致的位置：底部', async () => {
    const { element, follow } = setup({ scrollHeight: 3678, clientHeight: 429 })

    await nextTick()
    await nextTick()
    expect(element.scrollTop).toBe(3678)
    expect(follow.isFollowing.value).toBe(true)
    expect(follow.hasNewBelow.value).toBe(false)
  })

  it('没有消息（空列表）时挂载不改动滚动位', async () => {
    const { element } = setup({ scrollHeight: 0, clientHeight: 429 })

    await nextTick()
    await nextTick()
    expect(element.scrollTop).toBe(0)
  })

  it('事件序：上翻退出跟随 → 回到真机贴底位置恢复跟随并清掉「有新内容」', async () => {
    const { element, metrics, follow } = setup({ scrollHeight: 3678, clientHeight: 429 })

    await nextTick()
    // 用户上翻读历史
    metrics.scrollTop = 2000
    element.dispatchEvent(new Event('scroll'))
    expect(follow.isFollowing.value).toBe(false)

    // 未跟随期间来了新内容
    follow.hasNewBelow.value = true

    // 滑回底部——像素比 3 的屏幕上滚动位是小数，距底 0.333
    metrics.scrollTop = 3248.667
    element.dispatchEvent(new Event('scroll'))
    expect(follow.isFollowing.value).toBe(true)
    expect(follow.hasNewBelow.value).toBe(false)

    // 再上翻 3px 退出
    metrics.scrollTop = 3245.667
    element.dispatchEvent(new Event('scroll'))
    expect(follow.isFollowing.value).toBe(false)
  })

  it('点浮钮：恢复跟随并把滚动位设到底部', async () => {
    const { element, metrics, follow } = setup({ scrollHeight: 3678, clientHeight: 429 })

    await nextTick()
    metrics.scrollTop = 1000
    follow.syncFollowState()
    follow.hasNewBelow.value = true
    expect(follow.isFollowing.value).toBe(false)

    follow.followAndScrollToBottom()
    await nextTick()
    await nextTick()
    expect(follow.isFollowing.value).toBe(true)
    expect(follow.hasNewBelow.value).toBe(false)
    expect(element.scrollTop).toBe(3678)
  })

  it('组件卸载后容器已空：迟到的滚动事件与吸底都不报错', async () => {
    const { wrapper, follow } = setup({ scrollHeight: 3678, clientHeight: 429 })

    await nextTick()
    await nextTick()
    wrapper.unmount()

    expect(() => follow.syncFollowState()).not.toThrow()
    await expect(follow.scrollToBottom()).resolves.toBeUndefined()
    expect(follow.isFollowing.value).toBe(true)
  })
})
