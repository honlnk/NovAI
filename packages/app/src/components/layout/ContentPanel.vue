<script setup lang="ts">
import { ref } from 'vue'
import ResizeHandle from './ResizeHandle.vue'

/**
 * 右侧内容面板外壳（布局统一计划 §2.1）：宽度、边框、收起、遮罩、移动端抽屉
 * 与底部状态栏避让在此统一承载；具体内容（普通文件 / 计划详情 / 新建计划）
 * 由 ProjectView 按分类与当前任务通过默认槽位填充。
 */
const props = defineProps<{
  isOpen: boolean
  /** 内容面板宽度（px），由 ProjectView 持有并持久化（R7） */
  width: number
}>()

const emit = defineEmits<{
  /** 遮罩点击 / 内容头部关闭按钮的统一关闭入口（按当前内容类型收敛对应偏好） */
  close: []
  /** 拖拽改宽：发出 clamp 后的目标宽度（R7） */
  resize: [width: number]
  /** 双击手柄重置到默认宽度（R7） */
  'reset-width': []
}>()

/** 拖拽改宽进行中（R7）：暂停 aside 过渡动画，避免宽度变化滞后于光标 */
const isResizing = ref(false)

function handleResize(width: number) {
  emit('resize', Math.max(240, Math.min(720, width)))
}
</script>

<template>
  <!-- 抽屉模式遮罩（小于 xl：内容面板不并排占位，避免挤压聊天主栏） -->
  <div
    v-if="isOpen"
    class="fixed inset-0 z-40 bg-black/50 xl:hidden"
    @click="emit('close')"
  />

  <!-- 内容面板（桌面实际占位可收起，窄屏右侧抽屉；底部让开状态栏加底部安全区）。
       并排断点为 xl（1280）：1024–1279 若继续并排，聊天主栏会被 240–720px 的
       面板挤到不足 60px（阶段5 视口矩阵确认），故该区间与移动端同样走右侧抽屉。 -->
  <aside
    :class="[
      'relative flex shrink-0 flex-col border-l border-gray-200 bg-white',
      isResizing ? '' : 'transition-all duration-200',
      'max-xl:fixed max-xl:top-0 max-xl:bottom-[calc(1.75rem+env(safe-area-inset-bottom))] max-xl:right-0 max-xl:z-50',
      // 抽屉最宽留出左侧工具栏（3.5rem 加左侧安全区，与分类抽屉的左缘对齐）：面板宽度是持久化的
      // 桌面设置（240–720），360 宽的屏幕上默认的 320 会盖住工具栏右侧 16px，把较长的文字标签切掉一截
      //（移动端 UI 适配计划阶段 5 实测发现）
      'max-xl:max-w-[calc(100%-3.5rem-env(safe-area-inset-left))]',
      // 抽屉模式下的安全区（移动端 UI 适配计划 §6.2）：顶部（刘海、状态栏）与右侧（横屏刘海）垫成内边距
      'max-xl:pt-[env(safe-area-inset-top)] max-xl:pr-[env(safe-area-inset-right)]',
      isOpen ? '' : 'w-0 overflow-hidden',
      isOpen ? 'max-xl:translate-x-0' : 'max-xl:translate-x-full',
    ]"
    :style="isOpen ? { width: width + 'px' } : undefined"
  >
    <!-- 拖拽改宽手柄（仅 xl: 并排模式下显示，R7） -->
    <ResizeHandle
      :start-width="width"
      @dragstart="isResizing = true"
      @drag="handleResize"
      @dragend="isResizing = false"
      @reset="emit('reset-width')"
    />

    <slot />
  </aside>
</template>
