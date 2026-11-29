<script setup lang="ts">
import { useChatStore } from '../../stores/chat'
import Tooltip from '../ui/Tooltip.vue'
import AppIcon from '../ui/AppIcon.vue'
import { TOUCH_PRIMARY_BUTTON } from '../ui/touch-target'

/**
 * 输入区接管（提问/重命名/删除）共用的停止按钮（§8「停止仍可用」）：接管期间普通
 * 编辑器工具行整体隐藏，停止入口随接管面板保留——等待确认/回答时用户仍可中止本轮。
 * 空闲时不渲染任何东西。实心停止方块 lucide 无对应实心图形，保留手绘。
 */
const chatStore = useChatStore()
</script>

<template>
  <!-- 纯图标按钮，原生悬停提示改挂通用提示（触屏长按看，移动端 UI 适配计划 §4.2） -->
  <Tooltip v-if="chatStore.isStopping" text="正在停止…" trigger-class="shrink-0">
    <button
      class="rounded-lg border border-gray-200 bg-gray-100 px-3 py-1.5 text-sm font-medium text-gray-400"
      :class="TOUCH_PRIMARY_BUTTON"
      aria-label="正在停止…"
      disabled
    >
      <AppIcon name="loader-circle" :size="20" class="h-5 w-5 animate-spin" />
    </button>
  </Tooltip>

  <Tooltip v-else-if="chatStore.isRunning" text="停止运行" trigger-class="shrink-0">
    <button
      class="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-100"
      :class="TOUCH_PRIMARY_BUTTON"
      aria-label="停止运行"
      @click="chatStore.abortRun()"
    >
      <svg class="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none" />
      </svg>
    </button>
  </Tooltip>
</template>
