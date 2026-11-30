// @vitest-environment happy-dom
/**
 * 排队栏（移动端 UI 适配计划 §1.4）：窄屏消息换行最多 3 行、动作按钮组独占一行靠右、触屏下按钮
 * 视觉高度 32px 所在行 44px——happy-dom 量不到布局，这里断言类名；实际几何由应用内浏览器
 * 360×800 实测（见计划施工日志）。
 * 另含编辑重推导（技能包 UI/UX 施工计划 阶段 3，§3.2 显示/指令分离）：编辑提交按新草稿重新展开
 * 斜杠命令与 #技能 点名（与发送链路同序：slash 先、skill 后），发生任一展开时原草稿作为
 * displayLabel 回传。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { QueuedMessageView } from '@novai/core/services/types'
import type { AttachmentRef } from '@novai/core/types/chat'
import QueueDock from './QueueDock.vue'

function queuedMessage(overrides: Partial<QueuedMessageView> = {}): QueuedMessageView {
  return {
    id: 'q1',
    text: '排队中的消息',
    at: '2026-11-22T10:00:00Z',
    placement: 'queued',
    ...overrides,
  }
}

function mountDock(queue: QueuedMessageView[], skillNames: string[] = [], running = false) {
  return mount(QueueDock, {
    props: { queue, running, skillNames },
  })
}

type DockWrapper = ReturnType<typeof mountDock>

/** 行内编辑提交：点编辑 → 改文本 → Enter */
async function editAndSubmit(wrapper: DockWrapper, newText: string) {
  await wrapper.find('button[title="编辑"]').trigger('click')
  const input = wrapper.find('input')
  await input.setValue(newText)
  await input.trigger('keydown.enter')
}

describe('QueueDock 窄屏与触屏布局类名', () => {
  it('单条排队：消息文字窄屏换行最多 3 行；动作按钮组窄屏独占一行靠右，触屏行高 44px', () => {
    const wrapper = mountDock([queuedMessage({ displayLabel: '请把第二章改成旁观视角' })], [], true)

    const messageText = wrapper.findAll('span').find((span) => span.text() === '请把第二章改成旁观视角')!
    expect(messageText.classes()).toContain('max-sm:whitespace-normal')
    expect(messageText.classes()).toContain('max-sm:line-clamp-3')
    // 桌面仍单行截断
    expect(messageText.classes()).toContain('truncate')

    const buttons = wrapper.findAll('button')
    const group = buttons.find((button) => button.text() === '删除')!.element.parentElement!
    // 三个动作按钮同在一个组里：编辑 / 删除 / 立即插话
    expect([...group.querySelectorAll('button')].map((button) => button.textContent!.trim())).toEqual([
      '编辑',
      '删除',
      '立即插话',
    ])
    // 触屏下按钮间距 20px：给 44 档命中区的左右外扩让位（阶段 3）
    for (const name of ['max-sm:basis-full', 'max-sm:justify-end', 'pointer-coarse:min-h-11', 'pointer-coarse:gap-5']) {
      expect(group.classList.contains(name)).toBe(true)
    }
    for (const button of buttons) {
      expect(button.classes()).toContain('whitespace-nowrap')
      expect(button.classes()).toContain('pointer-coarse:min-h-8')
      // 视觉 32px 不变，命中区靠伪元素外扩：上下 6px、左右 10px
      expect(button.classes()).toContain('pointer-coarse:after:absolute')
      expect(button.classes()).toContain('pointer-coarse:after:-inset-x-2.5')
      expect(button.classes()).toContain('pointer-coarse:after:-inset-y-1.5')
    }
    wrapper.unmount()
  })

  it('排队栏窄屏限高 40dvh 内滚：展开多条时不把输入区顶出屏幕', async () => {
    const wrapper = mountDock([queuedMessage(), queuedMessage({ id: 'q2' })], [], true)
    // 多条默认折叠成计数头；点开后再量外层容器
    await wrapper.find('button').trigger('click')
    const dock = wrapper.findAll('div').find((div) => div.classes().includes('border-blue-100'))!
    for (const name of ['max-sm:max-h-[40dvh]', 'max-sm:overflow-y-auto', 'max-sm:overscroll-contain']) {
      expect(dock.classes()).toContain(name)
    }
    wrapper.unmount()
  })
})

