<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import type { AskUserQuestionRequestView } from '@novai/core/services/types'

import { useChatStore } from '../../stores/chat'
import { questionTakeoverHint } from '../../constants/composer-copy'
import { isTouchPrimaryInput } from '../../composables/keyboard'
import { TAKEOVER_HINT_CLASS, TAKEOVER_PANEL_CLASS, TAKEOVER_SCROLL_CLASS } from './takeover-layout'
import TakeoverStopButton from './TakeoverStopButton.vue'
import AppIcon from '../ui/AppIcon.vue'
import { TOUCH_PRIMARY_BUTTON } from '../ui/touch-target'

/**
 * 主动提问的输入区接管（交互优化计划 §8「提问、重命名与删除」）：Agent 提问在原输入
 * 卡片位置紧凑接管——中性面板、细分隔线、固定底部操作，不再用大面积蓝色卡片。
 * 普通编辑器保持挂载但暂时隐藏（草稿保留），队列、停止和会话切换不受影响。
 *
 * 布局（移动端 UI 适配计划 §1.2）：面板限高为视口的 60%（动态视口高度），标题与底部
 * 按钮固定，问题说明、选项、补充文本框在面板内滚动——限高后至少给消息区留下三分之一屏幕。
 * 底部键盘提示只在非窄屏、非触屏显示；按钮组独占右下，文字不折行。类名见 takeover-layout.ts。
 *
 * 键盘（§8）：无编辑焦点时 Enter 提交一次、Escape 跳过；焦点在输入控件/按钮上时
 * 原生键盘行为优先（textarea 里 Enter 换行，修饰键 Ctrl/Cmd+Enter 提交）。
 * 每个请求独立锁定提交（isSubmittingAnswer），失败保留所选与已填文本并就地报错。
 */
const props = defineProps<{
  question: AskUserQuestionRequestView
}>()

const chatStore = useChatStore()

const takeoverRef = ref<HTMLDivElement | null>(null)
/** 提交失败的就地错误行（选择与文本保留在 store，不丢） */
const submitError = ref('')
/** 底部键盘提示：触屏下为空串（面板不显示，类名另按窄屏/触屏隐藏兜底） */
const hint = computed(() => questionTakeoverHint({ touch: isTouchPrimaryInput() }))

onMounted(() => {
  takeoverRef.value?.focus()
})

const canSubmit = computed(() => {
  return chatStore.questionSelection.length > 0 || chatStore.questionText.trim().length > 0
})

function handleSubmit() {
  if (!canSubmit.value || chatStore.isSubmittingAnswer) {
    return
  }
  submitError.value = ''
  const ok = chatStore.submitQuestionAnswer()
  if (!ok) {
    submitError.value = '回答提交失败，你的选择与补充说明已保留，可重试。'
  }
}

function handleSkip() {
  chatStore.skipCurrentQuestion()
}

function optionChecked(label: string) {
  return chatStore.questionSelection.includes(label)
}

