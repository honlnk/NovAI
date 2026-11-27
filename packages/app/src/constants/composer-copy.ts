/**
 * 输入区文案（移动端 UI 适配计划 §1.5）：按「空闲／运行中」×「鼠标键盘／触屏」四种组合给出。
 *
 * 触屏没有实体按键，软键盘的回车是换行键（发送、排队、插话用按钮）——触屏文案一律
 * 不出现按键名，改为直接说明「排队」与「插话」的区别。组件不再散写这些文案。
 */
export type ComposerInputKind = 'pointer' | 'touch'

/** 按键名：触屏文案里出现任何一个都算违规（单测据此把关） */
const KEY_NAME_PATTERN = /Enter|Shift|Esc|Ctrl|Cmd|Alt|Tab/

/** 提问接管面板底部提示（键盘操作说明；触屏不显示） */
export const QUESTION_TAKEOVER_HINT = 'Enter 提交 · Escape 跳过 · 文本框内 Ctrl/Cmd+Enter 提交'
/** 重命名／删除确认面板提示（键盘操作说明；触屏不显示） */
export const WRITE_ACTION_TAKEOVER_HINT = 'Enter 同意 · Escape 拒绝'

export const COMPOSER_COPY = {
  idle: {
    pointer: '输入创作指令... (Enter 发送，Shift+Enter 换行；输入 @ 切换大纲)',
    touch: '输入创作指令...（输入 @ 切换大纲）',
  },
  running: {
    pointer: 'Agent 运行中：Enter 排队发送，Ctrl/Cmd+Enter 插话，Shift+Enter 换行',
    touch: 'Agent 运行中：发送的消息会排队，点「插话」可在下一步前插入',
  },
} as const satisfies Record<'idle' | 'running', Record<ComposerInputKind, string>>

/** 鼠标键盘下拼在角色占位（如要素管理员）后面的按键说明 */
const ROLE_POINTER_KEY_HINT = ' (Enter 发送，Shift+Enter 换行)'

/**
 * 对话输入框的占位文案。
 *
 * @param input.running 智能体运行中（占位改为说明排队与插话）
 * @param input.touch 主输入设备是否为触摸（见 composables/keyboard.ts isTouchPrimaryInput）
 * @param input.rolePlaceholder 特化角色的占位前缀（不带按键说明，见 constants/agent-roles.ts）
 */
export function composerPlaceholder(input: {
  running: boolean
  touch: boolean
  rolePlaceholder?: string
}): string {
  const kind: ComposerInputKind = input.touch ? 'touch' : 'pointer'
  if (input.running) {
    return COMPOSER_COPY.running[kind]
  }
  const rolePlaceholder = input.rolePlaceholder
  if (!rolePlaceholder) {
    return COMPOSER_COPY.idle[kind]
  }
  return input.touch ? rolePlaceholder : `${rolePlaceholder}${ROLE_POINTER_KEY_HINT}`
}

/** 提问接管面板底部提示：触屏返回空串（面板不显示） */
export function questionTakeoverHint(input: { touch: boolean }): string {
  return input.touch ? '' : QUESTION_TAKEOVER_HINT
}

/** 重命名／删除确认面板提示：触屏返回空串（面板不显示） */
export function writeActionTakeoverHint(input: { touch: boolean }): string {
  return input.touch ? '' : WRITE_ACTION_TAKEOVER_HINT
}

/** 文案是否含按键名（单测用：触屏文案必须全部为 false） */
export function containsKeyName(text: string): boolean {
  return KEY_NAME_PATTERN.test(text)
}
