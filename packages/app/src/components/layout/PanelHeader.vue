<script setup lang="ts">
import Tooltip from '../ui/Tooltip.vue'
import AppIcon from '../ui/AppIcon.vue'
import { TOUCH_ICON_BUTTON_16 } from '../ui/touch-target'
/**
 * 内容面板统一头部（布局统一计划 §2.1/§4.1）：高度、留白、边框与移动端关闭入口
 * 统一承载，普通文件 / 计划详情 / 新建计划三种内容只填充左右两侧的内容。
 */
const emit = defineEmits<{
  close: []
}>()
</script>

<template>
  <!-- 触屏下关闭按钮放大到 44px，上下内边距收一收，头部不至于被撑高。
       触屏下标题区保底宽度 144px：放不下时（预览／编辑切换加关闭按钮要占 140px，抽屉又窄）右侧按钮整组换到第二行靠右，
       标题不被挤没；桌面端标题区不设保底，保持原来的单行挤压 -->
  <header class="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-gray-200 px-4 py-3 pointer-coarse:py-2">
    <div class="flex min-w-0 flex-1 items-center gap-2 pointer-coarse:min-w-[9rem]">
      <slot name="leading" />
    </div>
    <div class="ml-auto flex shrink-0 items-center gap-1">
      <slot name="actions" />
      <Tooltip text="关闭内容面板">
        <button
          aria-label="关闭内容面板"
          :class="[TOUCH_ICON_BUTTON_16, 'rounded-lg text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 lg:hidden']"
          @click="emit('close')"
        >
          <AppIcon name="x" :size="16" class="h-4 w-4" />
        </button>
      </Tooltip>
    </div>
  </header>
</template>
