// @vitest-environment happy-dom
/**
 * 设置页签条跟随（移动端 UI 适配计划 §5.3）：算出让当前页签滚进可见范围的滚动位置——
 * 已经完整可见时不动；靠右溢出时右缘对齐，靠左溢出时左缘对齐，两端留余量；量不到尺寸时不动。
 */
import { describe, expect, it } from 'vitest'

import { revealActiveTab, tabScrollLeft } from './settings-tab-scroll'

/** 页签条滚到 scrollLeft、可见宽 clientWidth；页签在条的内容坐标里占 [left, left + width] */
function boxes(bar: { scrollLeft: number; clientWidth: number }, tab: { left: number; width: number }) {
  const barBox = {
    scrollLeft: bar.scrollLeft,
    clientWidth: bar.clientWidth,
    getBoundingClientRect: () => ({ left: 0, width: bar.clientWidth }) as DOMRect,
  }
  // 页签的屏幕横坐标 = 内容坐标 − 滚动位置
  const tabBox = {
    getBoundingClientRect: () => ({ left: tab.left - bar.scrollLeft, width: tab.width }) as DOMRect,
  }
  return { barBox, tabBox }
}

/** 360 宽手机：页签条可见宽 328，页签宽 100，从 8px 起每 110px 一个 */
const BAR = { scrollLeft: 0, clientWidth: 328 }

describe('tabScrollLeft 页签跟随', () => {
  it('当前页签完整可见：不用滚', () => {
    const { barBox, tabBox } = boxes(BAR, { left: 8, width: 100 })
    expect(tabScrollLeft(barBox, tabBox)).toBeNull()
  })

  it('贴着可见范围两缘也算可见：不滚', () => {
    const { barBox, tabBox } = boxes({ scrollLeft: 100, clientWidth: 328 }, { left: 100, width: 328 })
    expect(tabScrollLeft(barBox, tabBox)).toBeNull()
  })

  it('切到靠右溢出的页签：右缘对齐并留 8px 余量', () => {
    const { barBox, tabBox } = boxes(BAR, { left: 560, width: 100 })
    expect(tabScrollLeft(barBox, tabBox)).toBe(660 + 8 - 328)
  })

  it('页签条已经滚过一段，再点只露出左半边的页签：接着往右滚到它完整可见（返回的是绝对滚动位置）', () => {
    // 360 宽实测坐标：条可见宽 336、已滚 58；页签占内容坐标 [335.9, 415.9]，中心点刚露出来
    const { barBox, tabBox } = boxes({ scrollLeft: 58, clientWidth: 336 }, { left: 335.9, width: 80 })
    const next = tabScrollLeft(barBox, tabBox)
    expect(next).toBeCloseTo(415.9 + 8 - 336, 5)
    // 滚过去之后页签确实完整落在可见范围里：[滚动位置, 滚动位置 + 可见宽] 包住 [335.9, 415.9]
    expect(next).toBeLessThanOrEqual(335.9)
    expect(next! + 336).toBeGreaterThanOrEqual(415.9)
    // 滚到位后再算一次：不再动
    const settled = boxes({ scrollLeft: next!, clientWidth: 336 }, { left: 335.9, width: 80 })
    expect(tabScrollLeft(settled.barBox, settled.tabBox)).toBeNull()
  })

  it('往回切到靠左溢出的页签：左缘对齐并留余量', () => {
    const { barBox, tabBox } = boxes({ scrollLeft: 340, clientWidth: 328 }, { left: 120, width: 100 })
    expect(tabScrollLeft(barBox, tabBox)).toBe(120 - 8)
  })

  it('对齐左缘时不出负值', () => {
    const { barBox, tabBox } = boxes({ scrollLeft: 20, clientWidth: 328 }, { left: 4, width: 100 })
    expect(tabScrollLeft(barBox, tabBox)).toBe(0)
  })

  it('页签比条还宽：固定按左缘对齐', () => {
    const { barBox, tabBox } = boxes({ scrollLeft: 50, clientWidth: 328 }, { left: 60, width: 400 })
    expect(tabScrollLeft(barBox, tabBox)).toBe(60 - 8)
  })

  it('余量可以自定', () => {
    const { barBox, tabBox } = boxes(BAR, { left: 560, width: 100 })
    expect(tabScrollLeft(barBox, tabBox, 24)).toBe(660 + 24 - 328)
  })

  it('量不到尺寸（没渲染、不可见）：不滚', () => {
    const { barBox, tabBox } = boxes({ scrollLeft: 0, clientWidth: 0 }, { left: 560, width: 100 })
    expect(tabScrollLeft(barBox, tabBox)).toBeNull()
  })
})

describe('revealActiveTab 把当前页签滚进可见范围', () => {
  function tabBar(activeIndex: number) {
    const nav = document.createElement('nav')
    const buttons = ['LLM 配置', 'Embedding 配置', 'Rerank 配置', '输入补全', '联网搜索', '要素管理', '项目设置'].map(
      (label, index) => {
        const button = document.createElement('button')
        button.textContent = label
        if (index === activeIndex) button.setAttribute('aria-current', 'true')
        // 内容坐标：从 8px 起每 110px 一个，宽 100
        button.getBoundingClientRect = () => ({ left: 8 + index * 110, width: 100 }) as DOMRect
        nav.append(button)
        return button
      },
    )
    nav.getBoundingClientRect = () => ({ left: 0, width: 328 }) as DOMRect
    Object.defineProperty(nav, 'clientWidth', { configurable: true, get: () => 328 })
    return { nav, buttons }
  }

  it('当前页签在末尾：页签条滚到它可见', () => {
    const { nav, buttons } = tabBar(6)
    const written: number[] = []
    Object.defineProperty(nav, 'scrollLeft', {
      configurable: true,
      get: () => written[0] ?? 0,
      set: (value: number) => written.push(value),
    })
    revealActiveTab(nav)
    expect(written).toEqual([8 + 6 * 110 + 100 + 8 - 328])
    expect(buttons[6]!.getAttribute('aria-current')).toBe('true')
  })

  it('当前页签已可见：不动滚动位置', () => {
    const { nav } = tabBar(0)
    Object.defineProperty(nav, 'scrollLeft', {
      configurable: true,
      get: () => 0,
      set: () => {
        throw new Error('不该写滚动位置')
      },
    })
    expect(() => revealActiveTab(nav)).not.toThrow()
  })

  it('页签条或当前页签不存在：什么也不做', () => {
    expect(() => revealActiveTab(null)).not.toThrow()
    expect(() => revealActiveTab(undefined)).not.toThrow()
    expect(() => revealActiveTab(document.createElement('nav'))).not.toThrow()
  })
})
