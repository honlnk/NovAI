<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import type { FileChangeConfirmationView } from '@novai/core/services/types'
import { RELATION_LEDGER_PATH } from '@novai/core/types/relation'
import { TIMELINE_LEDGER_PATH } from '@novai/core/types/timeline'

import { writeActionTakeoverHint } from '../../constants/composer-copy'
import { isTouchPrimaryInput } from '../../composables/keyboard'
import { TAKEOVER_HINT_CLASS, TAKEOVER_PANEL_CLASS, TAKEOVER_SCROLL_CLASS } from './takeover-layout'
import TakeoverStopButton from './TakeoverStopButton.vue'
import AppIcon from '../ui/AppIcon.vue'
import { TOUCH_PRIMARY_BUTTON } from '../ui/touch-target'

/**
 * 结构性写操作的输入区接管（交互优化计划 §8）：重命名/删除请求在原输入卡片位置
 * 紧凑接管——中性面板、细分隔线，不用大面积黄色/蓝色卡片。普通编辑器保持挂载但
 * 暂时隐藏（草稿保留），队列、停止和会话切换不受影响。
 *
 * 布局（移动端 UI 适配计划 §1.3）：窄屏上下堆叠——说明文字占满整行，按钮组落到下方
 * 靠右；宽屏保持左右排列，但文字列有最小宽度，不再被按钮组压成竖条（放不下时按钮组
 * 整体换行）。面板限高为视口的 60%，内容内滚（重命名会列出长路径）；窄屏下按钮组吸底，
 * 内滚时也不会被卷出可见区。类名见 takeover-layout.ts。
 * 键盘提示按输入方式隐藏；回车同意、Escape 拒绝只在外接键盘、焦点不在按钮上时触发。
 *
 * 键盘（§8）：无编辑焦点时 Enter 允许一次、Escape 拒绝；焦点在按钮上时原生键盘
 * 行为优先（不重复触发）。
 */
const props = defineProps<{
  confirmation: FileChangeConfirmationView
}>()

const emit = defineEmits<{
  confirm: []
  reject: []
}>()

const takeoverRef = ref<HTMLDivElement | null>(null)
/** 键盘提示：触屏下为空串（面板不显示，类名另按窄屏/触屏隐藏兜底） */
const hint = computed(() => writeActionTakeoverHint({ touch: isTouchPrimaryInput() }))

onMounted(() => {
  takeoverRef.value?.focus()
})

function handleKeydown(event: KeyboardEvent) {
  // 焦点在按钮等原生控件上时，交给原生键盘行为（避免 Enter 双触发）
  if (event.target instanceof HTMLElement && event.target.tagName === 'BUTTON') {
    return
  }
  if (event.key === 'Enter' && !event.isComposing && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault()
    emit('confirm')
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('reject')
  }
}
</script>

