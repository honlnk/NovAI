// @vitest-environment happy-dom
/**
 * RagIndexModal 移动端适配（移动端 UI 适配计划 §2.4）：窄屏下状态行允许换行——标题、徽标、说明占满
 * 一行，「刷新」「构建索引」落到下一行靠右；窄屏内边距由 24px 收到 16px，桌面不变。
 */
import { describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'

import RagIndexModal from './RagIndexModal.vue'
import { useIndexStore } from '../../stores/index'

function mountModal() {
  const pinia = createPinia()
  setActivePinia(pinia)
  // 打开时会读一次磁盘上的索引状态：测试里不碰索引服务
  useIndexStore().refresh = vi.fn().mockResolvedValue(undefined)
  return mount(RagIndexModal, { props: { projectId: 'p1' }, global: { plugins: [pinia] } })
}

describe('RagIndexModal 移动端适配', () => {
  it('状态行允许换行：说明占满一行，按钮组落到下一行靠右', () => {
    const wrapper = mountModal()
    const row = wrapper.find('.rounded-lg.border > .flex')
    expect(row.classes()).toContain('max-sm:flex-wrap')
    const summary = row.find('.min-w-0')
    expect(summary.classes()).toContain('max-sm:basis-full')
    expect(summary.find('h3').text()).toBe('当前状态')
    expect(summary.find('p').text()).toContain('还没有索引记录')

    const actions = row.findAll('.flex').find((node) => node.findAll('button').length === 2)
    expect(actions?.classes()).toContain('max-sm:ml-auto')
    expect(actions?.findAll('button').map((button) => button.text())).toEqual(['刷新', '构建索引'])
    // 构建按钮文案不折行
    expect(actions?.findAll('button')[1].classes()).toContain('whitespace-nowrap')
    wrapper.unmount()
  })

  it('窄屏内边距收到 16px：顶栏与内容区各带一条窄屏覆盖，桌面仍是 24px', () => {
    const wrapper = mountModal()
    const header = wrapper.find('header')
    expect(header.classes()).toContain('px-6')
    expect(header.classes()).toContain('max-sm:px-4')
    const body = wrapper.find('header + div')
    expect(body.classes()).toContain('px-6')
    expect(body.classes()).toContain('max-sm:px-4')
    wrapper.unmount()
  })
})
