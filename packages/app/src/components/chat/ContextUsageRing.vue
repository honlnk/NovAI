<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import type { ChatSessionViewContextUsage } from '@novai/core/services/types'

import { TOUCH_GLYPH_BUTTON } from '../ui/touch-target'

/**
 * 上下文用量环（多模型接入 §2.6/§5.4/D15，交互照搬 ZCode 三件套之一）：
 * 14px 圆环按已用比例留缺口；悬停提示「上下文已用 {已用} / 总量 {总量}」；
 * 悬停卡片（触屏点按打开）：标题「上下文容量」、`已用/总量 (占比%)`、分段进度条、
 * 三类来源图例（比例按估算分解、总量按上报值缩放）、缓存命中率 ≥78% 才显示。
 * 显示值口径：有上报值用上报值，否则视图估算（注明「估算」）。
 */
const props = defineProps<{
  usage: ChatSessionViewContextUsage | null
  /** 当前所选模型的上下文窗口（分母）；undefined = 未选择模型，不渲染。 */
  contextWindow: number | undefined
}>()

const isCardOpen = ref(false)
const rootRef = ref<HTMLElement | null>(null)

/** 显示值（Token）：上报值优先，否则估算。 */
const displayedTokens = computed(() => {
  if (!props.usage) return 0
  return props.usage.reportedTokens > 0 ? props.usage.reportedTokens : props.usage.estimatedTokens
})

const isEstimated = computed(() => !props.usage || props.usage.reportedTokens <= 0)

const usedRatio = computed(() => {
  if (!props.contextWindow || props.contextWindow <= 0) return 0
  return Math.min(displayedTokens.value / props.contextWindow, 1)
})

const usedLabel = computed(() => formatTokens(displayedTokens.value))
const windowLabel = computed(() => (props.contextWindow ? formatTokens(props.contextWindow) : '—'))
const percentLabel = computed(() => `${Math.round(usedRatio.value * 100)}%`)

/** 来源分段（D15）：比例取估算分解、总量按显示值缩放；无分解数据（旧快照）时整段为消息历史。 */
const segments = computed(() => {
  const breakdown = props.usage?.breakdown
  if (!breakdown) {
    const total = displayedTokens.value
    return total > 0 ? [{ key: 'messages', label: '消息历史', tokens: total, color: '#9ca3af' }] : []
  }
  const sum = breakdown.systemTokens + breakdown.toolsTokens + breakdown.messagesTokens
  if (sum <= 0) return []
  const total = displayedTokens.value
  const scale = total / sum
  return [
    { key: 'system', label: '系统提示词', tokens: Math.max(breakdown.systemTokens * scale, sum > 0 && breakdown.systemTokens > 0 ? 1 : 0), color: '#6366f1' },
    { key: 'tools', label: '工具定义', tokens: Math.max(breakdown.toolsTokens * scale, breakdown.toolsTokens > 0 ? 1 : 0), color: '#f59e0b' },
    { key: 'messages', label: '消息历史', tokens: Math.max(breakdown.messagesTokens * scale, breakdown.messagesTokens > 0 ? 1 : 0), color: '#9ca3af' },
  ].filter((segment) => segment.tokens > 0)
})

/** 缓存命中率（§5.4）：缓存命中 ÷ 输入，≥78% 才显示（ZCode 同阈值）。 */
const cacheHitRate = computed(() => {
  const usage = props.usage
  if (!usage || !usage.cachedTokens || usage.inputTokens <= 0) return null
  const rate = usage.cachedTokens / usage.inputTokens
  return rate >= 0.78 ? rate : null
})

const tooltipText = computed(() => `上下文已用 ${usedLabel.value} / 总量 ${windowLabel.value}`)

// 14px 圆环（viewBox 24：r=10、strokeWidth=4，ZCode 同款几何）
const circumference = 2 * Math.PI * 10

