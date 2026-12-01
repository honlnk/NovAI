<script setup lang="ts">
import { computed, ref } from 'vue'

import type { QueuedMessageView } from '@novai/core/services/types'
import { expandSlashCommand } from '../../constants/slash-commands'
import { expandSkillMentions } from '../../constants/skill-mention'
import AppIcon from '../ui/AppIcon.vue'
import { TOUCH_INLINE_ACTION } from '../ui/touch-target'

/**
 * QueueDock（文档 4 S5）：渲染在输入框正上方。
 * 1 条直接显示行；多条默认折叠成「N 条排队消息」计数头 + 展开箭头；空队列不渲染。
 * 每行三个操作：编辑（行内 input，Enter 存 Esc 取消）、删除（撤回）、立即插话（仅运行中可用）。
 * 显示/指令分离（交互优化计划 §3.2）：行显示 displayLabel（用户原草稿）；编辑提交时
 * 按新草稿重新展开斜杠命令与 #技能 点名（与 ChatPanel 发送链路同序：slash 先、skill 后），
 * text 与 displayLabel 一起回传。
 * 排队消息带附件时（图片与文件上传计划 D10）在文字前显示图标和数量；行内编辑只改文字。
 */
const props = defineProps<{
  queue: QueuedMessageView[]
  running: boolean
  /** 技能名单（编辑重推导 #点名 用，与发送链路同一投影；技能包 §3.3） */
  skillNames: string[]
}>()

const emit = defineEmits<{
  (e: 'edit', id: string, text: string, displayLabel?: string): void
  (e: 'remove', id: string): void
  (e: 'steer', id: string): void
}>()

/** 多条默认折叠成计数头，点击展开 */
const expanded = ref(false)

const queuedCount = computed(() => props.queue.filter((m) => m.placement === 'queued').length)
const steeringCount = computed(() => props.queue.filter((m) => m.placement === 'steering').length)

/** 折叠计数头：两类都计——只写「N 条排队」会让展开后的插话行数对不上 */
const headerLabel = computed(() => {
  if (steeringCount.value > 0 && queuedCount.value > 0) {
    return `${queuedCount.value} 条排队 · ${steeringCount.value} 条插话`
  }
  return steeringCount.value > 0 ? `${steeringCount.value} 条插话` : `${queuedCount.value} 条排队消息`
})

/** 折叠态的可视行：1 条直接显示，多条折叠时只显示计数头（行为空） */
const visibleMessages = computed(() =>
  expanded.value || props.queue.length === 1 ? props.queue : [],
)

const editingId = ref<string | null>(null)
const editingText = ref('')

function startEdit(message: QueuedMessageView) {
  editingId.value = message.id
  // 编辑的是显示草稿（斜杠命令行显示原草稿，不是内部 prompt）
  editingText.value = message.displayLabel ?? message.text
}

function commitEdit() {
  if (editingId.value !== null && editingText.value.trim()) {
    const displayDraft = editingText.value.trim()
    // 编辑重推导（显示/指令分离）：新草稿命中斜杠命令时重新展开为驱动 prompt，
    // #技能 点名句追加其后（与发送链路同序）；发生任一展开时原草稿作为
    // displayLabel 回传；未命中则清除标记（displayLabel 缺省）
    const expanded = expandSkillMentions(expandSlashCommand(displayDraft), props.skillNames)
    emit('edit', editingId.value, expanded, expanded === displayDraft ? undefined : displayDraft)
  }
  editingId.value = null
}

function cancelEdit() {
  editingId.value = null
}
</script>