describe('QueueDock 编辑重推导（#技能 点名）', () => {
  it('新草稿命中 #技能名 时重新展开：text 追加点名句，displayLabel 为原草稿', async () => {
    const wrapper = mountDock(
      [queuedMessage({ displayLabel: '#去AI味 帮我改这章' })],
      ['去AI味', '文风仿写'],
    )

    await editAndSubmit(wrapper, '#去AI味 帮我改这章')

    const edit = wrapper.emitted('edit')
    expect(edit).toHaveLength(1)
    const [id, text, displayLabel] = edit![0]!
    expect(id).toBe('q1')
    expect(text).toContain('（作者点名使用技能：去AI味。')
    expect(text).toContain('帮我改这章')
    expect(displayLabel).toBe('#去AI味 帮我改这章')
    wrapper.unmount()
  })

  it('未命中名单的 #话题标签 不展开：text 原样、displayLabel 缺省', async () => {
    const wrapper = mountDock([queuedMessage()], ['去AI味'])

    await editAndSubmit(wrapper, '#日常 闲聊一段')

    const [id, text, displayLabel] = wrapper.emitted('edit')![0]!
    expect(id).toBe('q1')
    expect(text).toBe('#日常 闲聊一段')
    expect(displayLabel).toBeUndefined()
    wrapper.unmount()
  })

  it('斜杠命令与 #技能 同现：slash 先展开、点名句追加其后', async () => {
    const wrapper = mountDock([queuedMessage()], ['去AI味'])
    // 用真实命令 label 取首个斜杠命令，避免硬编码命令名随词表漂移
    const { SLASH_COMMANDS, expandSlashCommand } = await import('../../constants/slash-commands')
    const label = SLASH_COMMANDS[0]!.label
    const draft = `${label} #去AI味`

    await editAndSubmit(wrapper, draft)

    const [, text, displayLabel] = wrapper.emitted('edit')![0] as [string, string, string | undefined]
    const slashOnly = expandSlashCommand(draft)
    expect(text.startsWith(slashOnly)).toBe(true)
    expect(text.endsWith('（作者点名使用技能：去AI味。请先用 LoadSkill 逐个加载，再按技能方法完成本条请求。）')).toBe(true)
    expect(displayLabel).toBe(draft)
    wrapper.unmount()
  })
})

describe('QueueDock 附件计数（图片与文件上传施工计划 D10）', () => {
  const attachments: AttachmentRef[] = [
    {
      type: 'image',
      path: '.novel/attachments/session-1/截图.webp',
      mediaType: 'image/webp',
      fileName: '截图.webp',
      width: 1200,
      height: 800,
      thumbnail: 'data:image/png;base64,dGh1bWJuYWls',
    },
    { type: 'file', path: 'references/设定集.md', fileName: '设定集.md', size: 12288 },
  ]

  it('带附件的排队消息：位置徽标之后、文字之前显示图标与数量，悬停列出文件名', () => {
    const wrapper = mountDock([queuedMessage({ text: '请查看我上传的附件。', attachments })])
    const count = wrapper.find('[data-testid="queue-attachment-count"]')
    expect(count.exists()).toBe(true)
    expect(count.text()).toBe('2')
    expect(count.attributes('title')).toBe('截图.webp、设定集.md')
    expect(count.find('svg').exists()).toBe(true)
    // 行内顺序：位置徽标（0）→ 附件计数（1）→ 消息文字（2）
    const row = count.element.parentElement!
    expect([...row.children].indexOf(count.element)).toBe(1)
    expect(row.children[2]?.textContent).toBe('请查看我上传的附件。')
    wrapper.unmount()
  })

  it('没有附件的排队消息：不显示计数', () => {
    const wrapper = mountDock([queuedMessage()])
    expect(wrapper.find('[data-testid="queue-attachment-count"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
