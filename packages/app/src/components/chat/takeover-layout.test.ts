// @vitest-environment happy-dom
/**
 * 输入区接管面板布局（移动端 UI 适配计划 §1.2、§1.3）：happy-dom 量不到布局，这里断言
 * 限高与内滚的类名、键盘提示在窄屏与触屏下的隐藏类名、按钮不折行——实际几何由应用内
 * 浏览器 360×800 / 360×500 实测（见计划施工日志）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'

import type { AskUserQuestionRequestView, FileChangeConfirmationView } from '@novai/core/services/types'
import { QUESTION_TAKEOVER_HINT, WRITE_ACTION_TAKEOVER_HINT } from '../../constants/composer-copy'
import {
  TAKEOVER_HINT_CLASS,
  TAKEOVER_PANEL_CLASS,
  TAKEOVER_SCROLL_CLASS,
} from './takeover-layout'
import QuestionTakeover from './QuestionTakeover.vue'
import WriteActionTakeover from './WriteActionTakeover.vue'

const OPTIONS = [
  { label: '李世民', description: '从主角眼中看' },
  { label: '魏征', description: '旁观者视角' },
]

const QUESTION = {
  header: '视角',
  question: '这段打斗用谁的视角来写？',
  multiSelect: false,
  options: OPTIONS,
} as unknown as AskUserQuestionRequestView

const RENAME = {
  kind: 'rename' as const,
  fromPath: 'chapters/第001章-东宫听讼.txt',
  toPath: 'chapters/第001章-东宫听讼-修改稿.txt',
}

const RENAME_CONFIRMATION = {
  id: 'cf-rename',
  toolName: 'RenameFile',
  title: '重命名章节',
  summary: '重命名 chapters/第001章-东宫听讼.txt',
  confirmation: RENAME,
} as unknown as FileChangeConfirmationView

function stubPointer(coarse: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    value: vi.fn().mockReturnValue({ matches: coarse }),
    configurable: true,
    writable: true,
  })
}

function mountQuestion() {
  return mount(QuestionTakeover, {
    props: { question: QUESTION },
    global: { plugins: [createPinia()] },
  })
}

function mountRename() {
  return mount(WriteActionTakeover, {
    props: { confirmation: RENAME_CONFIRMATION },
    global: { plugins: [createPinia()] },
  })
}

function classesOf(wrapper: VueWrapper, selector: string): string[] {
  return wrapper.find(selector).classes()
}

/** 面板限高 60dvh + 纵向排列 + 溢出裁切；内滚区可收缩、内部滚动、带滚动约束 */
function expectTakeoverFrame(wrapper: VueWrapper) {
  const panel = classesOf(wrapper, '.chat-input-card')
  for (const name of TAKEOVER_PANEL_CLASS.split(' ')) {
    expect(panel).toContain(name)
  }
  expect(panel).toContain('max-h-[60dvh]')

  const scroller = wrapper.find('[class*="overscroll-contain"]')
  for (const name of TAKEOVER_SCROLL_CLASS.split(' ')) {
    expect(scroller.classes()).toContain(name)
  }
  return scroller
}

