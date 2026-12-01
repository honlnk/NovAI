// @vitest-environment happy-dom
/**
 * 原图浮层（《图片与文件上传施工计划》D13）：按会话读已发送的原图并显示，预览条里的图（还没落盘）
 * 直接显示数据链接；读不到时在浮层里说明原因；
 * 看图交互（借鉴 gpt-image-studio 的预览）：滚轮缩放以光标为锚点、按住拖动平移、双指缩放、双击复位、
 * 换图复位；点空白处、点关闭按钮、按 Esc 关闭，点图片和拖动过的按压不关闭；image 为 null 时不渲染。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import type { ImageAttachmentRef } from '@novai/core/types/chat'

import { readAttachmentImage } from '@novai/core/services/attachment-service'
import ImageLightbox from './ImageLightbox.vue'
import type { LightboxImage } from './lightbox-image'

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

/** 气泡里的图：已发送，只有路径引用 */
const sent = (image: ImageAttachmentRef): LightboxImage => ({ kind: 'sent', image })
/** 预览条里的图：还没发送，内容在内存里 */
const COMPOSER: Extract<LightboxImage, { kind: 'composer' }> = {
  kind: 'composer',
  fileName: '草稿.webp',
  dataUrl: 'data:image/webp;base64,ZHJhZnQ,',
}

function mountLightbox(image: LightboxImage | null) {
  return mount(ImageLightbox, {
    props: { projectId: 'p1', sessionId: 's1', image },
    attachTo: document.body,
  })
}

/** 浮层挂在 body 上（Teleport），都从 document 里找 */
function el(selector: string) {
  return document.querySelector(selector) as HTMLElement
}
const stage = () => el('[data-testid="image-lightbox-stage"]')

/**
 * 舞台矩形：happy-dom 的空 DOMRect 连 left/top 都是 NaN，量不了锚点，这里给一个中心在 (0,0) 的矩形，
 * 锚点坐标就等于「相对舞台中心的偏移」
 */
function zeroStageRect() {
  stage().getBoundingClientRect = () =>
    ({ x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }) as DOMRect
}

async function mountLoaded() {
  mockedRead.mockResolvedValue('data:image/png;base64,full')
  const wrapper = mountLightbox(sent(IMAGE))
  await flushPromises()
  zeroStageRect()
  return wrapper
}

/** 解析变换盒的 transform：scale(zoom) translate(panX px, panY px)；视图绑定要等下一次 DOM 更新 */
async function view() {
  await nextTick()
  const match = /scale\(([\d.]+)\) translate\((-?[\d.e+]+)px, (-?[\d.e+]+)px\)/.exec(
    el('[data-testid="image-lightbox-transform"]').style.transform,
  )
  if (!match) throw new Error('unexpected transform: ' + el('[data-testid="image-lightbox-transform"]').style.transform)
  return { zoom: Number(match[1]), panX: Number(match[2]), panY: Number(match[3]) }
}

function pointer(target: Element, type: string, id: number, x: number, y: number) {
  target.dispatchEvent(
    new PointerEvent(type, {
      pointerId: id,
      pointerType: 'mouse',
      button: 0,
      clientX: x,
      clientY: y,
      bubbles: true,
      cancelable: true,
    }),
  )
}

/** 在空白处按下、松开、点击 */
function tapStage(x: number, y: number) {
  pointer(stage(), 'pointerdown', 1, x, y)
  pointer(stage(), 'pointerup', 1, x, y)
  stage().click()
}

