// @vitest-environment happy-dom
/**
 * 内容面板头部的关闭按钮（移动端 UI 适配计划阶段 5 补修）：内容面板走抽屉的整段宽度（窄于 xl）里都要有它。
 * 此前按钮到 lg 就隐藏，而面板到 xl 才并排——1024–1279 之间面板是带遮罩的抽屉却没有关闭按钮
 *（对话头部的开关又被遮罩盖住），只能点遮罩。按钮的隐藏断点与 ContentPanel 的抽屉断点必须一致。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
// 外壳的抽屉样式随单文件组件编译，测试环境不注入页面：断言源码里的断点写法（同 MarkdownRenderer 的样式断言）
import source from './ContentPanel.vue?raw'

import PanelHeader from './PanelHeader.vue'

describe('PanelHeader 关闭按钮', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('关闭按钮到 xl 才隐藏（并排布局），点按发出 close', async () => {
    const wrapper = mount(PanelHeader, { attachTo: document.body })
    const button = wrapper.find('button[aria-label="关闭内容面板"]')
    expect(button.exists()).toBe(true)
    expect(button.classes()).toContain('xl:hidden')
    // 1024–1279 之间面板还是抽屉，按钮不能在这里就隐藏
    expect(button.classes()).not.toContain('lg:hidden')
    await button.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('鼠标环境下保留内边距与圆角，提示组件的外壳跟着按钮一起在 xl 隐藏', () => {
    const wrapper = mount(PanelHeader, { attachTo: document.body })
    const button = wrapper.find('button[aria-label="关闭内容面板"]')
    // 触屏触点常量只带 pointer-coarse: 的内边距：按钮自己不留 p-1.5，鼠标环境下就缩成图标本身大小
    expect(button.classes()).toContain('p-1.5')
    expect(button.classes()).toContain('rounded-lg')
    // 外壳不跟着隐藏时，并排布局下它还是按钮组里一个零宽的弹性项，多占一格间距
    expect(button.element.parentElement!.classList.contains('xl:hidden')).toBe(true)
    wrapper.unmount()
  })

  it('隐藏断点与内容面板的抽屉断点一致：抽屉样式只挂在 max-xl 上', () => {
    expect(source).toContain('max-xl:fixed')
    expect(source).toContain('max-xl:translate-x-full')
    expect(source).not.toMatch(/\bmax-lg:/)
  })
})