/** 键盘路由（§8：输入控件、输入法、按钮原生键盘行为和修饰键优先） */
function handleKeydown(event: KeyboardEvent) {
  const target = event.target
  const tagName = target instanceof HTMLElement ? target.tagName : ''
  // 按钮与单选/复选框：交给原生键盘行为（Enter/Space 各有原生语义，不重复触发）
  if (tagName === 'BUTTON' || tagName === 'INPUT') {
    return
  }
  // 组字期不抢键
  if (event.isComposing) {
    return
  }
  const isTextarea = tagName === 'TEXTAREA'
  if (event.key === 'Enter') {
    if (isTextarea) {
      // textarea 内裸 Enter 换行（原生）；Ctrl/Cmd+Enter 明确提交
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault()
        handleSubmit()
      }
      return
    }
    if (!event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault()
      handleSubmit()
    }
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    handleSkip()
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
    :aria-label="`回答 Agent 提问：${props.question.header || props.question.question}`"
    @keydown="handleKeydown"
  >
    <!-- 标题行（固定）：header 短标题 + 「Agent 提问」 -->
    <div class="flex shrink-0 items-center gap-2.5 border-b border-gray-100 px-3 py-2.5">
      <AppIcon name="circle-help" :size="16" class="h-4 w-4 shrink-0 text-gray-400" />
      <p class="min-w-0 text-sm font-medium text-gray-700">
        <span v-if="props.question.header" class="mr-1.5 rounded bg-gray-100 px-1 py-0.5 text-xs font-normal text-gray-500">{{ props.question.header }}</span>
        Agent 提问
      </p>
    </div>

    <!-- 问题说明 + 选项 + 补充说明（面板内滚动区）：多选/单选与卡片同语义，选择状态仍在 store -->
    <div :class="TAKEOVER_SCROLL_CLASS">
      <p class="whitespace-pre-wrap break-words px-3 pt-2.5 text-sm text-gray-800">{{ props.question.question }}</p>

      <div class="space-y-1.5 px-3 py-2.5">
        <label
          v-for="option in props.question.options"
          :key="option.label"
          class="flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 transition-colors pointer-coarse:min-h-11 pointer-coarse:items-center"
          :class="optionChecked(option.label)
            ? 'border-gray-400 bg-gray-50'
            : 'border-gray-200 bg-white hover:border-gray-300'"
        >
          <!-- 单选／复选框的命中区就是整行的标签（触屏下标签行不小于 44px），体检时只量标签行 -->
          <input
            :type="props.question.multiSelect ? 'checkbox' : 'radio'"
            class="mt-0.5 h-3.5 w-3.5 shrink-0 accent-gray-700"
            data-audit-exempt
            :checked="optionChecked(option.label)"
            @change="chatStore.toggleQuestionOption(option.label)"
          >
          <span class="min-w-0 flex-1 break-words">
            <span class="text-sm text-gray-800">{{ option.label }}</span>
            <span v-if="option.description" class="ml-1.5 text-xs text-gray-500">{{ option.description }}</span>
          </span>
        </label>
        <textarea
          v-model="chatStore.questionText"
          class="w-full resize-y rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 outline-none placeholder:text-gray-400 focus:border-gray-400"
          rows="2"
          placeholder="补充说明（可选）：也可只填写文字不选候选项"
        />
      </div>
    </div>

    <!-- 就地错误行（§8 失败保留选择与错误） -->
    <p v-if="submitError" class="shrink-0 border-t border-gray-100 px-3 py-1.5 text-xs text-red-600" role="alert">{{ submitError }}</p>

    <!-- 固定底部操作：跳过（次）/ 提交回答（主）；无选择也无文本时禁用提交。
         按钮组独占右下（提示隐藏时整行只剩按钮组，仍靠右）；按钮文字不折行 -->
    <div class="flex shrink-0 items-center justify-end gap-2 border-t border-gray-100 px-3 py-2.5">
      <p :class="TAKEOVER_HINT_CLASS" class="mr-auto text-xs text-gray-400">{{ hint }}</p>
      <div class="flex shrink-0 items-center gap-2">
        <!-- 停止仍可用（§8）：接管期间普通工具行隐藏，停止入口随面板保留 -->
        <TakeoverStopButton />
        <button
          type="button"
          class="whitespace-nowrap rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-50"
          :class="TOUCH_PRIMARY_BUTTON"
          title="跳过：Agent 将在不获得答案的情况下调整后续处理"
          @click="handleSkip"
        >跳过问题</button>
        <button
          type="button"
          class="whitespace-nowrap rounded-md bg-gray-900 px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40"
          :class="TOUCH_PRIMARY_BUTTON"
          :disabled="!canSubmit || chatStore.isSubmittingAnswer"
          @click="handleSubmit"
        >{{ chatStore.isSubmittingAnswer ? '提交中…' : '提交回答' }}</button>
      </div>
    </div>
  </div>
</template>
