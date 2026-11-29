type KeyboardLikeEvent = Pick<
  KeyboardEvent,
  'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'isComposing' | 'keyCode'
>

/** IME 判定只需要组合态两个字段（更窄的形参让部分事件的调用方也能复用） */
type CompositionLikeEvent = Pick<KeyboardEvent, 'isComposing' | 'keyCode'>

export function isImeComposing(event: CompositionLikeEvent): boolean {
  return event.isComposing || event.keyCode === 229
}

export function shouldSubmitOnEnter(event: KeyboardLikeEvent): boolean {
  return event.key === 'Enter' && !event.shiftKey && !isImeComposing(event)
}

/**
 * 主输入设备是否为触摸（`(pointer: coarse)` 媒体查询，移动端 UI 适配计划 §1.1）。
 * 只读判定、集中一处：按键解析、输入区文案、接管面板提示都从这里取，不加「手机模式」开关。
 * 没有窗口或没有媒体查询的环境（happy-dom 等）按鼠标键盘处理。
 */
export function isTouchPrimaryInput(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(pointer: coarse)').matches
}

export interface SubmitModeOptions {
  /** 主输入设备为触摸：软键盘的回车是换行键，裸 Enter 不发送也不排队 */
  touch?: boolean
}

/**
 * 发送模式解析（照 dsh resolveSubmitMode）：
 * - Enter → submit（空闲=直接发送；运行中=排队进 QueueDock）
 * - Ctrl/Cmd+Enter → steer（插话，下一 step 边界生效）
 * - Shift+Enter / 输入法组合中 / 其他键 → null（不发送）
 * - 触屏（options.touch）：裸 Enter → null（交给编辑器换行）；Ctrl/Cmd+Enter 仍是 steer
 */
export type SubmitMode = 'submit' | 'steer'

export function resolveSubmitMode(
  event: KeyboardLikeEvent,
  options: SubmitModeOptions = {},
): SubmitMode | null {
  if (event.key !== 'Enter' || event.shiftKey || isImeComposing(event)) {
    return null
  }
  if (event.ctrlKey || event.metaKey) {
    return 'steer'
  }
  return options.touch ? null : 'submit'
}

/**
 * 斜杠命令菜单 / @大纲 / #技能 弹层是否用回车确认选中项：方向键加回车是键盘操作，
 * 触屏上这些菜单用点按选择，软键盘弹出时回车仍是用户的换行键。
 */
export function shouldConfirmPopupOnEnter(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey'>,
  options: SubmitModeOptions = {},
): boolean {
  return event.key === 'Enter' && !event.shiftKey && !options.touch
}

/**
 * IME 组字期（含 Safari compositionend 后尾窗）按键放行时，是否需要吞掉浏览器默认行为。
 *
 * contenteditable 的 Enter 默认会插入新段落：组字期/尾窗放行后若不拦截，
 * Lexical 会在编辑器里留下一个游离空段（「发送残行」的根因）。因此 Enter
 * （非 Shift+Enter）在放行分支里也要 preventDefault；Shift+Enter 的换行
 * 默认行为保留，输入法导航键不动。
 */
export function shouldBlockImeDefault(event: Pick<KeyboardEvent, 'key' | 'shiftKey'>): boolean {
  return event.key === 'Enter' && !event.shiftKey
}
