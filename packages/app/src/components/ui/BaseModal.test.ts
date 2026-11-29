// @vitest-environment happy-dom
/**
 * 通用弹窗外壳（移动端 UI 适配计划 §5.1、§6.2）：遮罩默认四边留白、底部取「留白与安全区的较大值」；
 * 内容区限高到遮罩内边，不出屏幕；使用方传入的遮罩类替换默认留白；
 * 只有点到遮罩自身才关闭（点到内容不关），可以整体关掉遮罩关闭。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import BaseModal from './BaseModal.vue'

/** 遮罩的底部留白：手机上 12px、宽屏 24px，有底部横条的设备上取安全区 */
const BACKDROP_BOTTOM = 'pb-[max(0.75rem,env(safe-area-inset-bottom))]'
const BACKDROP_BOTTOM_WIDE = 'sm:pb-[max(1.5rem,env(safe-area-inset-bottom))]'

let wrapper: ReturnType<typeof mount> | undefined

function mountModal(props: Record<string, unknown> = {}) {
  wrapper = mount(BaseModal, {
    props: { isOpen: true, ...props },
    slots: { default: '<p class="content">内容</p>' },
  })
  return wrapper
}

/** 遮罩与内容区都传送到了页面根节点下 */
const backdrop = () => document.body.querySelector<HTMLElement>('[role="presentation"]')
const section = () => document.body.querySelector<HTMLElement>('[role="dialog"]')

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

describe('BaseModal 弹窗外壳', () => {
  it('遮罩默认四边留白，底部取留白与安全区的较大值', () => {
    mountModal()
    const classes = backdrop()!.classList
    expect(classes).toContain('bg-black/50')
    expect(classes).toContain('p-3')
    expect(classes).toContain('sm:p-6')
    expect(classes).toContain(BACKDROP_BOTTOM)
    expect(classes).toContain(BACKDROP_BOTTOM_WIDE)
  })

  it('内容区限高到遮罩内边，并与使用方传入的类合在一起', () => {
    mountModal({ contentClass: 'max-w-4xl rounded-lg bg-white' })
    const classes = section()!.classList
    expect(classes).toContain('max-h-full')
    expect(classes).toContain('w-full')
    expect(classes).toContain('max-w-4xl')
    expect(classes).toContain('rounded-lg')
    expect(section()!.querySelector('.content')?.textContent).toBe('内容')
  })

  it('使用方传入遮罩类时替换默认留白', () => {
    mountModal({ backdropClass: 'bg-black/40 px-3', zClass: 'z-[60]' })
    const classes = backdrop()!.classList
    expect(classes).toContain('bg-black/40')
    expect(classes).toContain('px-3')
    expect(classes).not.toContain('p-3')
    expect(classes).not.toContain(BACKDROP_BOTTOM)
    expect(classes).toContain('z-[60]')
  })

  it('默认层级 z-50，内容区带对话框语义', () => {
    mountModal({ ariaLabelledby: 'title-id' })
    expect(backdrop()!.classList).toContain('z-50')
    expect(section()!.getAttribute('aria-modal')).toBe('true')
    expect(section()!.getAttribute('aria-labelledby')).toBe('title-id')
  })

  it('点到遮罩自身关闭，点到内容不关闭', async () => {
    const modal = mountModal()
    await section()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(modal.emitted('close')).toBeUndefined()
    await backdrop()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(modal.emitted('close')).toHaveLength(1)
  })

  it('关掉遮罩关闭后，点到遮罩也不关闭', async () => {
    const modal = mountModal({ closeOnBackdrop: false })
    await backdrop()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(modal.emitted('close')).toBeUndefined()
  })

  it('未打开时页面里没有遮罩', () => {
    mountModal({ isOpen: false })
    expect(backdrop()).toBeNull()
    expect(section()).toBeNull()
  })
})
