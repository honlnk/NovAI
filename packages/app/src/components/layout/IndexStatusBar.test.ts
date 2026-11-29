// @vitest-environment happy-dom
/**
 * 底部状态栏文案不折行（移动端 UI 适配计划阶段 5 补修）：320 宽下放不下时，索引状态文案曾经折成两行，
 * 文字块高出定高 28px 的栏、把文档撑高 2px。栏内三段文案（索引状态、错误信息、运行状态）
 * 一律单行截断，全文看长按提示；承载它们的盒子都能收缩。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

import IndexStatusBar from './IndexStatusBar.vue'
import { useIndexStore } from '../../stores/index'

function mountBar(activeOutlineName: string | null = null) {
  return mount(IndexStatusBar, {
    props: {
      projectId: 'p1',
      activeOutlineName,
      runStatus: '还没有开始执行。',
      runStatusType: 'idle',
    },
  })
}

describe('IndexStatusBar 文案不折行', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('索引状态文案单行截断：按钮与提示的触发盒都能收缩', () => {
    const wrapper = mountBar()
    const button = wrapper.find('button')
    expect(button.classes()).toContain('min-w-0')
    // 提示组件包在外面的触发盒
    expect(button.element.parentElement?.classList).toContain('min-w-0')
    const label = button.findAll('span')[1]
    expect(label.text()).toBe('索引未初始化')
    expect(label.classes()).toContain('truncate')
    wrapper.unmount()
  })

  it('运行状态、错误信息、大纲名都是单行截断', () => {
    useIndexStore().errorMessage = 'Embedding 模型没有配置'
    const wrapper = mountBar('第三卷-东宫风云-详细大纲')
    const texts = wrapper.findAll('span').filter((span) => span.classes().includes('truncate'))
    expect(texts.map((span) => span.text())).toEqual([
      '索引未初始化',
      '第三卷-东宫风云-详细大纲',
      'Embedding 模型没有配置',
      '还没有开始执行。',
    ])
    wrapper.unmount()
  })
})
