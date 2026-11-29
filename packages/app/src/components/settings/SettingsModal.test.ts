// @vitest-environment happy-dom
/**
 * 设置弹窗的移动端适配（移动端 UI 适配计划 §5.1、§5.3、§6.3）：
 * 窄屏下页签条自动把当前页签滚进可见范围（打开时、切换后），当前页签带标记；
 * 页签在触屏下不小于 44px 高；高度按动态视口算；页签条与内容区带滚动约束。
 * 设置数据与各面板不走真实链路（两个 store 打桩、面板浅渲染），这里只量外壳。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'

import { TOUCH_MIN_HEIGHT } from '../ui/touch-target'
import SettingsModal from './SettingsModal.vue'

vi.mock('../../stores/project', () => ({
  useProjectStore: () => ({ updateCurrentProjectConfig: vi.fn() }),
}))
vi.mock('../../stores/settings', () => ({
  useSettingsStore: () => ({
    loadSettings: vi.fn(async () => undefined),
    config: null,
    saveConfig: vi.fn(async () => null),
  }),
}))

const TAB_LABELS = ['LLM 配置', 'Embedding 配置', 'Rerank 配置', '输入补全', '联网搜索', '要素管理', '项目设置']
/** 窄屏几何：页签条可见宽 328px；页签宽 100px，在条的内容坐标里从 8px 起每 110px 一个 */
const BAR_WIDTH = 328
const tabLeft = (index: number) => 8 + index * 110
/** 把第 index 个页签的右缘对到条的右缘（留 8px 余量）时的滚动位置 */
const scrollToShow = (index: number) => tabLeft(index) + 100 + 8 - BAR_WIDTH

const TAB_BAR = 'nav[aria-label="设置分类"]'
const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')

let wrapper: ReturnType<typeof mount> | undefined

function mountModal(props: Record<string, unknown> = {}) {
  wrapper = mount(SettingsModal, {
    attachTo: document.body,
    props: { projectId: 'p1', ...props },
    shallow: true,
    global: {
      stubs: { BaseModal: false },
      renderStubDefaultSlot: true,
    },
  })
  return wrapper
}

const tabBar = () => document.body.querySelector<HTMLElement>(TAB_BAR)
const tabs = () => Array.from(tabBar()?.querySelectorAll<HTMLButtonElement>('button') ?? [])
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')

async function clickTab(index: number) {
  tabs()[index]!.click()
  await nextTick()
}

beforeEach(() => {
  window.localStorage.clear()
  // happy-dom 不排版，尺寸一律是 0：按上面的窄屏几何现算
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const bar = this.closest<HTMLElement>(TAB_BAR)
    const index = TAB_LABELS.indexOf(this.textContent?.trim() ?? '')
    if (this.matches(TAB_BAR)) return { left: 0, width: BAR_WIDTH } as DOMRect
    if (bar && index >= 0) return { left: tabLeft(index) - bar.scrollLeft, width: 100 } as DOMRect
    return { left: 0, width: 0 } as DOMRect
  })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.matches(TAB_BAR) ? BAR_WIDTH : 0
    },
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  document.body.innerHTML = ''
  if (originalClientWidth) {
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth)
  } else {
    delete (HTMLElement.prototype as { clientWidth?: unknown }).clientWidth
  }
  vi.restoreAllMocks()
})

describe('SettingsModal 页签条跟随', () => {
  it('带着靠后的页签打开：页签条先滚到它可见', () => {
    mountModal({ initialTab: 'project' })
    expect(tabBar()!.scrollLeft).toBe(scrollToShow(6))
    expect(tabs()[6]!.getAttribute('aria-current')).toBe('true')
  })

  it('当前页签本来可见：不滚；切到靠后的页签滚过去，标记跟着走', async () => {
    mountModal()
    expect(tabBar()!.scrollLeft).toBe(0)
    expect(tabs()[0]!.getAttribute('aria-current')).toBe('true')

    await clickTab(5)

    expect(tabBar()!.scrollLeft).toBe(scrollToShow(5))
    expect(tabs()[5]!.getAttribute('aria-current')).toBe('true')
    expect(tabs()[0]!.getAttribute('aria-current')).toBeNull()
  })

  it('往回切到靠前的页签：滚回它可见，贴左时不滚出负值', async () => {
    mountModal()
    await clickTab(6)
    expect(tabBar()!.scrollLeft).toBe(scrollToShow(6))

    await clickTab(0)

    expect(tabBar()!.scrollLeft).toBe(0)
  })

  it('点只露出一部分的页签：往右滚到它完整可见', async () => {
    mountModal()
    await clickTab(3)
    // 「非零滚动位置起步」由纯函数的用例覆盖；这里只验接线：切页签后页签条滚到了当前页签
    expect(tabBar()!.scrollLeft).toBe(scrollToShow(3))
    expect(tabs()[3]!.getAttribute('aria-current')).toBe('true')
  })

  it('页签在触屏下不小于 44px 高', () => {
    mountModal()
    expect(tabs()).toHaveLength(TAB_LABELS.length)
    for (const button of tabs()) {
      for (const touchClass of TOUCH_MIN_HEIGHT.split(' ')) {
        expect(button.classList).toContain(touchClass)
      }
    }
  })
})

describe('SettingsModal 外壳的移动端适配', () => {
  it('高度按动态视口算，不再有静态视口高度；内容可纵滚并带滚动约束', () => {
    mountModal()
    const classes = dialog()!.classList
    expect(classes).toContain('h-[min(88dvh,44rem)]')
    expect(dialog()!.className).not.toMatch(/[0-9]vh/)

    const scroller = dialog()!.querySelector('.overflow-y-auto')!
    expect(scroller.classList).toContain('overscroll-contain')
  })

  it('页签条可横滑并带滚动约束', () => {
    mountModal()
    const classes = tabBar()!.classList
    expect(classes).toContain('overflow-x-auto')
    expect(classes).toContain('overscroll-contain')
  })
})
