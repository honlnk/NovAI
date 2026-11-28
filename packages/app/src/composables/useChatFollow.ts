import { nextTick, onMounted, ref } from 'vue'
import type { Ref } from 'vue'

/**
 * 贴底判定的容差（px）。跟随判定要求完全贴底、上翻即退出：阈值式判定（距底几十像素内
 * 都算跟随）会在流式贴底与用户小幅上翻之间制造拉扯带，上翻被下一次自动吸底覆盖，表现为
 * 抖动（duet 的实践经验）。但也不能按「距底不大于 0」死卡：scrollHeight 与 clientHeight
 * 是取整后的整数，滚动位却按物理像素对齐——像素比为 3 的屏幕上，列表真正贴底时会算出
 * 「距底 0.33px」，两个高度的取整误差叠加后最坏到 1px 多，死卡会把它判成未跟随：底部
 * 照样出现「回到底部」浮钮，新内容也不再自动吸底（vivo 真机实测，v2.1.4）。
 * 2px 只吞掉这部分取整误差，手指一划远不止 2px，不构成可感知的拉扯带。
 */
export const BOTTOM_TOLERANCE_PX = 2

/** 列表是否贴底。距底为负表示内容不足一页、没有滚动条，同样算贴底。 */
export function isScrolledToBottom(metrics: {
  scrollHeight: number
  scrollTop: number
  clientHeight: number
}): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= BOTTOM_TOLERANCE_PX
}

/**
 * 消息列表的跟随语义（借鉴 duet 的贴底判定）：仅当用户停留在底部时才自动吸底，
 * 上翻读历史即退出跟随，此后运行期新输出不再拽人。
 */
export function useChatFollow(container: Readonly<Ref<HTMLElement | null>>) {
  /** 是否跟随 */
  const isFollowing = ref(true)
  /** 未跟随期间是否有新内容到达底部（驱动浮钮「有新内容」文案） */
  const hasNewBelow = ref(false)

  /** 依真实滚动位置刷新跟随状态；回到底部时顺带清掉「有新内容」标记。 */
  function syncFollowState() {
    const element = container.value
    if (!element) return
    const atBottom = isScrolledToBottom(element)
    isFollowing.value = atBottom
    if (atBottom) {
      hasNewBelow.value = false
    }
  }

  /** 把列表滚到底部（等 DOM 更新后再量高度）。 */
  async function scrollToBottom() {
    await nextTick()
    const element = container.value
    if (element) {
      element.scrollTop = element.scrollHeight
    }
  }

  /** 用户主动表达「要看最新」时（发送/切会话/点浮钮）恢复跟随并吸底 */
  function followAndScrollToBottom() {
    isFollowing.value = true
    hasNewBelow.value = false
    void scrollToBottom()
  }

  // 对话面板由分类切换按需挂载：从计划、伏笔、节奏看板切回对话是一次全新挂载——滚动位
  // 从顶部开始，跟随状态却是「跟随中」，状态与位置对不上：列表停在顶部，既没有「回到底部」
  // 浮钮，新内容一来又被拽到底部。挂载后回到与跟随状态一致的位置。
  onMounted(() => {
    void scrollToBottom()
  })

  return { isFollowing, hasNewBelow, syncFollowState, scrollToBottom, followAndScrollToBottom }
}