function formatTokens(value: number): string {
  if (value >= 1_000_000) {
    const millions = value / 1_000_000
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`
  }
  if (value >= 1000) {
    const thousands = value / 1000
    const text = thousands >= 100 ? String(Math.round(thousands)) : thousands.toFixed(1)
    return `${text.endsWith('.0') ? text.slice(0, -2) : text}K`
  }
  return String(Math.round(value))
}

/** 桌面悬停与触屏点按共用一个开关，按指针类型分流：只有鼠标的 enter / leave 开关卡。
 *  触屏与触控笔的点按同样先发 pointerenter 再发 click——若 enter 也开卡，同一次点按的 click 会把它切回关闭。 */
function handleEnter(event: PointerEvent) {
  if (event.pointerType !== 'mouse') return
  isCardOpen.value = true
}

function handleLeave(event: PointerEvent) {
  if (event.pointerType !== 'mouse') return
  isCardOpen.value = false
}

function handleToggle() {
  isCardOpen.value = !isCardOpen.value
}

/** 点组件外部关闭（触屏点按打开后指针离开不关卡，靠这里收）。 */
function handleOutsidePointerDown(event: PointerEvent) {
  if (isCardOpen.value && rootRef.value && !rootRef.value.contains(event.target as Node)) {
    isCardOpen.value = false
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', handleOutsidePointerDown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleOutsidePointerDown)
})
</script>

<template>
  <!-- 根节点 shrink-0：工具行放不下时换行，不把环压窄。
       sm 及以上 relative，卡片锚在环上；窄屏改 static，让卡片挂到最近的定位祖先（输入区外壳）上铺满一行
       （与 ModelMenu / PermissionPresetPicker 同一做法——否则卡片只有环那么宽） -->
  <div
    v-if="contextWindow && contextWindow > 0"
    ref="rootRef"
    class="relative shrink-0 max-sm:static"
    data-testid="context-usage-ring"
    @pointerenter="handleEnter"
    @pointerleave="handleLeave"
  >
    <!-- 触屏下 44×44（视觉仍只有 14px 的环，见 ui/touch-target.ts） -->
    <button
      type="button"
      :class="[TOUCH_GLYPH_BUTTON, 'flex cursor-pointer items-center justify-center rounded-lg px-1.5 py-1.5 transition-colors hover:bg-gray-100']"
      :title="tooltipText"
      :aria-label="tooltipText"
      :aria-expanded="isCardOpen"
      @click="handleToggle"
    >
      <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="4" class="text-gray-300" opacity="0.45" />
        <circle
          cx="12" cy="12" r="10"
          fill="none"
          :stroke="usedRatio > 0.85 ? '#ef4444' : '#111827'"
          stroke-width="4"
          stroke-linecap="round"
          :stroke-dasharray="circumference"
          :stroke-dashoffset="circumference * (1 - usedRatio)"
          transform="rotate(-90 12 12)"
        />
      </svg>
    </button>

    <!-- 悬停卡片：desktop 悬停 / 触屏点按都开；点外部关闭 -->
    <div
      v-if="isCardOpen"
      class="absolute bottom-full left-0 z-20 mb-1.5 w-72 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-lg max-sm:inset-x-0 max-sm:z-50 max-sm:mb-2 max-sm:w-auto"
      data-testid="context-usage-card"
      @pointerenter="handleEnter"
      @pointerleave="handleLeave"
    >
      <div class="px-4 py-3">
        <div class="flex items-baseline justify-between gap-2">
          <h5 class="text-sm font-semibold text-gray-900">上下文容量</h5>
          <span v-if="isEstimated" class="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-400">估算</span>
        </div>
        <p class="mt-0.5 font-mono text-xs text-gray-500">
          {{ usedLabel }} / {{ windowLabel }} ({{ percentLabel }})
        </p>

        <!-- 分段进度条（按来源分解；无分解数据时单段灰色） -->
        <div class="mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-gray-100">
          <span
            v-for="segment in segments"
            :key="segment.key"
            :style="{ width: `${(segment.tokens / Math.max(displayedTokens, 1)) * 100}%`, backgroundColor: segment.color }"
          />
        </div>

        <!-- 来源图例 -->
        <ul class="mt-2.5 space-y-1">
          <li v-for="segment in segments" :key="segment.key" class="flex items-center gap-2 text-xs text-gray-500">
            <span class="h-2 w-2 shrink-0 rounded-full" :style="{ backgroundColor: segment.color }" />
            <span class="flex-1">{{ segment.label }}</span>
            <span class="font-mono">{{ formatTokens(segment.tokens) }}</span>
          </li>
          <li v-if="segments.length === 0" class="text-xs text-gray-400">还没有用量记录</li>
        </ul>

        <!-- 缓存命中率（≥78% 才显示，ZCode 同阈值） -->
        <div v-if="cacheHitRate !== null" class="mt-2.5 flex items-center justify-between border-t border-gray-100 pt-2.5 text-xs text-gray-500">
          <span>平均缓存命中率</span>
          <span class="font-mono">{{ Math.round(cacheHitRate * 100) }}%</span>
        </div>
      </div>
    </div>
  </div>
</template>
