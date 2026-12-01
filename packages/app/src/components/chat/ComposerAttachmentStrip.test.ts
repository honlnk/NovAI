// @vitest-environment happy-dom
/**
 * 预览条（《图片与文件上传施工计划》§6.2）：图片显示缩略图（处理完的是按钮，点开原图浮层）、
 * 文件显示「图标 + 文件名 + 大小」，各带删除按钮；有图片在处理时显示「处理中…」；
 * 当前模型不支持图片时图片上标出。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import ComposerAttachmentStrip from './ComposerAttachmentStrip.vue'
import type { ComposerAttachment } from '../../composables/useComposerAttachments'

/** 删除按钮（缩略图也是按钮，按无障碍标签区分） */
const REMOVE_BUTTON = 'button[aria-label^="移除附件"]'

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
    const removeButtons = wrapper.findAll(REMOVE_BUTTON)
    expect(removeButtons).toHaveLength(2)
    expect(removeButtons[0]!.attributes('aria-label')).toBe('移除附件：截图.png')
  })

  it('点删除按钮抛出这一项的 id，不触发预览', async () => {
    const wrapper = mountStrip([imageItem()])
    await wrapper.find(REMOVE_BUTTON).trigger('click')
    expect(wrapper.emitted('remove')).toEqual([['a1']])
    expect(wrapper.emitted('preview')).toBeUndefined()
  })

  it('点处理完的缩略图抛出这一项（取图由父组件做）；处理中的占位不是按钮', async () => {
    const item = imageItem()
    const wrapper = mountStrip([item, imageItem({ id: 'a3', processing: true, thumbnail: undefined })])

    const thumbnail = wrapper.find('button[aria-label="查看原图：截图.png"]')
    expect(thumbnail.attributes('title')).toBe('查看原图')
    expect(thumbnail.find('img').attributes('src')).toBe(item.thumbnail)
    // 图不许拖：输入卡片接着拖放，一拖又会被当成文件加回来
    expect(thumbnail.find('img').attributes('draggable')).toBe('false')
    await thumbnail.trigger('click')
    expect(wrapper.emitted('preview')).toEqual([[item]])

    // 处理中的那项只有占位和删除按钮，没有缩略图按钮
    const placeholder = wrapper.find('[data-attachment-id="a3"]')
    expect(placeholder.find('[data-testid="composer-attachment-thumbnail"]').exists()).toBe(false)
    expect(placeholder.find('img').exists()).toBe(false)
  })

  it('处理中的图片先放占位；有图片在处理时显示「处理中…」', () => {
    const wrapper = mountStrip([imageItem({ processing: true, thumbnail: undefined })], true)
    const item = wrapper.find('[data-attachment-state="processing"]')
    expect(item.exists()).toBe(true)
    expect(item.find('img').exists()).toBe(false)
    expect(wrapper.find('[role="status"]').text()).toBe('处理中…')
  })

  it('当前模型不支持图片：图片变淡并标出「当前模型不支持」，角标不挡点击；文件不受影响', () => {
    const wrapper = mountStrip([imageItem(), fileItem()], false, true)
    expect(wrapper.text()).toContain('当前模型不支持')
    const thumbnail = wrapper.find('[data-attachment-id="a1"] > button')
    expect(thumbnail.classes()).toContain('opacity-60')
    const badge = thumbnail.find('span')
    expect(badge.classes()).toContain('pointer-events-none')
    // 七个字在 56px 里折成两行完整显示：不截断，字号不低于全站下限 12px
    expect(badge.classes()).not.toContain('truncate')
    expect(badge.classes()).toContain('text-xs')
    expect(wrapper.find('[data-attachment-id="a2"] > div').classes()).not.toContain('opacity-60')
  })
})
