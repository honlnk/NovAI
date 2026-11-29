// @vitest-environment happy-dom
/**
 * 通用提示组件的触屏长按（移动端 UI 适配计划 §4.2）：按住满 400ms 显示、松手后保留 1 秒；
 * 没按满就松手是普通点按，不显示；手指挪动（滚动）长按作废，出提示之后才挪走的按松手处理；长按出提示后松手不触发包裹按钮的动作；
 * 点按带来的兼容悬停、聚焦事件不当真。鼠标悬停与键盘聚焦的行为不变。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'

import Tooltip from './Tooltip.vue'

/** 按住满多久显示、松手后保留多久、挪动多少算滚动——与组件内的常量一致 */
const HOLD_MS = 400
const KEEP_MS = 1000
const SLOP_PX = 8

let onClick: ReturnType<typeof vi.fn>

/** 包一个带点击处理的按钮：验证长按后松手不会触发按钮自己的动作 */
const Host = defineComponent({
  setup() {
    return () =>
      h(Tooltip, { text: '删除技能' }, { default: () => h('button', { class: 'trigger', onClick }, '×') })
  },
})

function mountTooltip(props: Record<string, unknown> = {}) {
  return mount(
    defineComponent({
      setup() {
        return () =>
          h(Tooltip, { text: '提示文字', ...props }, { default: () => h('button', { class: 'trigger', onClick }, '按钮') })
      },
    }),
    { attachTo: document.body },
  )
}

/** 触摸事件：happy-dom 不一定带 Touch 构造器，touches 直接挂在事件对象上 */
function touchEvent(type: string, points: Array<[number, number]>) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'touches', { value: points.map(([clientX, clientY]) => ({ clientX, clientY })) })
  return event
}

function touchStart(wrapper: ReturnType<typeof mountTooltip>, x = 100, y = 100) {
  return wrapper.find('.trigger').element.dispatchEvent(touchEvent('touchstart', [[x, y]]))
}

function touchMove(wrapper: ReturnType<typeof mountTooltip>, x: number, y: number) {
  return wrapper.find('.trigger').element.dispatchEvent(touchEvent('touchmove', [[x, y]]))
}

function touchEnd(wrapper: ReturnType<typeof mountTooltip>) {
  return wrapper.find('.trigger').element.dispatchEvent(touchEvent('touchend', []))
}

/** 提示组件的外壳：悬停、聚焦、触摸的监听都挂在它上（mouseenter 不冒泡，不能派发在里面的按钮上） */
const shell = (wrapper: ReturnType<typeof mountTooltip>) =>
  wrapper.find('.trigger').element.parentElement as HTMLElement
const fire = (wrapper: ReturnType<typeof mountTooltip>, type: string) =>
  shell(wrapper).dispatchEvent(new Event(type, { bubbles: type === 'focusin' || type === 'focusout' }))

const tooltipEl = () => document.body.querySelector('[role="tooltip"]')
const tooltipText = () => tooltipEl()?.textContent?.trim() ?? null

