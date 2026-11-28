<script setup lang="ts">
import { computed } from 'vue'

import Tooltip from '../ui/Tooltip.vue'
import AppIcon from '../ui/AppIcon.vue'
import { useIndexStore, getIndexStatusDotClass, getIndexStatusLabel } from '../../stores/index'
import type { RunStatusType } from '../../stores/chat'
import type { IndexStatusView } from '@novai/core/services/types'

/**
 * 底部常驻项目状态栏。
 *
 * 三段式布局（h-7 矮栏，与 VS Code 风格一致）：
 * - 左：RAG 索引状态（项目层，慢变）。未初始化/空/过期/异常可点击触发全量构建。
 * - 左：当前激活写作大纲（项目层）。无壳内联样式，点 × 关闭。
 * - 右：本轮 Agent 执行状态（会话层，瞬时）。按 type 上色（idle/running/error）。
 *
 * - 随项目激活时由 ProjectView 注入 projectId 并触发 init
 * - 索引状态变化（要素写入标 stale / 重建完成）通过事件总线自动反映
 */
const props = defineProps<{
  projectId: string
  /** 当前激活大纲的显示名（已去扩展名），null 表示未激活 **/
  activeOutlineName: string | null
  /** 本轮执行状态文案（来自 chatStore.runStatus） */
  runStatus: string
  /** runStatus 的语义类型，用于上色 */
  runStatusType: RunStatusType
}>()

const emit = defineEmits<{
  /** 关闭当前激活大纲（走 changeOutline(null)） **/
  clearOutline: []
}>()

const indexStore = useIndexStore()

const status = computed<IndexStatusView | null>(() => indexStore.status)
const isBusy = computed(() => indexStore.isBusy)

/** 索引主文案：状态 + 项数。 */
const indexLabel = computed(() => {
  if (!status.value) {
    return '索引未初始化'
  }

  const base = getIndexStatusLabel(status.value)
  const count = indexStore.documentCount

  if (status.value === 'building' || status.value === 'rebuilding') {
    return `${base}…`
  }
  if (status.value === 'empty') {
    return base
  }
  return `${base} · ${count} 项`
})

/** 点击态：可构建/重建的状态（含未初始化，即首次构建入口），唯一定义在 store 的 canRebuild。 */
const actionable = computed(() => indexStore.canRebuild)

const dotClass = computed(() => {
  if (isBusy.value) {
    return 'bg-blue-500 animate-pulse'
  }
  return status.value ? getIndexStatusDotClass(status.value) : 'bg-gray-300'
})

/** tooltip 详情：构建时间 / 错误原因。 */
const tooltipText = computed(() => {
  const meta = indexStore.indexMeta
  if (!meta) {
    return '当前项目还没有索引记录，点击开始构建（需先配置 Embedding）'
  }

  const parts: string[] = []
  if (meta.lastBuildAt) {
    parts.push(`上次构建：${formatTime(meta.lastBuildAt)}`)
  }
  if (meta.embeddingModel) {
    parts.push(`模型：${meta.embeddingModel}`)
  }
  if (status.value === 'stale' || status.value === 'error') {
    parts.push(meta.lastError ?? '点击重新构建索引')
  }
  return parts.join('\n') || '点击查看索引详情'
})

/** runStatus 按 type 上色：error 红、running 蓝、idle 灰。 */
const runStatusClass = computed(() => {
  switch (props.runStatusType) {
    case 'error':
      return 'text-red-500'
    case 'running':
      return 'text-blue-500'
    default:
      return 'text-gray-500'
  }
})

function handleIndexClick() {
  if (!actionable.value) {
    return
  }
  indexStore.rebuild(props.projectId)
}

function handleClearOutline() {
  emit('clearOutline')
}

function formatTime(iso: string) {
  try {
    return new Date(iso).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return iso
  }
}
</script>

