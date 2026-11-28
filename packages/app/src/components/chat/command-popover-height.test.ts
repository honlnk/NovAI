// @vitest-environment happy-dom
/**
 * 输入区命令弹层限高（斜杠命令、@ 大纲、# 技能——移动端 UI 适配计划阶段 4 门禁实测的补充）：
 * 挂载后按输入区外壳上沿到可视区顶的余量写限高变量，根节点的类名把它与像素上限、视口比例取小；
 * 视口或可视区变化时重量，卸载时摘掉监听。限高生效时收缩的是列表——根节点是纵向弹性布局，
 * 列表可收缩并自己滚动，表头与底部提示不收缩。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

import type { ProjectFileNodeView, SkillView } from '@novai/core/services/types'

import OutlineCommandPopover from './OutlineCommandPopover.vue'
import SlashCommandMenu from './SlashCommandMenu.vue'
import SkillCommandPopover from './SkillCommandPopover.vue'
import { useCommandPopoverMaxHeight } from './command-popover-height'

const originalOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent')
const originalVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')

/** 输入区外壳（弹层的定位祖先）上沿的屏幕纵坐标 */
let composerTop = 0

function mockComposerTop(top: number) {
  composerTop = top
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get: () => ({ getBoundingClientRect: () => ({ top: composerTop }) as DOMRect }),
  })
}

/** 可视区（软键盘只压缩可视区时顶边不在布局区顶）；记下注册、摘掉的监听 */
function mockVisualViewport(offsetTop: number) {
  const viewport = {
    offsetTop,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }
  Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true })
  return viewport
}

const roomOf = (el: Element) => (el as HTMLElement).style.getPropertyValue('--popover-room')

afterEach(() => {
  if (originalOffsetParent) {
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', originalOffsetParent)
  } else {
    delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent
  }
  if (originalVisualViewport) {
    Object.defineProperty(window, 'visualViewport', originalVisualViewport)
  } else {
    delete (window as { visualViewport?: unknown }).visualViewport
  }
  vi.restoreAllMocks()
})

/** 用限高组合函数的最小宿主：一个带根节点的弹层 */
const PopoverHost = defineComponent({
  setup() {
    const root = ref<HTMLElement | null>(null)
    const style = useCommandPopoverMaxHeight(root)
    return () => h('div', { ref: root, class: 'popover', style: style.value }, '弹层')
  },
})

describe('useCommandPopoverMaxHeight 命令弹层限高', () => {
  it('挂载后按输入区外壳上方的余量写限高变量（留出弹层与外壳的间距）', async () => {
    mockComposerTop(214)
    const wrapper = mount(PopoverHost, { attachTo: document.body })
    await flushPromises()

    expect(roomOf(wrapper.element)).toBe('202px')
  })

  it('余量充足：写到档位菜单的上限，不收紧类名里原有的像素上限与视口比例', async () => {
    mockComposerTop(720)
    const wrapper = mount(PopoverHost, { attachTo: document.body })
    await flushPromises()

    expect(roomOf(wrapper.element)).toBe('360px')
  })

  it('极矮时保底 120px，列表仍可滚动', async () => {
    mockComposerTop(20)
    const wrapper = mount(PopoverHost, { attachTo: document.body })
    await flushPromises()

    expect(roomOf(wrapper.element)).toBe('120px')
  })

  it('视口变化时重量', async () => {
    mockComposerTop(214)
    const wrapper = mount(PopoverHost, { attachTo: document.body })
    await flushPromises()
    expect(roomOf(wrapper.element)).toBe('202px')

    composerTop = 720
    window.dispatchEvent(new Event('resize'))
    await nextTick()

    expect(roomOf(wrapper.element)).toBe('360px')
  })

  it('软键盘只压缩可视区时：按可视区顶算，可视区变化时重量', async () => {
    mockComposerTop(500)
    const viewport = mockVisualViewport(300)
    const wrapper = mount(PopoverHost, { attachTo: document.body })
    await flushPromises()
    expect(viewport.addEventListener).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(roomOf(wrapper.element)).toBe('188px')

    // 收起软键盘：可视区顶回到布局区顶（余量超过档位菜单的上限，按上限算）
    viewport.offsetTop = 0
    vi.mocked(viewport.addEventListener).mock.calls[0]![1](new Event('resize'))
    await nextTick()

    expect(roomOf(wrapper.element)).toBe('360px')
  })

  it('卸载时摘掉视口与可视区的监听', async () => {
    mockComposerTop(214)
    const viewport = mockVisualViewport(0)
    const removeWindowListener = vi.spyOn(window, 'removeEventListener')
    const wrapper = mount(PopoverHost, { attachTo: document.body })
    await flushPromises()

    wrapper.unmount()

    expect(removeWindowListener).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(viewport.removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function))
  })
})

const OUTLINE: ProjectFileNodeView = { name: '三幕剧.md', path: 'prompts/outlines/三幕剧.md', kind: 'file' }

function skill(name: string, description: string): SkillView {
  return { name, description, directory: `skills/${name}`, skillFilePath: `skills/${name}/SKILL.md`, files: [], warnings: [] }
}

const POPOVERS = [
  {
    name: '斜杠命令',
    cap: 340,
    mountPopover: () => mount(SlashCommandMenu, { props: { query: '' }, attachTo: document.body }),
  },
  {
    name: '@ 大纲',
    cap: 360,
    mountPopover: () =>
      mount(OutlineCommandPopover, {
        props: { outlines: [OUTLINE], activeOutlinePath: null, query: '' },
        attachTo: document.body,
      }),
  },
  {
    name: '# 技能',
    cap: 360,
    mountPopover: () =>
      mount(SkillCommandPopover, { props: { skills: [skill('去AI味', '消除机翻腔')], query: '' }, attachTo: document.body }),
  },
]

describe('三个命令弹层的接线', () => {
  it.each(POPOVERS)('$name：限高把余量与原有上限取小；限高生效时收缩的是列表，表头与底部提示不动', async ({ cap, mountPopover }) => {
    mockComposerTop(214)
    const wrapper = mountPopover()
    await flushPromises()

    const root = wrapper.element
    expect(roomOf(root)).toBe('202px')
    expect(root.classList).toContain('flex')
    expect(root.classList).toContain('flex-col')
    expect(root.classList).toContain(`max-h-[min(${cap}px,56dvh,var(--popover-room,100dvh))]`)

    const list = root.querySelector('ul')!
    expect(list.classList).toContain('min-h-0')
    expect(list.classList).toContain('overflow-y-auto')
    expect(root.lastElementChild!.classList).toContain('shrink-0')
    // 斜杠命令菜单在列表前还有一行表头
    expect(list.previousElementSibling?.classList.contains('shrink-0') ?? true).toBe(true)
  })
})
