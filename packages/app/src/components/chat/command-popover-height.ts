import { computed, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

import { pickerMenuMaxHeight } from './picker-menu-height'

/**
 * 输入区的三个命令弹层（斜杠命令、@ 大纲、# 技能）限高。
 * 弹层向上弹出、底边贴输入区外壳上沿。只按「像素上限与视口比例取小」限高时，手机横屏（800×360）下
 * 外壳上方的余量不够：弹层伸出视口顶边，底部又被外层裁掉、里面的列表不会滚动（移动端 UI 适配计划
 * 阶段 4 门禁实测发现）。这里沿用档位菜单的做法——按外壳上沿到可视区顶的实际余量限高
 * （见 picker-menu-height），以 CSS 变量的形式交给弹层根节点的类名，与原有上限再取小。
 * 弹层打开才挂载：挂载时量一次，视口或可视区（软键盘）变化时重量。
 */
export function useCommandPopoverMaxHeight(root: Ref<HTMLElement | null | undefined>) {
  /** 输入区外壳上方的余量（px）；还没量到时不写变量，弹层先用类名里原有的上限 */
  const room = ref<number | null>(null)
  const measure = () => {
    room.value = pickerMenuMaxHeight(root.value ?? null)
  }

  onMounted(() => {
    measure()
    window.addEventListener('resize', measure)
    window.visualViewport?.addEventListener('resize', measure)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('resize', measure)
    window.visualViewport?.removeEventListener('resize', measure)
  })

  return computed(() =>
    room.value === null ? undefined : { '--popover-room': `${room.value}px` },
  )
}
