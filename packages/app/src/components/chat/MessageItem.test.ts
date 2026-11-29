// @vitest-environment happy-dom
/**
 * MessageItem 移动端适配（移动端 UI 适配计划 §2.2、§2.3、§2.5、§3.2）：用户气泡允许在任意位置断行、
 * 窄屏 16px；本地命令状态行窄屏下状态文字换行显示、复制按钮不被挤走；复制走带退路的工具函数。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { ChatMessageView } from '@novai/core/services/types'

import MessageItem from './MessageItem.vue'

function stubClipboard(writeText?: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, 'clipboard', {
    value: writeText ? { writeText } : undefined,
    configurable: true,
  })
}

function stubExecCommand(execCommand?: ReturnType<typeof vi.fn>) {
  Object.defineProperty(document, 'execCommand', {
    value: execCommand,
    configurable: true,
    writable: true,
  })
}

function mountWith(message: ChatMessageView) {
  return mount(MessageItem, { props: { message } })
}

describe('MessageItem 用户气泡', () => {
  it('段落允许在任意位置断行，窄屏 16px；时间戳仍是小号', () => {
    const wrapper = mountWith({
      id: 'u1',
      role: 'user',
      text: '/Users/someone/very/long/path/without/any/space/chapter.md',
      createdAt: '2026-11-27T10:00:00.000Z',
    } as ChatMessageView)
    const bubble = wrapper.find('p.whitespace-pre-wrap.text-white')
    expect(bubble.classes()).toContain('wrap-anywhere')
    expect(bubble.classes()).toContain('max-sm:text-base')
    expect(bubble.classes()).toContain('max-sm:leading-relaxed')
    // 正文不写死像素字号（字号下限见移动端 UI 适配计划 §3.1）
    expect(bubble.classes().some((name) => /^text-\[\d+(?:\.\d+)?px\]$/.test(name))).toBe(false)
    expect(wrapper.find('p.text-right').classes()).toContain('text-xs')
    wrapper.unmount()
  })
})

describe('MessageItem 本地命令状态行', () => {
  const failed: Extract<ChatMessageView, { kind: 'local-command' }> = {
    id: 'c1',
    role: 'system',
    kind: 'local-command',
    command: '/压缩上下文',
    outcome: 'failed',
    text: '模型接口返回 500：上游服务暂时不可用，请稍后重试',
    detail: 'POST https://api.example.com/v1/chat/completions\nHTTP 500\n{"error":{"message":"upstream unavailable"}}',
    createdAt: '2026-11-27T10:00:00.000Z',
  }

  afterEach(() => {
    stubClipboard()
    stubExecCommand()
  })

  it('窄屏下状态文字换行显示（不再单行截断），状态徽标不小于 12px', () => {
    const wrapper = mountWith(failed)
    const button = wrapper.find('button')
    expect(button.classes()).toContain('max-sm:flex-wrap')
    const status = button.find('span[title]')
    expect(status.text()).toBe(failed.text)
    expect(status.classes()).toContain('max-sm:basis-full')
    expect(status.classes()).toContain('max-sm:whitespace-normal')
    expect(status.classes()).toContain('max-sm:break-words')
    const badge = button.findAll('span').find((node) => node.text() === '失败')
    expect(badge?.classes()).toContain('text-xs')
    wrapper.unmount()
  })

  it('展开详情：详情可收缩，复制按钮留在行内', async () => {
    const wrapper = mountWith(failed)
    await wrapper.find('button').trigger('click')
    const detail = wrapper.find('p.whitespace-pre-wrap')
    expect(detail.classes()).toContain('min-w-0')
    expect(detail.classes()).toContain('flex-1')
    expect(detail.classes()).toContain('break-words')
    const copyButton = wrapper.findAll('button').find((node) => node.text() === '复制')
    expect(copyButton?.classes()).toContain('shrink-0')
    wrapper.unmount()
  })

  it('剪贴板接口缺失（手机经 http 访问）：退到旧的复制命令，成功后提示「已复制」', async () => {
    const execCommand = vi.fn().mockReturnValue(true)
    stubClipboard()
    stubExecCommand(execCommand)
    const wrapper = mountWith(failed)
    await wrapper.find('button').trigger('click')
    const copyButton = wrapper.findAll('button').find((node) => node.text() === '复制')

    await copyButton?.trigger('click')
    await flushPromises()

    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(copyButton?.text()).toBe('已复制')
    wrapper.unmount()
  })

  it('两条路都不通：不提示「已复制」', async () => {
    stubClipboard()
    stubExecCommand(vi.fn().mockReturnValue(false))
    const wrapper = mountWith(failed)
    await wrapper.find('button').trigger('click')
    const copyButton = wrapper.findAll('button').find((node) => node.text() === '复制')
    await copyButton?.trigger('click')
    await flushPromises()
    expect(copyButton?.text()).toBe('复制')
    wrapper.unmount()
  })
})
