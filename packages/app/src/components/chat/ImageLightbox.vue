<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { readAttachmentImage } from '@novai/core/services/attachment-service'
import type { ImageAttachmentRef } from '@novai/core/types/chat'

import { ATTACHMENT_COPY } from '../../utils/composer-attachments'
import AppIcon from '../ui/AppIcon.vue'

/**
 * 原图浮层（《图片与文件上传施工计划》D13）：点气泡里的缩略图，在应用内的浮层里看原图。
 * 深色遮罩、图片居中按视口缩放，点任意处或按 Esc 关闭。原图经附件服务按会话和路径读回
 * （引用来自落盘的会话文件，路径限制在服务层）；读不到时在浮层里说明原因。
 */
const props = defineProps<{
  projectId: string
  sessionId: string
  /** 要看的图；null 表示关闭 */
  image: ImageAttachmentRef | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const src = ref<string | null>(null)
/** 读取失败的原因（附件服务给出，文件不存在时即 §6.2 的文案） */
const errorMessage = ref<string | null>(null)
const loading = ref(false)
/** 请求序号：浮层关了又开时，晚到的旧结果不覆盖新图 */
let requestSeq = 0

watch(
  () => props.image,
  async (image) => {
    requestSeq += 1
    const seq = requestSeq
    src.value = null
    errorMessage.value = null
    loading.value = false
    if (!image) return
    loading.value = true
    try {
      const dataUrl = await readAttachmentImage(props.projectId, props.sessionId, image)
      if (seq !== requestSeq) return
      src.value = dataUrl
    } catch (error) {
      if (seq !== requestSeq) return
      errorMessage.value = error instanceof Error && error.message ? error.message : ATTACHMENT_COPY.lightboxMissing
    } finally {
      if (seq === requestSeq) loading.value = false
    }
  },
  { immediate: true },
)

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.image) {
    event.preventDefault()
    emit('close')
  }
}

onMounted(() => window.addEventListener('keydown', handleKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', handleKeydown))
</script>

<template>
  <Teleport to="body">
    <div
      v-if="image"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
      role="dialog"
      aria-modal="true"
      :aria-label="`${ATTACHMENT_COPY.viewImage}：${image.fileName}`"
      data-testid="image-lightbox"
      @click="emit('close')"
    >
      <img
        v-if="src"
        :src="src"
        :alt="image.fileName"
        class="max-h-full max-w-full rounded-md object-contain shadow-lg"
      >
      <div
        v-else-if="loading"
        class="text-white/80"
        role="status"
        aria-label="正在加载原图"
      >
        <AppIcon name="loader-circle" :size="32" class="h-8 w-8 animate-spin" />
      </div>
      <p v-else class="text-sm text-white/90" role="alert">
        {{ errorMessage ?? ATTACHMENT_COPY.lightboxMissing }}
      </p>
      <!-- 关闭按钮：点击冒泡到遮罩即关闭（整层点任意处都关），这里只给键盘与读屏一个明确的落点；
           触屏下撑到 44×44（视觉 40，差 4px 不够触点档） -->
      <button
        type="button"
        class="absolute right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/10 hover:text-white pointer-coarse:h-11 pointer-coarse:w-11"
        aria-label="关闭"
      >
        <AppIcon name="x" :size="24" />
      </button>
    </div>
  </Teleport>
</template>
