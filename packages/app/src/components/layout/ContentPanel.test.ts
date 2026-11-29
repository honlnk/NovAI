// @vitest-environment happy-dom
/**
 * 内容面板的抽屉外壳（移动端 UI 适配计划阶段 5 补修）：窄于 xl 时面板是盖在页面右侧的抽屉——
 * 最宽留出左侧工具栏（3.5rem 加左侧安全区；此前允许占满整行，360 宽的屏幕上默认的 320 会盖住
 * 工栏右侧 16px，把较长的文字标签切掉一截），避开底部状态栏与底部安全区，顶部与右侧垫安全区；
 * 收起时整块移到屏幕外。并排模式（桌面）下按传入宽度占位，抽屉相关的样式都不生效。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import ContentPanel from './ContentPanel.vue'

function mountPanel(isOpen: boolean, width = 320) {
  return mount(ContentPanel, {
    props: { isOpen, width },
    slots: { default: '<div class="body">正文</div>' },
    attachTo: document.body,
  })
}

describe('ContentPanel 抽屉外壳', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('展开：抽屉贴右、最宽留出工具栏、避开底部状态栏与安全区、层级高于分类抽屉', () => {
    const wrapper = mountPanel(true)
    const classes = wrapper.find('aside').classes()
    expect(classes).toEqual(
      expect.arrayContaining([
        'max-xl:fixed',
        'max-xl:top-0',
        'max-xl:bottom-[calc(1.75rem+env(safe-area-inset-bottom))]',
        'max-xl:right-0',
        'max-xl:z-50',
        'max-xl:max-w-[calc(100%-3.5rem-env(safe-area-inset-left))]',
        'max-xl:pt-[env(safe-area-inset-top)]',
        'max-xl:pr-[env(safe-area-inset-right)]',
        'max-xl:translate-x-0',
      ]),
    )
    // 不再允许占满整行（那样会盖住工具栏）
    expect(classes).not.toContain('max-xl:max-w-full')
    // 抽屉模式下带一层遮罩；并排布局（xl 起）不出遮罩
    const mask = wrapper.find('div.fixed.inset-0')
    expect(mask.exists()).toBe(true)
    expect(mask.classes()).toEqual(expect.arrayContaining(['z-40', 'xl:hidden']))
    wrapper.unmount()
  })

  it('并排模式按传入宽度占位', () => {
    const wrapper = mountPanel(true, 480)
    expect(wrapper.find('aside').attributes('style')).toContain('width: 480px')
    wrapper.unmount()
  })

  it('收起：整块移到屏幕外、宽度归零、不出遮罩', async () => {
    const wrapper = mountPanel(true)
    await wrapper.setProps({ isOpen: false })
    const aside = wrapper.find('aside')
    expect(aside.classes()).toContain('max-xl:translate-x-full')
    expect(aside.classes()).toContain('w-0')
    expect(aside.classes()).toContain('overflow-hidden')
    expect(aside.classes()).not.toContain('max-xl:translate-x-0')
    expect(aside.attributes('style')).toBeUndefined()
    expect(wrapper.find('div.fixed.inset-0').exists()).toBe(false)
    wrapper.unmount()
  })

  it('点遮罩发出关闭', async () => {
    const wrapper = mountPanel(true)
    await wrapper.find('div.fixed.inset-0').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })
})