<template>
  <!-- z-[46]：应用骨架层（与 ActivityBar 同级）。高于左右抽屉遮罩（z-40）——
       抽屉/内容面板蒙层不压状态栏；低于全屏弹窗与 toast（z-50） -->
  <!-- 触屏两档里的 24 档紧凑带（移动端 UI 适配计划 §4.3、§4.5）：栏内目标占满 28px 栏高；
       大纲名与运行状态点按看全文（通用提示组件长按显示），不再用原生悬停提示 -->
  <!-- 栏内文案一律单行截断（放不下时省略）：320 宽下文案折成两行会高出定高的栏，把文档撑高 -->
  <!-- 外层负责占位与安全区（移动端 UI 适配计划 §6.2）：底部横条与左右刘海垫成内边距，背景色铺满；
       栏本身是内层那一行，内容位置不随安全区变化。触屏紧凑档的标记挂在外层，里面的目标照样按 24 档量。
       栏高按「分隔线 + 内层」合计算：鼠标环境 1 + 27 = 28px（与拆层前同一个高度，页面其余部分不挪动）；
       触屏下内层自己就占满 28px，栏内目标连同分隔线那 1px 一起撑到 28 档 -->
  <div
    data-touch-tier="compact"
    class="z-[46] shrink-0 border-t border-gray-200 bg-gray-50 pb-[env(safe-area-inset-bottom)] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[env(safe-area-inset-right)]"
  >
  <div class="flex h-[27px] items-center gap-3 pr-3 text-xs text-gray-600 pointer-coarse:h-7">
    <!-- 左侧：项目层状态（索引 + 大纲） -->
    <div class="flex min-w-0 items-center gap-3 pointer-coarse:self-stretch pointer-coarse:items-stretch">
      <!-- 索引状态 -->
      <Tooltip
        :text="tooltipText"
        preferred-placement="top"
        multiline
        trigger-class="min-w-0"
      >
        <button
          type="button"
          class="flex min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors pointer-coarse:h-full"
          :class="actionable ? 'cursor-pointer hover:bg-gray-200 hover:text-gray-900' : 'cursor-default'"
          :disabled="!actionable"
          @click="handleIndexClick"
        >
          <span :class="['h-2 w-2 rounded-full', dotClass]" />
          <span class="truncate">{{ indexLabel }}</span>
        </button>
      </Tooltip>

      <!-- 当前激活大纲（紧凑内联，无壳）：定位图标 名称 × -->
      <div
        v-if="activeOutlineName"
        class="flex min-w-0 items-center gap-1 text-green-600 pointer-coarse:items-stretch"
        title="当前写作大纲"
      >
        <AppIcon name="map-pin" :size="12" class="shrink-0 self-center" />
        <Tooltip :text="activeOutlineName" preferred-placement="top" multiline trigger-class="min-w-0">
          <span class="truncate font-medium">{{ activeOutlineName }}</span>
        </Tooltip>
        <Tooltip text="关闭大纲" preferred-placement="top">
          <button
            type="button"
            aria-label="关闭大纲"
            class="shrink-0 rounded p-0.5 text-green-500 transition-colors hover:bg-green-200 hover:text-green-800 pointer-coarse:p-2"
            @click="handleClearOutline"
          >
            <AppIcon name="x" :size="12" class="h-3 w-3" />
          </button>
        </Tooltip>
      </div>
    </div>

    <!-- 右侧：会话层执行状态 -->
    <div class="ml-auto flex min-w-0 items-center gap-2 pointer-coarse:self-stretch pointer-coarse:items-stretch">
      <span v-if="indexStore.errorMessage" class="min-w-0 truncate self-center text-red-500">{{ indexStore.errorMessage }}</span>
      <Tooltip :text="runStatus" preferred-placement="top" multiline trigger-class="min-w-0">
        <span
          class="truncate"
          :class="runStatusClass"
        >{{ runStatus }}</span>
      </Tooltip>
    </div>
  </div>
  </div>
</template>
