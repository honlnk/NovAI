<script setup lang="ts">
import type { ComposerAttachment } from '../../composables/useComposerAttachments'
import { ATTACHMENT_COPY, formatByteSize } from '../../utils/composer-attachments'
import AppIcon from '../ui/AppIcon.vue'

/**
 * 预览条（《图片与文件上传施工计划》§6.2）：编辑器上方，列出这条消息要带的附件。
 * 图片显示 56 像素见方的缩略图（点开原图浮层，取图由父组件做），文件显示「图标 + 文件名 + 大小」的标签，
 * 右上角各有一个删除按钮。
 * 还有图片在处理时显示「处理中…」（发送按钮由父组件禁用）；当前模型不支持图片而预览条里
 * 有图片时，图片上标出「当前模型不支持」。
 */
defineProps<{
  items: ComposerAttachment[]
  processing: boolean
  imageUnsupported: boolean
}>()

const emit = defineEmits<{
  (e: 'remove', id: string): void
  /** 点了处理完的图片缩略图：看大图 */
  (e: 'preview', item: ComposerAttachment): void
}>()
</script>

<template>
  <div
    v-if="items.length > 0"
    class="mb-2 flex flex-wrap items-center gap-2.5"
    data-testid="composer-attachment-strip"
  >
    <div
      v-for="item in items"
      :key="item.id"
      class="relative"
      :data-attachment-id="item.id"
      :data-attachment-state="item.processing ? 'processing' : 'ready'"
    >
      <!-- 图片：56px 缩略图。处理完的是按钮，点开原图浮层；处理中先放占位 -->
      <template v-if="item.type === 'image'">
        <!-- 图本身不许拖：输入卡片接着拖放，一拖又会被当成文件加回来。
             「当前模型不支持」的角标盖在按钮里但不接事件，整个方块都能点 -->
        <button
          v-if="item.thumbnail"
          type="button"
          class="relative block h-14 w-14 cursor-pointer overflow-hidden rounded-lg border border-gray-200 bg-gray-100 transition-colors hover:border-gray-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-500"
          :class="imageUnsupported ? 'opacity-60' : ''"
          :aria-label="`${ATTACHMENT_COPY.viewImage}：${item.fileName}`"
          :title="ATTACHMENT_COPY.viewImage"
          data-testid="composer-attachment-thumbnail"
          @click="emit('preview', item)"
        >
          <img
            :src="item.thumbnail"
            :alt="item.fileName"
            class="h-full w-full object-cover"
            draggable="false"
          >
          <!-- 角标文字在 56px 里折成两行（「当前模型」「不支持」），不截断：单行放不下七个字，
               截断后只剩「当前模…」。字号随全站下限 12px -->
          <span
            v-if="imageUnsupported && !item.processing"
            class="pointer-events-none absolute inset-x-0 bottom-0 rounded-b-lg bg-gray-900/70 px-0.5 text-center text-xs leading-4 text-white"
          >{{ ATTACHMENT_COPY.unsupportedBadge }}</span>
        </button>
        <div v-else class="h-14 w-14 overflow-hidden rounded-lg border border-gray-200 bg-gray-100">
          <div class="flex h-full w-full items-center justify-center text-gray-400">
            <AppIcon name="image" :size="20" class="h-5 w-5" />
          </div>
        </div>
      </template>

      <!-- 文本文件：图标 + 文件名 + 大小 -->
      <div
        v-else
        class="flex max-w-56 items-center gap-1.5 rounded-lg border border-gray-200 bg-gray-50 py-2 pl-2.5 pr-5 text-xs text-gray-700"
      >
        <AppIcon name="file-text" :size="14" class="h-3.5 w-3.5 shrink-0 text-gray-400" />
        <span class="min-w-0 truncate" :title="item.fileName">{{ item.fileName }}</span>
        <span v-if="item.size !== undefined" class="shrink-0 text-gray-400">{{ formatByteSize(item.size) }}</span>
      </div>

      <!-- 删除按钮：视觉 20px，触屏下命中区外扩到 44 档。它是缩略图按钮的兄弟、压在上层，
           点删除不会触发预览；代价是触屏下缩略图右上角那一块归删除，看图要点中下部 -->
      <button
        type="button"
        class="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-gray-800 text-white shadow-sm transition-colors hover:bg-gray-600 pointer-coarse:after:absolute pointer-coarse:after:-inset-3 pointer-coarse:after:content-['']"
        :aria-label="`${ATTACHMENT_COPY.remove}：${item.fileName}`"
        :title="ATTACHMENT_COPY.remove"
        @click="emit('remove', item.id)"
      >
        <AppIcon name="x" :size="12" />
      </button>
    </div>

    <span
      v-if="processing"
      class="inline-flex items-center gap-1.5 text-xs text-gray-400"
      role="status"
    >
      <AppIcon name="loader-circle" :size="14" class="h-3.5 w-3.5 animate-spin" />
      {{ ATTACHMENT_COPY.processing }}
    </span>
  </div>
</template>
