// @vitest-environment happy-dom
/**
 * 左侧工具栏的触屏文字标签（移动端 UI 适配计划 §4.4）：每一项都有「图标在上、文字在下」的可见标签，
 * 文字取现有文案（可访问名称里去掉「（即将推出）」后缀），标签只在触屏下显示（桌面保持纯图标）；
 * 按钮触屏下 48px 高、与竖条同宽。分类项与功能项的点击事件一并回归。
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import ActivityBar from './ActivityBar.vue'

/** 分类项（顺序即展示顺序） */
const CATEGORIES = ['对话', '章节', '要素', '提示词', '技能', '计划', '伏笔', '节奏']
/** 功能项：可用的四项 + 占位的校对／章节整理／版本管理 */
const ACTIONS = ['校对', '章节整理', '版本管理', '管理要素', '向量索引', '关系图谱', '时间线']
/** 固定在底座的两项 */
const FIXED = ['设置', '返回首页']

beforeAll(() => {
  // happy-dom 没有布局观察器：组件挂载时用它维护矮屏滚动提示
  class ResizeObserverStub {
    observe() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { value: ResizeObserverStub, configurable: true })
})

function mountBar(activeCategory: string = 'conversation') {
  return mount(ActivityBar, { props: { activeCategory: activeCategory as never } })
}

describe('ActivityBar 触屏文字标签', () => {
  it('一共 17 项：8 个分类、7 个功能项、设置与返回首页', () => {
    const buttons = mountBar().findAll('nav button')
    expect(buttons).toHaveLength(17)
    expect(buttons.slice(0, 8).map((b) => b.attributes('aria-label'))).toEqual(CATEGORIES)
    expect(buttons.slice(8, 15).map((b) => b.attributes('aria-label')?.replace('（即将推出）', ''))).toEqual(ACTIONS)
    expect(buttons.slice(15).map((b) => b.attributes('aria-label'))).toEqual(FIXED)
  })

  it('每一项都带可见文字标签，文字与可访问名称一致（占位项不带「即将推出」后缀）', () => {
    for (const button of mountBar().findAll('nav button')) {
      const label = button.find('[data-activity-label]')
      expect(label.exists(), `缺少文字标签：${button.attributes('aria-label')}`).toBe(true)
      expect(label.text()).toBe(button.attributes('aria-label')!.replace('（即将推出）', ''))
    }
  })

  it('标签默认隐藏、触屏下显示：桌面纯图标，触屏图标在上文字在下', () => {
    for (const button of mountBar().findAll('nav button')) {
      const labelClasses = button.find('[data-activity-label]').classes()
      expect(labelClasses).toContain('hidden')
      expect(labelClasses).toContain('pointer-coarse:block')
      expect(labelClasses).toContain('text-xs')
      // 图标在标签前面（DOM 顺序即视觉顺序：触屏下按钮改成纵向排列）
      const [icon, label] = button.element.children
      expect(icon).toBe(button.find('svg').element)
      expect(label).toBe(button.find('[data-activity-label]').element)
      // 触屏下 48px 高、撑满竖条宽度、图标与文字纵向排
      const classes = button.classes()
      expect(classes).toContain('pointer-coarse:h-12')
      expect(classes).toContain('pointer-coarse:w-full')
      expect(classes).toContain('pointer-coarse:flex-col')
    }
  })

  it('点击分类项发出 select；当前分类高亮', async () => {
    const wrapper = mountBar()
    const buttons = wrapper.findAll('nav button')
    await buttons[5]!.trigger('click')
    expect(wrapper.emitted('select')).toEqual([['plan']])
    expect(buttons[0]!.classes()).toContain('bg-white/15')
    expect(buttons[5]!.classes()).not.toContain('bg-white/15')

    const active = mountBar('foreshadowing').findAll('nav button')
    expect(active[6]!.classes()).toContain('bg-white/15')
    expect(active[0]!.classes()).not.toContain('bg-white/15')
  })

  it('点击功能项各发各的事件；设置与返回首页同理', async () => {
    const wrapper = mountBar()
    const byLabel = (label: string) => wrapper.find(`nav button[aria-label="${label}"]`)
    await byLabel('校对（即将推出）').trigger('click')
    await byLabel('章节整理（即将推出）').trigger('click')
    await byLabel('版本管理（即将推出）').trigger('click')
    await byLabel('管理要素').trigger('click')
    await byLabel('向量索引').trigger('click')
    await byLabel('关系图谱').trigger('click')
    await byLabel('时间线').trigger('click')
    await byLabel('设置').trigger('click')
    await byLabel('返回首页').trigger('click')
    expect(wrapper.emitted('proofread')).toHaveLength(1)
    expect(wrapper.emitted('organize')).toHaveLength(1)
    expect(wrapper.emitted('version')).toHaveLength(1)
    expect(wrapper.emitted('element-manager')).toHaveLength(1)
    expect(wrapper.emitted('rag')).toHaveLength(1)
    expect(wrapper.emitted('relation')).toHaveLength(1)
    expect(wrapper.emitted('timeline')).toHaveLength(1)
    expect(wrapper.emitted('openSettings')).toHaveLength(1)
    expect(wrapper.emitted('backToHome')).toHaveLength(1)
    expect(wrapper.emitted('select')).toBeUndefined()
  })
})

describe('ActivityBar 桌面排布', () => {
  it('桌面保持 40×40 的纯图标按钮：触屏的尺寸只挂在 pointer-coarse 上', () => {
    for (const button of mountBar().findAll('nav button')) {
      const classes = button.classes()
      expect(classes).toContain('h-10')
      expect(classes).toContain('w-10')
      expect(classes).toContain('items-center')
      expect(classes).toContain('justify-center')
    }
  })

  it('提示组件的外壳只在触屏下撑满竖条宽度：桌面按内容收缩，按钮由分组的中线对齐', () => {
    // 外壳不分输入设备地撑满时，按钮被挤到竖条左缘、右侧空出一截（桌面回归，2026-11-28）
    const wrappers = mountBar().findAll('nav button').map((button) => button.element.parentElement!)
    expect(wrappers).toHaveLength(17)
    for (const wrapper of wrappers) {
      expect(wrapper.classList.contains('pointer-coarse:w-full')).toBe(true)
      expect(wrapper.classList.contains('w-full')).toBe(false)
    }
  })
})
