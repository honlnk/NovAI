<script setup lang="ts">
import type { AttachmentRef, FileAttachmentRef, ImageAttachmentRef } from '@novai/core/types/chat'

import { ATTACHMENT_COPY, formatByteSize } from '../../utils/composer-attachments'
import AppIcon from '../ui/AppIcon.vue'
import { TOUCH_MIN_HEIGHT } from '../ui/touch-target'

/**
 * 气泡里的附件区（《图片与文件上传施工计划》D10、D13）：渲染在用户气泡的引用块上方。
 * 图片显示缩略图（点开原图浮层），文本文件显示「图标 + 文件名 + 大小」的标签（点开在
 * 内容面板只读打开）。只负责展示和抛出点击，取原图与打开文件都由父组件做。
 * 文件标签视觉高度 24px，触屏下自身撑到 44px（缩略图本身 56px，不用管）。
 */
defineProps<{
  attachments: AttachmentRef[]
}>()

const emit = defineEmits<{
  (e: 'open-image', image: ImageAttachmentRef): void
  (e: 'open-file', file: FileAttachmentRef): void
}>()
</script>

<template>
  <div
    v-if="attachments.length > 0"
    class="mb-2 flex flex-wrap items-center gap-2"
    data-testid="message-attachments"
  >
    <template v-for="attachment in attachments" :key="attachment.path">
      <button
        v-if="attachment.type === 'image'"
        type="button"
        class="h-14 w-14 cursor-pointer overflow-hidden rounded-md border border-blue-300 bg-blue-500/40 transition-colors hover:border-blue-100"
        :aria-label="`${ATTACHMENT_COPY.viewImage}：${attachment.fileName}`"
        :title="attachment.fileName"
        data-attachment-kind="image"
        @click="emit('open-image', attachment)"
      >
        <img
          :src="attachment.thumbnail"
          :alt="attachment.fileName"
          class="h-full w-full object-cover"
        >
      </button>
      <button
        v-else
        type="button"
        class="flex max-w-full items-center gap-1.5 rounded-md bg-blue-500/40 px-2 py-1 text-xs text-blue-50 transition-colors hover:bg-blue-500/60"
        :class="TOUCH_MIN_HEIGHT"
        :title="attachment.path"
        data-attachment-kind="file"
        @click="emit('open-file', attachment)"
      >
        <AppIcon name="file-text" :size="14" class="h-3.5 w-3.5 shrink-0" />
        <span class="min-w-0 truncate">{{ attachment.fileName }}</span>
        <span v-if="attachment.size !== undefined" class="shrink-0 text-blue-200">{{ formatByteSize(attachment.size) }}</span>
      </button>
    </template>
  </div>
</template>
