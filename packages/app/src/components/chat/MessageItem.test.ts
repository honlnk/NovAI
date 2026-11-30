// @vitest-environment happy-dom
/**
 * MessageItem 移动端适配（移动端 UI 适配计划 §2.2、§2.3、§2.5、§3.2）：用户气泡允许在任意位置断行、
 * 窄屏 16px；本地命令状态行窄屏下状态文字换行显示、复制按钮不被挤走；复制走带退路的工具函数。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { ChatMessageView } from '@novai/core/services/types'
import type { FileAttachmentRef, ImageAttachmentRef } from '@novai/core/types/chat'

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

describe('MessageItem 附件区（图片与文件上传施工计划 D8、D10、D13）', () => {
  const image: ImageAttachmentRef = {
    type: 'image',
    path: '.novel/attachments/session-1/截图.webp',
    mediaType: 'image/webp',
    fileName: '截图.webp',
    width: 1200,
    height: 800,
    thumbnail: 'data:image/png;base64,dGh1bWJuYWls',
  }
  const file: FileAttachmentRef = { type: 'file', path: 'references/设定集.md', fileName: '设定集.md', size: 12288 }

  function userMessage(overrides: Record<string, unknown> = {}): ChatMessageView {
    return {
      id: 'u1',
      role: 'user',
      text: '请看这两份材料',
      quote: '引用的内容',
      attachments: [image, file],
      createdAt: '2026-12-01T10:00:00.000Z',
      ...overrides,
    } as ChatMessageView
  }

  it('有附件：附件区在引用块上方；图片显示缩略图，文件显示文件名与大小', () => {
    const wrapper = mountWith(userMessage())
    const area = wrapper.find('[data-testid="message-attachments"]')
    expect(area.exists()).toBe(true)
    // 气泡里的顺序：附件区 → 引用块 → 正文
    const bubble = wrapper.find('.bg-blue-600').element
    expect(bubble.firstElementChild).toBe(area.element)
    expect(bubble.children[1]?.textContent).toContain('引用的内容')

    const thumbnail = area.find('img')
    expect(thumbnail.attributes('src')).toBe(image.thumbnail)
    expect(thumbnail.attributes('alt')).toBe('截图.webp')
    expect(area.text()).toContain('设定集.md')
    expect(area.text()).toContain('12 KB')
    wrapper.unmount()
  })

  it('点缩略图抛出 open-image 带图片引用；点文件标签抛出 open-file 带文件引用', async () => {
    const wrapper = mountWith(userMessage())
    await wrapper.find('[data-attachment-kind="image"]').trigger('click')
    await wrapper.find('[data-attachment-kind="file"]').trigger('click')
    expect(wrapper.emitted('open-image')).toEqual([[image]])
    expect(wrapper.emitted('open-file')).toEqual([[file]])
    wrapper.unmount()
  })

  it('只有附件没有文字（D8）：不渲染文字段落，附件区与时间戳照常', () => {
    const wrapper = mountWith(userMessage({ text: '', quote: undefined }))
    expect(wrapper.find('[data-testid="message-attachments"]').exists()).toBe(true)
    expect(wrapper.find('p.whitespace-pre-wrap.text-white').exists()).toBe(false)
    expect(wrapper.find('p.text-right').exists()).toBe(true)
    wrapper.unmount()
  })

  it('没有附件的消息（含旧会话无此字段）：不渲染附件区', () => {
    for (const overrides of [{ attachments: [] }, { attachments: undefined }]) {
      const wrapper = mountWith(userMessage(overrides))
      expect(wrapper.find('[data-testid="message-attachments"]').exists()).toBe(false)
      wrapper.unmount()
    }
  })
})
