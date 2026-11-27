import { describe, expect, it } from 'vitest'
import {
  COMPOSER_COPY,
  composerPlaceholder,
  containsKeyName,
  questionTakeoverHint,
  writeActionTakeoverHint,
} from './composer-copy'
import { AGENT_ROLE_META } from './agent-roles'

const ROLE_PLACEHOLDER = AGENT_ROLE_META['element-manager'].inputPlaceholder!

describe('输入区文案按输入方式切换（移动端 UI 适配计划 1.5）', () => {
  it('四种组合各有文案，互不相同', () => {
    const variants = [
      composerPlaceholder({ running: false, touch: false }),
      composerPlaceholder({ running: false, touch: true }),
      composerPlaceholder({ running: true, touch: false }),
      composerPlaceholder({ running: true, touch: true }),
    ]
    expect(new Set(variants).size).toBe(4)
    expect(variants[0]).toBe(COMPOSER_COPY.idle.pointer)
    expect(variants[1]).toBe(COMPOSER_COPY.idle.touch)
    expect(variants[2]).toBe(COMPOSER_COPY.running.pointer)
    expect(variants[3]).toBe(COMPOSER_COPY.running.touch)
  })

  it('鼠标键盘文案保持现状（带按键说明）', () => {
    expect(composerPlaceholder({ running: false, touch: false })).toBe(
      '输入创作指令... (Enter 发送，Shift+Enter 换行；输入 @ 切换大纲)',
    )
    expect(composerPlaceholder({ running: true, touch: false })).toBe(
      'Agent 运行中：Enter 排队发送，Ctrl/Cmd+Enter 插话，Shift+Enter 换行',
    )
    // 特化角色：角色占位 + 按键说明
    expect(composerPlaceholder({ running: false, touch: false, rolePlaceholder: ROLE_PLACEHOLDER })).toBe(
      `${ROLE_PLACEHOLDER} (Enter 发送，Shift+Enter 换行)`,
    )
  })

  it('触屏文案不含任何按键名', () => {
    const touchVariants = [
      composerPlaceholder({ running: false, touch: true }),
      composerPlaceholder({ running: true, touch: true }),
      composerPlaceholder({ running: false, touch: true, rolePlaceholder: ROLE_PLACEHOLDER }),
      composerPlaceholder({ running: true, touch: true, rolePlaceholder: ROLE_PLACEHOLDER }),
      questionTakeoverHint({ touch: true }),
      writeActionTakeoverHint({ touch: true }),
    ]
    for (const text of touchVariants) {
      expect(containsKeyName(text)).toBe(false)
    }
  })

  it('触屏运行中占位直接说明排队与插话的区别', () => {
    expect(composerPlaceholder({ running: true, touch: true })).toContain('排队')
    expect(composerPlaceholder({ running: true, touch: true })).toContain('插话')
  })

  it('触屏下特化角色只显示角色占位，运行中同样以排队说明为准', () => {
    expect(composerPlaceholder({ running: false, touch: true, rolePlaceholder: ROLE_PLACEHOLDER })).toBe(
      ROLE_PLACEHOLDER,
    )
    expect(composerPlaceholder({ running: true, touch: true, rolePlaceholder: ROLE_PLACEHOLDER })).toBe(
      COMPOSER_COPY.running.touch,
    )
  })

  it('接管面板提示：鼠标键盘给出按键说明，触屏为空串（不显示）', () => {
    expect(questionTakeoverHint({ touch: false })).toBe('Enter 提交 · Escape 跳过 · 文本框内 Ctrl/Cmd+Enter 提交')
    expect(questionTakeoverHint({ touch: true })).toBe('')
    expect(writeActionTakeoverHint({ touch: false })).toBe('Enter 同意 · Escape 拒绝')
    expect(writeActionTakeoverHint({ touch: true })).toBe('')
  })

  it('按键名判定：Esc / Tab 等变体同样算按键名', () => {
    expect(containsKeyName('按 Esc 关闭')).toBe(true)
    expect(containsKeyName('Tab 切换')).toBe(true)
    expect(containsKeyName('Alt+组合')).toBe(true)
    expect(containsKeyName('输入创作指令...（输入 @ 切换大纲）')).toBe(false)
  })
})
