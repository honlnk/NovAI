/**
 * 触屏触点外扩（移动端 UI 适配计划 §4.3、§1.6）：触屏下小控件的命中区不小于 44×44 CSS px。
 *
 * 做法是逐元素的工具类，不进全局样式——触屏下（`pointer-coarse:`，即主输入 `(pointer: coarse)`）
 * 给元素加定位和一个铺开的 `::after` 伪元素。视觉尺寸不变，只有命中区变大。
 * 只在放得下的方向外扩：左右有相邻可点目标（间距 8px）时不横向外扩，避免命中区互相压到。
 * 一行里紧挨着邻居的图标按钮外扩必然压到邻居，改成加大按钮自身的内边距（见下面几个图标按钮常量）。
 *
 * 伪元素以元素的内边距盒定位，边框不占外扩的长度：算外扩量时要把边框补上
 * （带 1px 边框的按钮要多扩 2px 才够 44，阶段 3 触屏仿真量出来的）。
 *
 * 体检脚本 packages/app/scripts/mobile-ui-audit.js 按「元素矩形 + 伪元素外扩矩形」量命中区。
 */

/**
 * 主操作按钮（发送／排队发送、插话、停止、同意执行、拒绝、提交回答、跳过问题）：
 * 触屏下视觉高度 40px（定高、内容垂直居中），上下各外扩 4px → 命中区 46px（带边框）或 48px（无边框）高。
 * 用法定高覆盖原有的 py-*：py-0 的层叠顺序在 py-1.5 之后（pointer-coarse 规则靠后）。
 */
export const TOUCH_PRIMARY_BUTTON =
  'pointer-coarse:relative pointer-coarse:inline-flex pointer-coarse:h-10 pointer-coarse:items-center pointer-coarse:py-0 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-top-1 pointer-coarse:after:-bottom-1'

/**
 * 档位按钮（权限档位、思考强度：视觉高度 30px 不变，含上下各 1px 边框）：上下各外扩 8px → 命中区 44px 高。
 * 左右不外扩——同一行里紧挨着别的按钮。
 */
export const TOUCH_PICKER_TRIGGER =
  'pointer-coarse:relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-top-2 pointer-coarse:after:-bottom-2'

/**
 * 图标按钮（20px 图标、原内边距 6px，视觉 32×32）：触屏下内边距加到 12px，按钮自身就是 44×44。
 * 所在行的内边距相应收一收，行高不至于被撑高太多。
 */
export const TOUCH_ICON_BUTTON_20 = 'pointer-coarse:p-3'

/** 图标按钮（16px 图标、原内边距 6px，视觉 28×28）：触屏下内边距加到 14px → 44×44 */
export const TOUCH_ICON_BUTTON_16 = 'pointer-coarse:p-3.5'

/**
 * 行内文字动作按钮（排队栏的编辑／删除／立即插话）：视觉高度 32px 不变（计划 §1.4、§4.3），
 * 上下各外扩 6px、左右各外扩 10px → 命中区 44px 高、不小于 44px 宽。
 * 左右的外扩靠所在组的间距让出来：相邻按钮间距要不小于 20px（组上传 pointer-coarse:gap-5）。
 */
export const TOUCH_INLINE_ACTION =
  'pointer-coarse:relative pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2.5 pointer-coarse:after:-inset-y-1.5'

/**
 * 上下有地方长的文字小按钮（提示条里的「去审阅」、重校验一类的出口按钮）：触屏下自身撑到 44px 高，
 * 内容垂直居中。
 */
export const TOUCH_MIN_HEIGHT = 'pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center'

/**
 * 开关（通用组件 ToggleSwitch，视觉 36×20）：上下各外扩 12px、左右各外扩 4px → 命中区 44×44。
 * 挂在使用处的组件标签上——类会落到组件的根节点，也就是开关按钮本身（它已经相对定位）。
 * 开关组件在共享目录里，这里只从使用处传类，不改组件。
 */
export const TOUCH_SWITCH =
  'pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:-inset-y-3'

/**
 * 小图形按钮（行尾的「×」移除、大纲的激活标记这类拿字符或小图标当按钮的）：触屏下自身撑到 44×44。
 * 所在行的高度跟着变，行上的上下内边距用 pointer-coarse:py-0 收掉，行高正好 44px。
 */
export const TOUCH_GLYPH_BUTTON =
  'pointer-coarse:inline-flex pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:items-center pointer-coarse:justify-center'

/**
 * 密码输入框（通用组件 PasswordInput，右侧带显隐按钮）：挂在使用处的组件标签上。
 * 触屏下输入框自身 44px 高，显隐按钮 44px 宽（高度跟着输入框走）；输入框右侧内边距加到 48px，
 * 按钮整个落在预留的内边距里，不盖住可输入的文字区。同样是共享目录里的组件，触点类从使用处传进去。
 */
export const TOUCH_PASSWORD_FIELD =
  'pointer-coarse:[&_input]:min-h-11 pointer-coarse:[&_input]:pr-12 pointer-coarse:[&_button]:w-11'

/**
 * 轻提示（通用组件 Toast，共享目录）：挂在包着每条提示的容器上（容器是使用处的元素）。
 * 触屏下提示条里的动作按钮（撤销一类）与关闭按钮自身撑到 44px 高、不小于 44px 宽，提示条的上下内边距收一收。
 */
export const TOUCH_TOAST =
  'pointer-coarse:[&>div]:py-1.5 pointer-coarse:[&_button]:inline-flex pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_button]:min-w-11 pointer-coarse:[&_button]:items-center'

/**
 * 筛选页签（会话列表的「全部／进行中／待处理／已归档」，胶囊形、视觉高度 24px）：
 * 同一行里页签之间只隔 4px，横向不外扩；上下各外扩 10px → 命中区 44px 高。
 * 页签行上下要留出 10px（行上传 pointer-coarse:pt-0.5 pointer-coarse:pb-2.5），外扩才压不到上下的邻居。
 */
export const TOUCH_PILL_TAB =
  'pointer-coarse:relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-top-2.5 pointer-coarse:after:-bottom-2.5'
