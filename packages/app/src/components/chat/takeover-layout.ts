/**
 * 输入区接管面板（Agent 提问 / 重命名删除确认）的布局类名（移动端 UI 适配计划 §1.2、§1.3）。
 *
 * 两块面板与当初的输入区缺陷同一个根因：一行里塞了文字和按钮组，文字列允许被压到零宽，
 * 手机上整块超出屏幕。做法只用样式、不走脚本量高：
 * - 面板限高为动态视口的 60%，内部纵向排列——标题与底部按钮固定，中间内容在面板内滚动；
 * - 键盘操作提示只在「非窄屏且非触屏」显示（触屏文案见 constants/composer-copy.ts）。
 *
 * 类名集中在此，组件与布局测试共用同一份——happy-dom 量不到布局，靠类名断言加应用内浏览器实测。
 */

/** 面板根节点：与 chat-input-card 叠加，限高 + 纵向排列 + 溢出裁切（滚动交给内层） */
export const TAKEOVER_PANEL_CLASS = 'flex max-h-[60dvh] flex-col overflow-hidden'

/** 面板内滚动区：可收缩、内部纵向滚动；滚动约束让内容滚到头时不串到底下的页面 */
export const TAKEOVER_SCROLL_CLASS = 'min-h-0 flex-1 overflow-y-auto overscroll-contain'

/** 键盘操作提示：窄屏（视口宽 < 640px）与触屏（主输入 pointer: coarse）都不显示 */
export const TAKEOVER_HINT_CLASS = 'max-sm:hidden pointer-coarse:hidden'