describe('接管面板布局类名', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    stubPointer(false)
  })

  it('类名常量：限高用动态视口高度，提示在窄屏与触屏下都带隐藏类名', () => {
    expect(TAKEOVER_PANEL_CLASS).toContain('max-h-[60dvh]')
    expect(TAKEOVER_PANEL_CLASS).toContain('flex-col')
    expect(TAKEOVER_SCROLL_CLASS).toContain('overflow-y-auto')
    expect(TAKEOVER_SCROLL_CLASS).toContain('min-h-0')
    expect(TAKEOVER_SCROLL_CLASS).toContain('overscroll-contain')
    // 「非窄屏且非触屏」才显示 = 窄屏（< 640px）隐藏 + 触屏隐藏，两条只做隐藏、不互相覆盖
    expect(TAKEOVER_HINT_CLASS.split(' ')).toEqual(['max-sm:hidden', 'pointer-coarse:hidden'])
  })

  describe('Agent 提问接管面板', () => {
    it('标题与底部按钮在滚动区外，问题说明、选项、补充文本框在滚动区内', () => {
      stubPointer(false)
      const wrapper = mountQuestion()
      const scroller = expectTakeoverFrame(wrapper)

      // 滚动区内：问题说明、每个选项、补充文本框
      expect(scroller.text()).toContain(QUESTION.question)
      expect(scroller.findAll('label')).toHaveLength(OPTIONS.length)
      expect(scroller.find('textarea').exists()).toBe(true)

      // 滚动区外：标题行与底部按钮（跳过问题 / 提交回答）仍挂在面板根节点下
      const panel = wrapper.find('.chat-input-card')
      expect(panel.text()).toContain('Agent 提问')
      expect(panel.text()).toContain(QUESTION.header)
      const footerButtons = panel
        .findAll('button')
        .filter((button) => button.text() === '跳过问题' || button.text() === '提交回答')
      expect(footerButtons).toHaveLength(2)
      expect(scroller.findAll('button').map((button) => button.text())).not.toContain('提交回答')
      wrapper.unmount()
    })

    it('底部按钮文字不折行，按钮组靠右', () => {
      stubPointer(false)
      const wrapper = mountQuestion()
      const submit = wrapper.findAll('button').find((button) => button.text() === '提交回答')!
      const skip = wrapper.findAll('button').find((button) => button.text() === '跳过问题')!
      expect(submit.classes()).toContain('whitespace-nowrap')
      expect(skip.classes()).toContain('whitespace-nowrap')
      // 提示用 mr-auto 把按钮组顶到右侧：提示隐藏后整行仍靠右（justify-end）
      expect(submit.element.parentElement!.classList.contains('shrink-0')).toBe(true)
      expect(submit.element.parentElement!.parentElement!.classList.contains('justify-end')).toBe(true)
      wrapper.unmount()
    })

    it('键盘提示：鼠标键盘给出按键说明；触屏下文案为空', () => {
      stubPointer(false)
      const desktop = mountQuestion()
      const desktopHint = desktop.findAll('p').find((node) => node.text() === QUESTION_TAKEOVER_HINT)!
      expect(desktopHint.exists()).toBe(true)
      for (const name of TAKEOVER_HINT_CLASS.split(' ')) {
        expect(desktopHint.classes()).toContain(name)
      }
      desktop.unmount()

      stubPointer(true)
      const touch = mountQuestion()
      expect(touch.text()).not.toContain(QUESTION_TAKEOVER_HINT)
      // 触屏下提示节点仍在（文案为空 + 隐藏类名双保险）
      const emptyHints = touch.findAll('p').filter((node) => node.text() === '')
      expect(emptyHints.length).toBeGreaterThan(0)
      expect(emptyHints.every((node) => node.classes().includes('pointer-coarse:hidden'))).toBe(true)
      touch.unmount()
    })
  })

  describe('重命名／删除确认面板', () => {
    it('限高内滚；说明列有最小宽度，按钮组窄屏独占一行靠右', () => {
      stubPointer(false)
      const wrapper = mountRename()
      const scroller = expectTakeoverFrame(wrapper)
      expect(scroller.text()).toContain(RENAME.fromPath)
      expect(scroller.text()).toContain(RENAME.toPath)

      // 说明列：最小宽度 200px（不再被按钮组压成竖条）
      const textColumn = scroller.find('.min-w-\\[200px\\]')
      expect(textColumn.exists()).toBe(true)
      expect(textColumn.text()).toContain(RENAME_CONFIRMATION.summary)

      // 图标：宽屏独立一列、与标题顶对齐（窄屏隐藏）；窄屏并入标题行（宽屏隐藏）——
      // 360 宽下「图标 + 间距 + 说明列最小宽度」放不进一行，独立一列会被挤成单独一行
      const svgClasses = scroller.findAll('svg').map((svg) => svg.classes())
      expect(svgClasses.filter((names) => names.includes('max-sm:hidden'))).toHaveLength(1)
      const inlineIcon = svgClasses.find((names) => names.includes('max-sm:inline-block'))
      expect(inlineIcon).toContain('hidden')

      // 按钮组：窄屏独占一行（basis-full）+ 靠右（justify-end）；按钮文字不折行
      const buttonGroup = wrapper.findAll('button').find((button) => button.text() === '同意执行')!
        .element.parentElement!
      expect(buttonGroup.classList.contains('max-sm:basis-full')).toBe(true)
      expect(buttonGroup.classList.contains('justify-end')).toBe(true)
      // 窄屏吸底：面板限高内滚时（360×500 的长路径）「拒绝／同意执行」不被卷出可见区
      expect(buttonGroup.classList.contains('max-sm:sticky')).toBe(true)
      expect(buttonGroup.classList.contains('max-sm:bottom-0')).toBe(true)
      for (const label of ['拒绝', '同意执行']) {
        const button = wrapper.findAll('button').find((node) => node.text() === label)!
        expect(button.classes()).toContain('whitespace-nowrap')
      }
      wrapper.unmount()
    })

    it('键盘提示按输入方式切换，带窄屏与触屏隐藏类名', () => {
      stubPointer(false)
      const desktop = mountRename()
      const hint = desktop.findAll('p').find((node) => node.text() === WRITE_ACTION_TAKEOVER_HINT)!
      for (const name of TAKEOVER_HINT_CLASS.split(' ')) {
        expect(hint.classes()).toContain(name)
      }
      desktop.unmount()

      stubPointer(true)
      const touch = mountRename()
      expect(touch.text()).not.toContain(WRITE_ACTION_TAKEOVER_HINT)
      touch.unmount()
    })

    it('键盘行为保留：焦点不在按钮上时 Enter 同意、Escape 拒绝', async () => {
      stubPointer(false)
      const wrapper = mountRename()
      await wrapper.trigger('keydown', { key: 'Enter' })
      expect(wrapper.emitted('confirm')).toHaveLength(1)
      await wrapper.trigger('keydown', { key: 'Escape' })
      expect(wrapper.emitted('reject')).toHaveLength(1)
      // 焦点在按钮上时交给原生键盘行为，不重复触发
      await wrapper.findAll('button').find((node) => node.text() === '同意执行')!.trigger('keydown', { key: 'Enter' })
      expect(wrapper.emitted('confirm')).toHaveLength(1)
      wrapper.unmount()
    })
  })
})
