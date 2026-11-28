/**
 * 设置页签条跟随（移动端 UI 适配计划 §5.3）：窄屏下页签条横向排开、超出屏宽靠横滑，
 * 切到靠后的页签，或带着上次记住的页签重新打开时，把当前页签滚进可见范围。
 * 只改页签条自己的滚动位置——不用 scrollIntoView，那会把弹窗、页面等祖先一起卷走。
 * 页签在条内的位置按两者的屏幕坐标换算，不依赖 offsetParent（页签条不是定位元素）。
 */

/** 滚动后当前页签与条的两端至少留出的余量 */
const TAB_SCROLL_MARGIN = 8

/** 带屏幕坐标的最小结构：真实元素满足，测试里也可以直接给 */
interface OnScreen {
  getBoundingClientRect(): DOMRect
}

/**
 * 让页签完整落进页签条可见范围所需的滚动位置；已经完整可见、或量不到尺寸时返回 null（不用动）。
 * 靠左溢出时左缘对齐，其余情况（靠右溢出）右缘对齐，两端各留一点余量。
 */
export function tabScrollLeft(
  bar: OnScreen & { scrollLeft: number; clientWidth: number },
  tab: OnScreen,
  margin = TAB_SCROLL_MARGIN,
): number | null {
  if (bar.clientWidth <= 0) return null
  const tabBox = tab.getBoundingClientRect()
  // 页签左缘在页签条「内容坐标」里的位置：屏幕坐标差 + 当前滚动位置
  const tabLeft = tabBox.left - bar.getBoundingClientRect().left + bar.scrollLeft
  const tabRight = tabLeft + tabBox.width
  const viewLeft = bar.scrollLeft
  const viewRight = viewLeft + bar.clientWidth
  if (tabLeft >= viewLeft && tabRight <= viewRight) return null
  // 页签比条还宽（极窄屏）时两端对不齐，固定按左缘对齐，免得来回切
  if (tabLeft < viewLeft || tabBox.width > bar.clientWidth) return Math.max(0, tabLeft - margin)
  // 新的滚动位置是绝对值：页签右缘加余量对到条的右缘（= 滚动位置 + 可见宽）
  return tabRight + margin - bar.clientWidth
}

/** 把页签条里当前的页签滚进可见范围；页签条或当前页签还没渲染出来时什么也不做 */
export function revealActiveTab(bar: HTMLElement | null | undefined): void {
  const active = bar?.querySelector<HTMLElement>('[aria-current="true"]')
  if (!bar || !active) return
  const next = tabScrollLeft(bar, active)
  if (next !== null) bar.scrollLeft = next
}
