import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isImeComposing,
  isTouchPrimaryInput,
  resolveSubmitMode,
  shouldBlockImeDefault,
  shouldConfirmPopupOnEnter,
  shouldSubmitOnEnter,
} from './keyboard'

function keyEvent(overrides: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    key: '',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    keyCode: 0,
    ...overrides,
  } as KeyboardEvent
}

describe('keyboard helpers', () => {
  it('detects IME composition events', () => {
    expect(isImeComposing(keyEvent({ isComposing: true }))).toBe(true)
    expect(isImeComposing(keyEvent({ keyCode: 229 }))).toBe(true)
    expect(isImeComposing(keyEvent({ isComposing: false, keyCode: 13 }))).toBe(false)
  })

  it('submits only for a plain Enter outside IME composition', () => {
    expect(shouldSubmitOnEnter(keyEvent({ key: 'Enter' }))).toBe(true)
    expect(shouldSubmitOnEnter(keyEvent({ key: 'Enter', shiftKey: true }))).toBe(false)
    expect(shouldSubmitOnEnter(keyEvent({ key: 'Enter', isComposing: true }))).toBe(false)
    expect(shouldSubmitOnEnter(keyEvent({ key: 'Enter', keyCode: 229 }))).toBe(false)
  })

  it('resolveSubmitMode：Enter=submit、Ctrl/Cmd+Enter=steer、Shift+Enter/IME=不发送（文档 4 S5）', () => {
    expect(resolveSubmitMode(keyEvent({ key: 'Enter' }))).toBe('submit')
    expect(resolveSubmitMode(keyEvent({ key: 'Enter', ctrlKey: true }))).toBe('steer')
    expect(resolveSubmitMode(keyEvent({ key: 'Enter', metaKey: true }))).toBe('steer')
    expect(resolveSubmitMode(keyEvent({ key: 'Enter', shiftKey: true }))).toBeNull()
    expect(resolveSubmitMode(keyEvent({ key: 'Enter', isComposing: true }))).toBeNull()
    expect(resolveSubmitMode(keyEvent({ key: 'Enter', keyCode: 229 }))).toBeNull()
    expect(resolveSubmitMode(keyEvent({ key: 'a' }))).toBeNull()
    expect(resolveSubmitMode(keyEvent({ key: 'Tab' }))).toBeNull()
  })

  it('shouldBlockImeDefault：IME 放行分支吞掉 Enter 默认换段，保留 Shift+Enter 换行', () => {
    // 发送残行根因：组字期/尾窗 Enter 不拦截会让 contenteditable 插入游离空段
    expect(shouldBlockImeDefault({ key: 'Enter', shiftKey: false })).toBe(true)
    expect(shouldBlockImeDefault({ key: 'Enter', shiftKey: true })).toBe(false)
    expect(shouldBlockImeDefault({ key: 'a', shiftKey: false })).toBe(false)
    expect(shouldBlockImeDefault({ key: 'ArrowDown', shiftKey: false })).toBe(false)
  })
})

describe('触屏回车换行（移动端 UI 适配计划 1.1）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('触屏下裸 Enter 不发送也不排队（交给编辑器换行）；Ctrl/Cmd+Enter 仍是插话', () => {
    expect(resolveSubmitMode(keyEvent({ key: 'Enter' }), { touch: true })).toBeNull()
    expect(resolveSubmitMode(keyEvent({ key: 'Enter', ctrlKey: true }), { touch: true })).toBe('steer')
    expect(resolveSubmitMode(keyEvent({ key: 'Enter', metaKey: true }), { touch: true })).toBe('steer')
    // Shift+Enter / 输入法组合中 / 其他键：触屏与非触屏一致，都不发送
    expect(resolveSubmitMode(keyEvent({ key: 'Enter', shiftKey: true }), { touch: true })).toBeNull()
    expect(resolveSubmitMode(keyEvent({ key: 'Enter', isComposing: true }), { touch: true })).toBeNull()
    expect(resolveSubmitMode(keyEvent({ key: 'Enter', keyCode: 229 }), { touch: true })).toBeNull()
    expect(resolveSubmitMode(keyEvent({ key: 'a' }), { touch: true })).toBeNull()
  })

  it('非触屏分支回归：touch 缺省与显式 false 都保持 Enter=submit', () => {
    expect(resolveSubmitMode(keyEvent({ key: 'Enter' }))).toBe('submit')
    expect(resolveSubmitMode(keyEvent({ key: 'Enter' }), { touch: false })).toBe('submit')
    expect(resolveSubmitMode(keyEvent({ key: 'Enter', ctrlKey: true }), { touch: false })).toBe('steer')
  })

  it('弹层回车确认：鼠标键盘确认选中项，触屏放行（回车仍是换行键）', () => {
    expect(shouldConfirmPopupOnEnter({ key: 'Enter', shiftKey: false })).toBe(true)
    expect(shouldConfirmPopupOnEnter({ key: 'Enter', shiftKey: false }, { touch: false })).toBe(true)
    expect(shouldConfirmPopupOnEnter({ key: 'Enter', shiftKey: false }, { touch: true })).toBe(false)
    // Shift+Enter 与其他键任何设备都不确认
    expect(shouldConfirmPopupOnEnter({ key: 'Enter', shiftKey: true })).toBe(false)
    expect(shouldConfirmPopupOnEnter({ key: 'ArrowDown', shiftKey: false })).toBe(false)
  })

  it('isTouchPrimaryInput：只读 (pointer: coarse) 媒体查询；没有窗口或媒体查询时按鼠标键盘', () => {
    // 本文件跑在 node 环境：没有 window → 非触屏
    expect(typeof window).toBe('undefined')
    expect(isTouchPrimaryInput()).toBe(false)

    const matchMedia = vi.fn().mockReturnValue({ matches: true })
    vi.stubGlobal('window', { matchMedia })
    expect(isTouchPrimaryInput()).toBe(true)
    expect(matchMedia).toHaveBeenCalledWith('(pointer: coarse)')

    vi.stubGlobal('window', { matchMedia: vi.fn().mockReturnValue({ matches: false }) })
    expect(isTouchPrimaryInput()).toBe(false)

    vi.stubGlobal('window', {})
    expect(isTouchPrimaryInput()).toBe(false)
  })
})
