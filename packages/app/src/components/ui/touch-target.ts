/**
 * 触屏触点外扩（移动端 UI 适配计划 §4.3、§1.6）：触屏下小控件的命中区不小于 44×44 CSS px。
 *
 * 做法是逐元素的工具类，不进全局样式——触屏下（`pointer-coarse:`，即主输入 `(pointer: coarse)`）
 * 给元素加定位和一个铺开的 `::after` 伪元素。视觉尺寸不变，只有命中区变大。
 * 只在放得下的方向外扩：左右有相邻可点目标（间距 8px）时不横向外扩，避免命中区互相压到。
 *
 * 体检脚本 packages/app/scripts/mobile-ui-audit.js 按「元素矩形 + 伪元素外扩矩形」量命中区。
 */

/**
 * 主操作按钮（发送／排队发送、插话、停止、同意执行、拒绝、提交回答、跳过问题）：
 * 触屏下视觉高度 40px（定高、内容垂直居中），上下各外扩 2px → 命中区 44px 高。
 * 用法定高覆盖原有的 py-*：py-0 的层叠顺序在 py-1.5 之后（pointer-coarse 规则靠后）。
 */
export const TOUCH_PRIMARY_BUTTON =
  'pointer-coarse:relative pointer-coarse:inline-flex pointer-coarse:h-10 pointer-coarse:items-center pointer-coarse:py-0 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-top-0.5 pointer-coarse:after:-bottom-0.5'

/**
 * 档位按钮（权限档位、思考强度：视觉高度 30px 不变）：上下各外扩 7px → 命中区 44px 高。
 * 左右不外扩——同一行里紧挨着别的按钮。
 */
export const TOUCH_PICKER_TRIGGER =
  'pointer-coarse:relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-top-[7px] pointer-coarse:after:-bottom-[7px]'