describe('Tooltip 触屏长按', () => {
  beforeEach(() => {
    onClick = vi.fn()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('按住满 400ms 显示；没按满就松手是普通点按，不显示', async () => {
    const wrapper = mountTooltip()
    touchStart(wrapper)
    await vi.advanceTimersByTimeAsync(HOLD_MS - 10)
    expect(tooltipEl()).toBeNull()
    await vi.advanceTimersByTimeAsync(10)
    await nextTick()
    expect(tooltipText()).toBe('提示文字')
    // 显示期间触发内容用 aria-describedby 指向提示
    expect(wrapper.find('.trigger').element.parentElement!.getAttribute('aria-describedby')).toBe(
      tooltipEl()!.id,
    )

    wrapper.unmount()
    expect(tooltipEl()).toBeNull()

    const quick = mountTooltip()
    touchStart(quick)
    await vi.advanceTimersByTimeAsync(HOLD_MS - 50)
    touchEnd(quick)
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    expect(tooltipEl()).toBeNull()
  })

  it('长按出提示后松手：提示保留 1 秒再消失', async () => {
    const wrapper = mountTooltip()
    touchStart(wrapper)
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    touchEnd(wrapper)
    await vi.advanceTimersByTimeAsync(KEEP_MS - 10)
    expect(tooltipEl()).not.toBeNull()
    await vi.advanceTimersByTimeAsync(10)
    await nextTick()
    expect(tooltipEl()).toBeNull()
  })

  it('长按后松手触发的点击被拦下，包裹按钮的动作不执行；提示收起后的点照常生效', async () => {
    const wrapper = mount(Host, { attachTo: document.body })
    const button = wrapper.find('button')
    touchStart(wrapper)
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    touchEnd(wrapper)
    button.trigger('click')
    expect(onClick).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(KEEP_MS)
    await button.trigger('click')
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('手指挪动超过 8px 按滚动处理，长按作废', async () => {
    const wrapper = mountTooltip()
    touchStart(wrapper)
    await vi.advanceTimersByTimeAsync(HOLD_MS / 2)
    touchMove(wrapper, 100 + SLOP_PX + 1, 100)
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    expect(tooltipEl()).toBeNull()
    // 挪动没超出的不算滚动
    touchEnd(wrapper)
    touchStart(wrapper)
    await vi.advanceTimersByTimeAsync(HOLD_MS / 2)
    touchMove(wrapper, 100 + SLOP_PX - 1, 100)
    await vi.advanceTimersByTimeAsync(HOLD_MS / 2)
    expect(tooltipEl()).not.toBeNull()
  })

  it('长按出提示后手指挪走（按着不放去滚动）：提示同样保留 1 秒再消失，不会一直挂着', async () => {
    const wrapper = mountTooltip()
    touchStart(wrapper)
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    expect(tooltipText()).toBe('提示文字')
    touchMove(wrapper, 100 + SLOP_PX + 1, 100 + 4)
    touchEnd(wrapper)
    await vi.advanceTimersByTimeAsync(KEEP_MS - 10)
    expect(tooltipEl()).not.toBeNull()
    await vi.advanceTimersByTimeAsync(10)
    await nextTick()
    expect(tooltipEl()).toBeNull()

    // 收起之后包裹按钮的点按照常生效（拦点按的标记已清掉）
    wrapper.find('.trigger').trigger('click')
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('系统打断触摸（touchcancel）：提示立即收起', async () => {
    const wrapper = mountTooltip()
    touchStart(wrapper)
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    expect(tooltipEl()).not.toBeNull()
    wrapper.find('.trigger').element.dispatchEvent(touchEvent('touchcancel', []))
    await nextTick()
    expect(tooltipEl()).toBeNull()
  })

  it('长按期间不弹系统的长按菜单', async () => {
    const wrapper = mountTooltip()
    touchStart(wrapper)
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    wrapper.find('.trigger').element.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    touchEnd(wrapper)
  })

  it('提示还在保留期内再按一次：先收起，重新计长按', async () => {
    const wrapper = mountTooltip()
    touchStart(wrapper)
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    touchEnd(wrapper)
    await vi.advanceTimersByTimeAsync(100)
    expect(tooltipEl()).not.toBeNull()

    touchStart(wrapper)
    await nextTick()
    expect(tooltipEl()).toBeNull()
    await vi.advanceTimersByTimeAsync(HOLD_MS - 10)
    expect(tooltipEl()).toBeNull()
    await vi.advanceTimersByTimeAsync(10)
    expect(tooltipEl()).not.toBeNull()
  })

  it('点按后 1 秒内的兼容悬停、聚焦不当真；过了保留期照常显示', async () => {
    const wrapper = mountTooltip()
    touchStart(wrapper)
    await vi.advanceTimersByTimeAsync(100)
    touchEnd(wrapper)
    fire(wrapper, 'mouseenter')
    fire(wrapper, 'focusin')
    await vi.advanceTimersByTimeAsync(0)
    expect(tooltipEl()).toBeNull()

    await vi.advanceTimersByTimeAsync(KEEP_MS)
    fire(wrapper, 'mouseenter')
    await vi.advanceTimersByTimeAsync(0)
    expect(tooltipEl()).not.toBeNull()
  })

  it('禁用或没有文字时不显示（长按也不例外）', async () => {
    const disabled = mountTooltip({ disabled: true })
    touchStart(disabled)
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    expect(tooltipEl()).toBeNull()

    const empty = mountTooltip({ text: '' })
    touchStart(empty)
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    expect(tooltipEl()).toBeNull()
  })
})

describe('Tooltip 鼠标与键盘（行为不变）', () => {
  beforeEach(() => {
    onClick = vi.fn()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('悬停立即显示、移开隐藏', async () => {
    const wrapper = mountTooltip()
    fire(wrapper, 'mouseenter')
    await vi.advanceTimersByTimeAsync(0)
    expect(tooltipText()).toBe('提示文字')
    fire(wrapper, 'mouseleave')
    await nextTick()
    expect(tooltipEl()).toBeNull()
  })

  it('带显示延迟：没到延迟就移开不显示，停满延迟才显示', async () => {
    const wrapper = mountTooltip({ delay: 300 })
    fire(wrapper, 'mouseenter')
    await vi.advanceTimersByTimeAsync(299)
    expect(tooltipEl()).toBeNull()
    fire(wrapper, 'mouseleave')
    await vi.advanceTimersByTimeAsync(300)
    expect(tooltipEl()).toBeNull()

    fire(wrapper, 'mouseenter')
    await vi.advanceTimersByTimeAsync(300)
    expect(tooltipEl()).not.toBeNull()
  })

  it('聚焦显示、失焦隐藏', async () => {
    const wrapper = mountTooltip()
    fire(wrapper, 'focusin')
    await vi.advanceTimersByTimeAsync(0)
    expect(tooltipEl()).not.toBeNull()
    fire(wrapper, 'focusout')
    await nextTick()
    expect(tooltipEl()).toBeNull()
  })

  it('包裹按钮的点击照常触发', async () => {
    const wrapper = mount(Host, { attachTo: document.body })
    await wrapper.find('button').trigger('click')
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})
