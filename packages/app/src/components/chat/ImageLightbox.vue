<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { readAttachmentImage } from '@novai/core/services/attachment-service'

import { ATTACHMENT_COPY } from '../../utils/composer-attachments'
import AppIcon from '../ui/AppIcon.vue'
import type { LightboxImage } from './lightbox-image'

/**
 * 原图浮层（《图片与文件上传施工计划》D13）：点气泡里或预览条里的缩略图，在应用内的浮层里看原图。
 * 看图交互借鉴同级项目 gpt-image-studio 的图片预览（只借交互，不要它的编辑、下载那排按钮）：
 * - 滚轮缩放（以光标为锚点，0.5–4 倍），触屏双指缩放；
 * - 按住拖动平移；
 * - 双击复位；
 * - 点图片以外的空白处或按 Esc 关闭；拖动过的那次按压不算点击。
 * 已发送的原图经附件服务按会话和路径读回（引用来自落盘的会话文件，路径限制在服务层）；读不到时在浮层里说明原因。
 */
const props = defineProps<{
  projectId: string
  sessionId: string
  /** 要看的图；null 表示关闭 */
  image: LightboxImage | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

/** 正在看的图的名字（无障碍标签与替代文字用） */
const fileLabel = computed(() =>
  props.image?.kind === 'sent' ? props.image.image.fileName : (props.image?.fileName ?? ''),
)

const ZOOM_MIN = 0.5
const ZOOM_MAX = 4
/** 滚轮按增量比例缩放：触控板的小增量与鼠标滚轮的一格都顺手（一格 deltaY=100 约放大 1.16 倍） */
const WHEEL_SENSITIVITY = 0.0015
/** 按下后移动超过这个距离（像素）算拖动，松开时不当作点击 */
const DRAG_THRESHOLD_PX = 3

const src = ref<string | null>(null)
/** 读取失败的原因（附件服务给出，文件不存在时即 §6.2 的文案） */
const errorMessage = ref<string | null>(null)
const loading = ref(false)
/** 请求序号：浮层关了又开时，晚到的旧结果不覆盖新图 */
let requestSeq = 0

const stageRef = ref<HTMLElement | null>(null)
const zoom = ref(1)
const panX = ref(0)
const panY = ref(0)
const isDragging = ref(false)
/** 按下的指针（双指时两个）：id → 上一次的位置 */
const pointers = new Map<number, { x: number; y: number }>()
/** 这次按压累计移动的距离 */
let dragDistance = 0
let didDrag = false
let pointerDownOnStage = false

function resetView() {
  zoom.value = 1
  panX.value = 0
  panY.value = 0
}

watch(
  () => props.image,
  async (image) => {
    resetView()
    pointers.clear()
    isDragging.value = false
    requestSeq += 1
    const seq = requestSeq
    src.value = null
    errorMessage.value = null
    loading.value = false
    if (!image) return
    if (image.kind === 'composer') {
      // 预览条里的图：内容已经在手上，不用读盘
      src.value = image.dataUrl
      return
    }
    loading.value = true
    try {
      const dataUrl = await readAttachmentImage(props.projectId, props.sessionId, image.image)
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

function clampZoom(value: number) {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(value.toFixed(3))))
}

/**
 * 从 from 缩放到 to，锚点（相对舞台中心的偏移）底下的图片内容不动。
 * 变换是 scale(zoom) translate(pan)，原点在中心：局部点 u 落在屏幕偏移 z·(u + pan) 处，
 * 令 z'·(u + pan') = z·(u + pan)，得 pan' = pan + a·(1/z' − 1/z)。
 */
function zoomAround(from: number, to: number, anchorX: number, anchorY: number) {
  const next = clampZoom(to)
  if (next === from) return
  panX.value = panX.value + anchorX * (1 / next - 1 / from)
  panY.value = panY.value + anchorY * (1 / next - 1 / from)
  zoom.value = next
}

/** 锚点相对舞台中心的偏移：舞台铺满浮层、内边距对称，舞台中心就是图片的变换原点 */
function anchorOf(clientX: number, clientY: number) {
  const rect = stageRef.value?.getBoundingClientRect()
  return {
    x: clientX - (rect ? rect.left + rect.width / 2 : 0),
    y: clientY - (rect ? rect.top + rect.height / 2 : 0),
  }
}

function handleWheel(event: WheelEvent) {
  // 不交给浏览器（否则 Ctrl+滚轮会缩放整个页面）
  event.preventDefault()
  if (!src.value) return
  const anchor = anchorOf(event.clientX, event.clientY)
  zoomAround(zoom.value, zoom.value * Math.exp(-event.deltaY * WHEEL_SENSITIVITY), anchor.x, anchor.y)
}

function onPointerDown(event: PointerEvent) {
  if (event.pointerType === 'mouse' && event.button !== 0) return
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  // 捕获之后 move / up 的 target 都是舞台，所以「按的是不是空白处」要在按下这一刻记
  pointerDownOnStage = event.target === event.currentTarget
  isDragging.value = true
  dragDistance = 0
  didDrag = false
  try {
    stageRef.value?.setPointerCapture(event.pointerId)
  } catch {
    // 没捕获到也不耽误拖：舞台铺满浮层，指针还在里面时 move / up 照样冒泡上来
  }
}

function onPointerMove(event: PointerEvent) {
  const previous = pointers.get(event.pointerId)
  if (!previous || !src.value) return
  const current = { x: event.clientX, y: event.clientY }
  pointers.set(event.pointerId, current)
  if (pointers.size >= 2) {
    // 双指：先让中点底下的内容跟到新的中点，再以新中点为锚点按两指间距的比例缩放
    const other = [...pointers.values()].find((point) => point !== current)!
    const before = { x: (previous.x + other.x) / 2, y: (previous.y + other.y) / 2 }
    const after = { x: (current.x + other.x) / 2, y: (current.y + other.y) / 2 }
    panX.value += (after.x - before.x) / zoom.value
    panY.value += (after.y - before.y) / zoom.value
    const beforeDistance = Math.hypot(previous.x - other.x, previous.y - other.y)
    const afterDistance = Math.hypot(current.x - other.x, current.y - other.y)
    if (beforeDistance > 0) {
      const anchor = anchorOf(after.x, after.y)
      zoomAround(zoom.value, zoom.value * (afterDistance / beforeDistance), anchor.x, anchor.y)
    }
    didDrag = true
    return
  }
  dragDistance += Math.hypot(current.x - previous.x, current.y - previous.y)
  if (dragDistance > DRAG_THRESHOLD_PX) didDrag = true
  panX.value += (current.x - previous.x) / zoom.value
  panY.value += (current.y - previous.y) / zoom.value
}

function onPointerUp(event: PointerEvent) {
  pointers.delete(event.pointerId)
  if (pointers.size === 0) isDragging.value = false
}

function handleStageClick() {
  if (didDrag || !pointerDownOnStage) return
  emit('close')
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="image"
      class="fixed inset-0 z-50 overflow-hidden bg-black/80 select-none"
      role="dialog"
      aria-modal="true"
      :aria-label="`${ATTACHMENT_COPY.viewImage}：${fileLabel}`"
      data-testid="image-lightbox"
    >
      <!-- 舞台：整层都是操作面（缩放、平移、点空白关闭）。
           指针捕获会把 click / dblclick 的目标重定向到舞台，所以这两类监听都挂在舞台上 -->
      <div
        ref="stageRef"
        class="absolute inset-0 flex touch-none items-center justify-center p-4"
        :class="isDragging ? 'cursor-grabbing' : src ? 'cursor-grab' : ''"
        data-testid="image-lightbox-stage"
        @wheel="handleWheel"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @click="handleStageClick"
        @dblclick="resetView"
      >
        <!-- 变换盒：与舞台内容区同大、图片居中，缩放原点（盒子中心）就是图片中心。
             没按住时给 100ms 过渡（滚轮一格一格缩放、双击复位都顺一些），按住拖动时不过渡 -->
        <div
          class="relative flex h-full w-full items-center justify-center"
          :class="isDragging ? undefined : 'transition-transform duration-100 ease-out'"
          :style="{ transform: `scale(${zoom}) translate(${panX}px, ${panY}px)` }"
          data-testid="image-lightbox-transform"
        >
          <img
            v-if="src"
            :src="src"
            :alt="fileLabel"
            class="max-h-full max-w-full rounded-md object-contain shadow-lg"
            draggable="false"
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
        </div>
      </div>
      <!-- 关闭按钮：触屏没有 Esc，给一个明确的落点（点空白处也会关）。触屏下 44×44 -->
      <button
        type="button"
        class="absolute right-4 top-4 z-10 flex h-10 w-10 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/10 hover:text-white pointer-coarse:h-11 pointer-coarse:w-11"
        aria-label="关闭"
        @click="emit('close')"
      >
        <AppIcon name="x" :size="24" />
      </button>
    </div>
  </Teleport>
</template>
