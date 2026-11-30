// @vitest-environment happy-dom
/**
 * 预览条（《图片与文件上传施工计划》§6.2）：图片显示缩略图、文件显示「图标 + 文件名 + 大小」，
 * 各带删除按钮；有图片在处理时显示「处理中…」；当前模型不支持图片时图片上标出。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import ComposerAttachmentStrip from './ComposerAttachmentStrip.vue'
import type { ComposerAttachment } from '../../composables/useComposerAttachments'

function imageItem(overrides: Partial<ComposerAttachment> = {}): ComposerAttachment {
  return {
    id: 'a1',
    type: 'image',
    fileName: '截图.png',
    processing: false,
    thumbnail: 'data:image/png;base64,dGh1bWJuYWls',
    width: 1200,
    height: 800,
    input: null,
    ...overrides,
  }
}

function fileItem(overrides: Partial<ComposerAttachment> = {}): ComposerAttachment {
  return { id: 'a2', type: 'file', fileName: '设定集.md', processing: false, size: 12288, input: null, ...overrides }
}

function mountStrip(items: ComposerAttachment[], processing = false, imageUnsupported = false) {
  return mount(ComposerAttachmentStrip, { props: { items, processing, imageUnsupported } })
}

describe('ComposerAttachmentStrip', () => {
  it('没有附件时不渲染', () => {
    const wrapper = mountStrip([])
    expect(wrapper.find('[data-testid="composer-attachment-strip"]').exists()).toBe(false)
  })

  it('图片显示缩略图，文件显示文件名与大小，各带删除按钮', () => {
    const wrapper = mountStrip([imageItem(), fileItem()])
    const strip = wrapper.find('[data-testid="composer-attachment-strip"]')
    expect(strip.exists()).toBe(true)
    const thumbnail = strip.find('img')
    expect(thumbnail.attributes('src')).toBe('data:image/png;base64,dGh1bWJuYWls')
    expect(thumbnail.attributes('alt')).toBe('截图.png')
    expect(strip.text()).toContain('设定集.md')
    expect(strip.text()).toContain('12 KB')
    const removeButtons = wrapper.findAll('button')
    expect(removeButtons).toHaveLength(2)
    expect(removeButtons[0]!.attributes('aria-label')).toBe('移除附件：截图.png')
  })

  it('点删除按钮抛出这一项的 id', async () => {
    const wrapper = mountStrip([imageItem()])
    await wrapper.find('button').trigger('click')
    expect(wrapper.emitted('remove')).toEqual([['a1']])
  })

  it('处理中的图片先放占位；有图片在处理时显示「处理中…」', () => {
    const wrapper = mountStrip([imageItem({ processing: true, thumbnail: undefined })], true)
    const item = wrapper.find('[data-attachment-state="processing"]')
    expect(item.exists()).toBe(true)
    expect(item.find('img').exists()).toBe(false)
    expect(wrapper.find('[role="status"]').text()).toBe('处理中…')
  })

  it('当前模型不支持图片：图片变淡并标出「当前模型不支持」，文件不受影响', () => {
    const wrapper = mountStrip([imageItem(), fileItem()], false, true)
    expect(wrapper.text()).toContain('当前模型不支持')
    expect(wrapper.find('[data-attachment-id="a1"] > div').classes()).toContain('opacity-60')
    expect(wrapper.find('[data-attachment-id="a2"] > div').classes()).not.toContain('opacity-60')
  })
})