<template>
  <div
    ref="takeoverRef"
    class="chat-input-card outline-none"
    :class="TAKEOVER_PANEL_CLASS"
    tabindex="-1"
    role="group"
    :aria-label="props.confirmation.title"
    @keydown="handleKeydown"
  >
    <div :class="TAKEOVER_SCROLL_CLASS">
      <div class="flex flex-wrap items-start gap-x-2.5 gap-y-2 p-3">
        <!-- 图标：重命名箭头 / 删除垃圾桶（中性灰，不用大色块）。宽屏独立一列、与标题顶对齐；
             窄屏并入标题行（见下）——独立一列时「图标 + 间距 + 说明列最小宽度」放不进一行，图标会被挤成单独一行 -->
        <AppIcon v-if="props.confirmation.confirmation.kind === 'rename'" name="arrow-right" :size="16" class="mt-0.5 h-4 w-4 shrink-0 text-gray-400 max-sm:hidden" />
        <AppIcon v-else name="trash" :size="16" class="mt-0.5 h-4 w-4 shrink-0 text-gray-400 max-sm:hidden" />

        <!-- 说明列：最小宽度 200px，按钮组挤不进同一行时整体换到下一行 -->
        <div class="min-w-[200px] flex-1 basis-[200px]">
          <p class="text-sm font-medium text-gray-700">
            <AppIcon v-if="props.confirmation.confirmation.kind === 'rename'" name="arrow-right" :size="16" class="mr-2 hidden h-4 w-4 shrink-0 text-gray-400 max-sm:inline-block max-sm:align-[-3px]" />
            <AppIcon v-else name="trash" :size="16" class="mr-2 hidden h-4 w-4 shrink-0 text-gray-400 max-sm:inline-block max-sm:align-[-3px]" />
            {{ props.confirmation.title }}
            <span
              v-if="props.confirmation.agentLabel"
              class="ml-1 rounded bg-gray-100 px-1 py-0.5 text-xs font-normal text-gray-500"
            >{{ props.confirmation.agentLabel }}</span>
          </p>
          <p class="mt-0.5 text-xs text-gray-500">{{ props.confirmation.summary }}</p>

          <!-- 重命名：原名 → 目标名 + 影响说明（§8 展示原名、目标名与影响）；路径可在任意位置断行 -->
          <div
            v-if="props.confirmation.confirmation.kind === 'rename'"
            class="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs"
          >
            <code class="rounded bg-gray-50 px-1.5 py-0.5 break-all text-gray-700">{{ props.confirmation.confirmation.fromPath }}</code>
            <AppIcon name="arrow-right" :size="12" class="shrink-0 text-gray-400" />
            <code class="rounded bg-gray-50 px-1.5 py-0.5 break-all text-gray-700">{{ props.confirmation.confirmation.toPath }}</code>
            <span class="text-gray-400">重命名后旧路径不再可用。</span>
          </div>

          <!-- 删除：路径 + 去向说明（§8 明确回收站或永久删除的后果） -->
          <!-- 追加式账本条目删除：只删账本里的一条条目，账本文件本身保留（不进回收站） -->
          <p
            v-else-if="props.confirmation.confirmation.kind === 'delete' && props.confirmation.confirmation.path.startsWith(RELATION_LEDGER_PATH)"
            class="mt-1.5 text-xs text-gray-500"
          >
            将从关系账本中删除这一条关系，其他关系与账本文件保持不变；删除后可在关系图谱中重新登记。
          </p>
          <p
            v-else-if="props.confirmation.confirmation.kind === 'delete' && props.confirmation.confirmation.path.startsWith(TIMELINE_LEDGER_PATH)"
            class="mt-1.5 text-xs text-gray-500"
          >
            将从时间线账本中删除这一条事件（区间事件两端标记同删，引用它的关系自动级联清理），账本文件与其他事件保持不变；删除后可在时间轴中重新登记。
          </p>
          <p
            v-else-if="props.confirmation.confirmation.kind === 'delete'"
            class="mt-1.5 text-xs text-gray-500"
          >
            文件 <code class="rounded bg-gray-50 px-1.5 py-0.5 break-all text-gray-700">{{ props.confirmation.confirmation.path }}</code> 将移入回收站（不永久删除），可在回收站恢复。
          </p>

          <p :class="TAKEOVER_HINT_CLASS" class="mt-1.5 text-xs text-gray-400">{{ hint }}</p>
        </div>

        <!-- 按钮组：宽屏在右侧；窄屏独占一行靠右（basis-full 强制换行）并吸底——面板限高后，长路径会把
             按钮卷出可见区（360×500 实测），吸底让「拒绝／同意执行」始终露在面板底部。负下边距抵消
             外层的下内边距，自带下内边距保证吸底与滚到底时按钮离底边的距离一致；白底遮住从下面滚过的文字。
             按钮文字不折行 -->
        <div
          class="ml-auto flex shrink-0 items-center justify-end gap-2 max-sm:basis-full max-sm:sticky max-sm:bottom-0 max-sm:-mb-3 max-sm:border-t max-sm:border-gray-100 max-sm:bg-white max-sm:py-2.5"
        >
          <!-- 停止仍可用（§8）：接管期间普通工具行隐藏，停止入口随面板保留 -->
          <TakeoverStopButton />
          <button
            type="button"
            class="whitespace-nowrap rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-50"
            :class="TOUCH_PRIMARY_BUTTON"
            @click="emit('reject')"
          >拒绝</button>
          <button
            type="button"
            class="whitespace-nowrap rounded-md bg-gray-900 px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-gray-700"
            :class="TOUCH_PRIMARY_BUTTON"
            @click="emit('confirm')"
          >同意执行</button>
        </div>
      </div>
    </div>
  </div>
</template>
