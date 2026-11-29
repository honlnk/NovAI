<script setup lang="ts">
import AppIcon from '../ui/AppIcon.vue'
import Tooltip from '../ui/Tooltip.vue'
import { TOUCH_GLYPH_BUTTON } from '../ui/touch-target'
/**
 * 选中内容引用 chip。
 * 显示文件名 + 截断的选中文本，点 × 清除引用。
 * chip 内文本截断仅影响展示，实际发送的完整文本由父组件持有。
 */
defineProps<{
  fileName: string
  text: string
}>()

const emit = defineEmits<{
  remove: []
}>()
</script>

<template>
  <!-- 触屏下（移动端 UI 适配计划 §4.3）chip 自身 44px 高，「×」按钮 44×44；长按「×」看提示 -->
  <div
    class="inline-flex max-w-full items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-xs text-blue-700 pointer-coarse:min-h-11 pointer-coarse:py-0"
  >
    <AppIcon name="file-text" :size="14" class="h-3.5 w-3.5 shrink-0" />
    <span class="shrink-0 font-medium">{{ fileName }}</span>
    <span class="truncate">"{{ text }}"</span>
    <Tooltip text="移除引用" trigger-class="shrink-0">
      <button
        type="button"
        :class="[TOUCH_GLYPH_BUTTON, 'flex shrink-0 items-center justify-center rounded p-0.5 text-blue-400 transition-colors hover:bg-blue-100 hover:text-blue-600']"
        aria-label="移除引用"
        @click="emit('remove')"
      >
        <AppIcon name="x" :size="14" class="h-3.5 w-3.5" />
      </button>
    </Tooltip>
  </div>
</template>