function wheel(deltaY: number, x: number, y: number) {
  // happy-dom 的 WheelEvent 继承的是 UIEvent，不带鼠标坐标（浏览器里继承 MouseEvent），这里补上
  const event = new WheelEvent('wheel', { deltaY, cancelable: true, bubbles: true })
  Object.defineProperty(event, 'clientX', { value: x })
  Object.defineProperty(event, 'clientY', { value: y })
  stage().dispatchEvent(event)
  return event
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
    const wrapper = await mountLoaded()

    expect(mockedRead).toHaveBeenCalledWith('p1', 's1', IMAGE)
    expect(el('[data-testid="image-lightbox"] img').getAttribute('src')).toBe('data:image/png;base64,full')
    expect(await view()).toEqual({ zoom: 1, panX: 0, panY: 0 })
    wrapper.unmount()
  })

  it('预览条里的图（还没发送）直接显示数据链接，不读盘；看图交互照常', async () => {
    const wrapper = mountLightbox(COMPOSER)
    await flushPromises()
    zeroStageRect()

    expect(mockedRead).not.toHaveBeenCalled()
    expect(el('[data-testid="image-lightbox"] img').getAttribute('src')).toBe(COMPOSER.dataUrl)
    expect(el('[data-testid="image-lightbox"] img').getAttribute('alt')).toBe('草稿.webp')
    expect(el('[data-testid="image-lightbox"]').getAttribute('aria-label')).toBe('查看原图：草稿.webp')

    wheel(-100, 200, 0)
    expect((await view()).zoom).toBeCloseTo(Math.exp(0.15), 3)

    // 从预览条里的图切到气泡里的图：换成读盘，视图复位
    mockedRead.mockResolvedValue('data:image/png;base64,full')
    await wrapper.setProps({ image: sent(IMAGE) })
    await flushPromises()
    expect(mockedRead).toHaveBeenCalledWith('p1', 's1', IMAGE)
    expect(el('[data-testid="image-lightbox"] img').getAttribute('src')).toBe('data:image/png;base64,full')
    expect(await view()).toEqual({ zoom: 1, panX: 0, panY: 0 })
    wrapper.unmount()
  })

  it('读取失败时显示「图片文件不存在或已被删除」', async () => {
    mockedRead.mockRejectedValue(new Error('图片文件不存在或已被删除'))
    const wrapper = mountLightbox(sent(IMAGE))
    await flushPromises()

    const alert = el('[data-testid="image-lightbox"] [role="alert"]')
    expect(alert.textContent).toBe('图片文件不存在或已被删除')
    wrapper.unmount()
  })

  it('点空白处、点关闭按钮、按 Esc 都关闭；点图片不关闭；拖动过的按压不关闭', async () => {
    const wrapper = await mountLoaded()

    // 点图片：按下在图片上，松开与 click 冒泡到舞台（指针捕获），不关
    pointer(el('[data-testid="image-lightbox"] img'), 'pointerdown', 1, 640, 360)
    pointer(stage(), 'pointerup', 1, 640, 360)
    stage().click()
    expect(wrapper.emitted('close')).toBeUndefined()

    // 在空白处拖了一下再松开：不算点击
    pointer(stage(), 'pointerdown', 2, 100, 100)
    pointer(stage(), 'pointermove', 2, 160, 100)
    pointer(stage(), 'pointerup', 2, 160, 100)
    stage().click()
    expect(wrapper.emitted('close')).toBeUndefined()

    tapStage(100, 100)
    el('[aria-label="关闭"]').click()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(3)
    wrapper.unmount()
  })

  it('滚轮缩放：向上滚放大、向下滚缩小，以光标为锚点，夹在 0.5–4 倍', async () => {
    const wrapper = await mountLoaded()

    // 在舞台中心右侧 200px 处放大一格：锚点底下的内容不动，图往左挪
    const event = wheel(-100, 200, 0)
    expect(event.defaultPrevented).toBe(true)
    const zoomedIn = await view()
    expect(zoomedIn.zoom).toBeCloseTo(Math.exp(0.15), 3)
    expect(zoomedIn.panX).toBeCloseTo(200 * (1 / zoomedIn.zoom - 1), 6)
    expect(zoomedIn.panY).toBe(0)

    // 同一位置缩小一格：回到原样
    wheel(100, 200, 0)
    expect(await view()).toEqual({ zoom: 1, panX: 0, panY: 0 })

    // 连滚到上限：停在 4 倍，再滚也不动、不漂移
    for (let i = 0; i < 40; i += 1) wheel(-100, 200, 0)
    const atMax = await view()
    expect(atMax.zoom).toBe(4)
    wheel(-100, 200, 0)
    expect(await view()).toEqual(atMax)

    // 连滚到下限：停在 0.5 倍
    for (let i = 0; i < 80; i += 1) wheel(100, 200, 0)
    expect((await view()).zoom).toBe(0.5)
    wrapper.unmount()
  })

  it('按住拖动平移：图片跟着指针走，松开结束；放大后拖 40px 屏幕上还是走 40px', async () => {
    const wrapper = await mountLoaded()

    pointer(stage(), 'pointerdown', 1, 100, 100)
    pointer(stage(), 'pointermove', 1, 160, 130)
    await nextTick()
    expect(await view()).toEqual({ zoom: 1, panX: 60, panY: 30 })
    expect(stage().className).toContain('cursor-grabbing')
    expect(el('[data-testid="image-lightbox-transform"]').className).not.toContain('transition-transform')

    pointer(stage(), 'pointerup', 1, 160, 130)
    await nextTick()
    expect(stage().className).not.toContain('cursor-grabbing')
    expect(el('[data-testid="image-lightbox-transform"]').className).toContain('transition-transform')

    // 放大后在屏幕上拖 40px：pan 记的是缩放前的量，所以是 40 / zoom
    wheel(-100, 0, 0)
    const { zoom, panX: before } = await view()
    pointer(stage(), 'pointerdown', 2, 0, 0)
    pointer(stage(), 'pointermove', 2, 40, 0)
    pointer(stage(), 'pointerup', 2, 40, 0)
    expect((await view()).panX).toBeCloseTo(before + 40 / zoom, 6)
    wrapper.unmount()
  })

  it('指针捕获失败（非活动指针会抛错）也不耽误拖动', async () => {
    const wrapper = await mountLoaded()
    stage().setPointerCapture = () => {
      throw new Error('No active pointer with the given id is found.')
    }

    pointer(stage(), 'pointerdown', 1, 100, 100)
    pointer(stage(), 'pointermove', 1, 150, 100)
    await nextTick()
    expect(stage().className).toContain('cursor-grabbing')
    expect(await view()).toEqual({ zoom: 1, panX: 50, panY: 0 })

    pointer(stage(), 'pointerup', 1, 150, 100)
    await nextTick()
    expect(stage().className).not.toContain('cursor-grabbing')
    wrapper.unmount()
  })

  it('双指缩放：两指间距拉大一倍就是 2 倍，中点底下的内容跟到新的中点；抬起一指后另一指接着拖', async () => {
    const wrapper = await mountLoaded()

    pointer(stage(), 'pointerdown', 1, 100, 100)
    pointer(stage(), 'pointerdown', 2, 200, 100)
    pointer(stage(), 'pointermove', 2, 300, 100)
    // 中点从 (150,100) 到 (200,100)：先平移 50，再以 (200,100) 为锚点放大到 2 倍：
    // panX = 50 + 200 × (1/2 − 1) = −50；panY = 0 + 100 × (1/2 − 1) = −50
    expect(await view()).toEqual({ zoom: 2, panX: -50, panY: -50 })

    pointer(stage(), 'pointerup', 1, 100, 100)
    pointer(stage(), 'pointermove', 2, 320, 110)
    expect(await view()).toEqual({ zoom: 2, panX: -40, panY: -45 })

    // 双指过后松开不算点击
    pointer(stage(), 'pointerup', 2, 320, 110)
    stage().click()
    expect(wrapper.emitted('close')).toBeUndefined()
    wrapper.unmount()
  })

  it('双击复位；换图时视图也复位', async () => {
    const wrapper = await mountLoaded()

    wheel(-100, 200, 0)
    pointer(stage(), 'pointerdown', 1, 0, 0)
    pointer(stage(), 'pointermove', 1, 30, 0)
    pointer(stage(), 'pointerup', 1, 30, 0)
    expect(await view()).not.toEqual({ zoom: 1, panX: 0, panY: 0 })

    // 真实浏览器里指针捕获会把 click / dblclick 的目标重定向到舞台，所以 dblclick 派在舞台上
    stage().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(await view()).toEqual({ zoom: 1, panX: 0, panY: 0 })

    wheel(-100, 200, 0)
    expect((await view()).zoom).toBeGreaterThan(1)
    await wrapper.setProps({ image: sent({ ...IMAGE, path: '.novel/attachments/s1/b.png', fileName: 'b.png' }) })
    await flushPromises()
    expect(await view()).toEqual({ zoom: 1, panX: 0, panY: 0 })
    wrapper.unmount()
  })

  it('原图还没读到时：滚轮与拖动不改视图，点空白处照常关闭', async () => {
    mockedRead.mockImplementation(() => new Promise<string>(() => {}))
    const wrapper = mountLightbox(sent(IMAGE))
    await flushPromises()
    zeroStageRect()

    wheel(-100, 0, 0)
    pointer(stage(), 'pointerdown', 1, 0, 0)
    pointer(stage(), 'pointermove', 1, 50, 0)
    pointer(stage(), 'pointerup', 1, 50, 0)
    expect(await view()).toEqual({ zoom: 1, panX: 0, panY: 0 })

    tapStage(300, 300)
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('关了又开时，晚到的旧结果不覆盖新图', async () => {
    let resolveFirst: (url: string) => void = () => {}
    mockedRead.mockImplementationOnce(() => new Promise<string>((resolve) => { resolveFirst = resolve }))
    const wrapper = mountLightbox(sent(IMAGE))
    await wrapper.setProps({ image: null })
    mockedRead.mockResolvedValueOnce('data:image/png;base64,second')
    await wrapper.setProps({ image: sent({ ...IMAGE, path: '.novel/attachments/s1/b.png', fileName: 'b.png' }) })
    await flushPromises()
    resolveFirst('data:image/png;base64,first')
    await flushPromises()

    expect(el('[data-testid="image-lightbox"] img').getAttribute('src')).toBe('data:image/png;base64,second')
    wrapper.unmount()
  })
})
