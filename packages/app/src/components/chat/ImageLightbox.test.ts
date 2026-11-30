// @vitest-environment happy-dom
/**
 * 原图浮层（《图片与文件上传施工计划》D13）：按会话读原图并显示；读不到时在浮层里说明原因；
 * 点遮罩、点关闭按钮、按 Esc 都关闭；image 为 null 时不渲染。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { ImageAttachmentRef } from '@novai/core/types/chat'

import { readAttachmentImage } from '@novai/core/services/attachment-service'
import ImageLightbox from './ImageLightbox.vue'

vi.mock('@novai/core/services/attachment-service', () => ({
  readAttachmentImage: vi.fn(),
}))

const mockedRead = vi.mocked(readAttachmentImage)

const IMAGE: ImageAttachmentRef = {
  type: 'image',
  path: '.novel/attachments/s1/a.png',
  mediaType: 'image/png',
  fileName: 'a.png',
  width: 1200,
  height: 800,
  thumbnail: 'data:image/png;base64,dGh1bWJuYWls',
}

function mountLightbox(image: ImageAttachmentRef | null) {
  return mount(ImageLightbox, {
    props: { projectId: 'p1', sessionId: 's1', image },
    attachTo: document.body,
  })
}

beforeEach(() => {
  mockedRead.mockReset()
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('ImageLightbox', () => {
  it('image 为 null 时不渲染浮层', () => {
    const wrapper = mountLightbox(null)
    expect(document.querySelector('[data-testid="image-lightbox"]')).toBeNull()
    wrapper.unmount()
  })

  it('按项目、会话和图片引用读原图，成功后显示', async () => {
    mockedRead.mockResolvedValue('data:image/png;base64,full')
    const wrapper = mountLightbox(IMAGE)
    await flushPromises()

    expect(mockedRead).toHaveBeenCalledWith('p1', 's1', IMAGE)
    const img = document.querySelector('[data-testid="image-lightbox"] img')!
    expect(img.getAttribute('src')).toBe('data:image/png;base64,full')
    wrapper.unmount()
  })

  it('读取失败时显示「图片文件不存在或已被删除」', async () => {
    mockedRead.mockRejectedValue(new Error('图片文件不存在或已被删除'))
    const wrapper = mountLightbox(IMAGE)
    await flushPromises()

    const alert = document.querySelector('[data-testid="image-lightbox"] [role="alert"]')!
    expect(alert.textContent).toBe('图片文件不存在或已被删除')
    wrapper.unmount()
  })

  it('点遮罩、点关闭按钮、按 Esc 都关闭', async () => {
    mockedRead.mockResolvedValue('data:image/png;base64,full')
    const wrapper = mountLightbox(IMAGE)
    await flushPromises()

    // 浮层挂在 body 上（Teleport），从 document 里找
    ;(document.querySelector('[role="dialog"]') as HTMLElement).click()
    ;(document.querySelector('[aria-label="关闭"]') as HTMLElement).click()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(3)
    wrapper.unmount()
  })

  it('关了又开时，晚到的旧结果不覆盖新图', async () => {
    let resolveFirst: (url: string) => void = () => {}
    mockedRead.mockImplementationOnce(() => new Promise<string>((resolve) => { resolveFirst = resolve }))
    const wrapper = mountLightbox(IMAGE)
    await wrapper.setProps({ image: null })
    mockedRead.mockResolvedValueOnce('data:image/png;base64,second')
    await wrapper.setProps({ image: { ...IMAGE, path: '.novel/attachments/s1/b.png', fileName: 'b.png' } })
    await flushPromises()
    resolveFirst('data:image/png;base64,first')
    await flushPromises()

    const img = document.querySelector('[data-testid="image-lightbox"] img')!
    expect(img.getAttribute('src')).toBe('data:image/png;base64,second')
    wrapper.unmount()
  })
})