<template>
  <div
    v-if="queue.length > 0"
    class="mb-2 rounded-lg border border-blue-100 bg-blue-50/60 px-3 py-2 max-sm:max-h-[40dvh] max-sm:overflow-y-auto max-sm:overscroll-contain"
  >
    <!-- 多条：折叠计数头 -->
    <button
      v-if="queue.length > 1"
      type="button"
      class="mb-0 flex w-full items-center gap-2 text-xs font-medium text-blue-700 pointer-coarse:min-h-11"
      @click="expanded = !expanded"
    >
      <AppIcon name="chevron-right" :size="12" class="h-3 w-3 transition-transform" :class="expanded ? 'rotate-90' : ''" />
      {{ headerLabel }}
    </button>

    <!-- 消息行：多条折叠时只显示计数头，展开显示全部。
         触屏（移动端 UI 适配计划 §1.4、§4.3）：动作按钮视觉高度 32px、所在行高 44px、文字不折行；
         命中区靠伪元素外扩到 44 档（ui/touch-target.ts），左右的外扩占的是按钮之间让出的 20px 间距。
         窄屏：消息文字换行最多 3 行，动作按钮组整体落到下一行靠右——留在同一行时三个按钮会把消息
         挤到每行只有几个字（360 宽实测只剩 88px，补上 44px 触点后更窄） -->
    <div
      v-for="message in visibleMessages"
      :key="message.id"
      class="flex flex-wrap items-center gap-x-2 gap-y-1 py-1 text-sm max-sm:items-start pointer-coarse:items-start"
    >
      <span
        class="shrink-0 rounded px-1 py-0.5 text-xs"
        :class="message.placement === 'steering' ? 'bg-amber-100 text-amber-700' : 'bg-blue-100 text-blue-700'"
      >
        {{ message.placement === 'steering' ? '插话' : '排队' }}
      </span>

      <!-- 附件计数（图片与文件上传计划 D10）：文字前显示图标和数量；悬停列出文件名 -->
      <span
        v-if="message.attachments && message.attachments.length > 0"
        class="inline-flex shrink-0 items-center gap-0.5 text-xs text-blue-600"
        :title="message.attachments.map((attachment) => attachment.fileName).join('、')"
        data-testid="queue-attachment-count"
      >
        <AppIcon name="paperclip" :size="12" class="h-3 w-3" />
        {{ message.attachments.length }}
      </span>

      <!-- 编辑态：行内 input，Enter 存 Esc 取消（单行输入框的回车提交不在此列，照常生效） -->
      <input
        v-if="editingId === message.id"
        v-model="editingText"
        type="text"
        class="min-w-0 flex-1 rounded border border-blue-200 bg-white px-2 py-0.5 text-sm outline-none focus:border-blue-400"
        @keydown.enter.prevent="commitEdit"
        @keydown.esc.prevent="cancelEdit"
        @blur="commitEdit"
      >
      <!-- 消息文字：桌面单行截断；窄屏直接换行显示，最多 3 行，超出省略 -->
      <span
        v-else
        class="min-w-0 flex-1 truncate break-words text-gray-700 max-sm:whitespace-normal max-sm:line-clamp-3"
        :title="message.displayLabel ?? message.text"
      >{{ message.displayLabel ?? message.text }}</span>

      <!-- 行操作：编辑 / 删除 / 立即插话（仅运行中可用）。宽屏在消息右侧；窄屏独占一行靠右 -->
      <div class="flex shrink-0 items-center gap-2 max-sm:basis-full max-sm:justify-end pointer-coarse:min-h-11 pointer-coarse:gap-5">
        <button
          v-if="editingId !== message.id"
          type="button"
          class="shrink-0 whitespace-nowrap text-xs text-gray-400 transition-colors hover:text-blue-600 pointer-coarse:flex pointer-coarse:min-h-8 pointer-coarse:items-center"
          :class="TOUCH_INLINE_ACTION"
          title="编辑"
          @click="startEdit(message)"
        >
          编辑
        </button>
        <button
          type="button"
          class="shrink-0 whitespace-nowrap text-xs text-gray-400 transition-colors hover:text-red-600 pointer-coarse:flex pointer-coarse:min-h-8 pointer-coarse:items-center"
          :class="TOUCH_INLINE_ACTION"
          title="撤回这条排队消息"
          @click="emit('remove', message.id)"
        >
          删除
        </button>
        <button
          v-if="message.placement === 'queued'"
          type="button"
          class="shrink-0 whitespace-nowrap text-xs transition-colors pointer-coarse:flex pointer-coarse:min-h-8 pointer-coarse:items-center"
          :class="[TOUCH_INLINE_ACTION, running ? 'text-gray-400 hover:text-amber-600' : 'cursor-not-allowed text-gray-300']"
          :disabled="!running"
          title="升级为插话：下一 step 边界生效（仅运行中可用）"
          @click="running && emit('steer', message.id)"
        >
          立即插话
        </button>
      </div>
    </div>
  </div>
</template>
