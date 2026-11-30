import { computed, ref } from 'vue'
import type { AttachmentInput } from '@novai/core/types/chat'

import {
  ATTACHMENT_COPY,
  classifyFiles,
  readTextAttachment,
  type AttachmentLimits,
  type FileRejection,
} from '../utils/composer-attachments'
import { processImageBrowser, type ImageProcessor } from '../utils/composer-image'

/**
 * 输入框预览条的状态与操作（《图片与文件上传施工计划》§6.2）。
 *
 * 三个入口（按钮、粘贴、拖放）收到的文件都走 `addFiles`：先分拣校验，图片交给可替换的
 * 处理函数重编码，文本文件读成字节；没添加成功的返回拒绝清单，由调用方汇总提示。
 * 处理中的图片先占一个位（预览条显示「处理中…」），处理期间发送按钮禁用。
 *
 * 附件只在内存里，不随草稿持久化；发送失败时用 `takeAll` / `restore` 原样放回（D12）。
 */

export type ComposerAttachment = {
  id: string
  type: 'image' | 'file'
  fileName: string
  /** 处理中（仅图片）：此时 input 为 null，预览条显示「处理中…」 */
  processing: boolean
  /** 发送入口要的内容；处理中为 null */
  input: AttachmentInput | null
  /** 图片：缩略图数据链接 */
  thumbnail?: string
  width?: number
  height?: number
  /** 文本文件：字节数 */
  size?: number
}

export type UseComposerAttachmentsOptions = {
  /** 附件限额（来自附件策略）；取不到时不收任何文件 */
  limits: () => AttachmentLimits | undefined
  /** 当前模型是否支持图片输入；为否时图片一律拒绝 */
  supportsImages: () => boolean
  /** 图片处理函数，缺省用浏览器的实现；测试传假的 */
  processImage?: ImageProcessor
}

/** 一组预览条项里处理完的内容（按顺序；处理中的跳过） */
export function attachmentInputs(items: ComposerAttachment[]): AttachmentInput[] {
  return items.flatMap((item) => (item.input ? [item.input] : []))
}

export function useComposerAttachments(options: UseComposerAttachmentsOptions) {
  const items = ref<ComposerAttachment[]>([])
  const processImage = options.processImage ?? processImageBrowser
  let sequence = 0

  const isProcessing = computed(() => items.value.some((item) => item.processing))
  const isEmpty = computed(() => items.value.length === 0)
  const hasImages = computed(() => items.value.some((item) => item.type === 'image'))
  /** 预览条里有图片、而当前模型不支持图片输入：发送按钮禁用（§13 的界面口径） */
  const imageUnsupported = computed(() => hasImages.value && !options.supportsImages())

  function placeholder(type: 'image' | 'file', fileName: string): ComposerAttachment {
    sequence += 1
    return { id: `attachment-${sequence}`, type, fileName, processing: true, input: null }
  }

  function replace(id: string, patch: Partial<ComposerAttachment>): void {
    const index = items.value.findIndex((item) => item.id === id)
    // 处理期间用户已经把这一项删了：结果丢弃
    if (index < 0) return
    items.value[index] = { ...items.value[index]!, ...patch, processing: false }
  }

  /**
   * 添加一批文件。返回没添加成功的清单（图片处理失败、文本文件读不了都算）。
   * 限额取不到时一个都不收（策略随项目加载，加载前不会有可用的输入框）。
   */
  async function addFiles(files: File[]): Promise<FileRejection[]> {
    const limits = options.limits()
    if (!limits || files.length === 0) return []

    const images = items.value.filter((item) => item.type === 'image').length
    const texts = items.value.filter((item) => item.type === 'file').length
    const { accepted, rejections } = classifyFiles(
      files,
      { images, texts },
      limits,
      { supportsImages: options.supportsImages() },
    )

    // 占位先上（按用户给的顺序，预览条的顺序就是消息里引用的顺序）：
    // 预览条立刻有反馈，处理中的那几项显示「处理中…」
    const slots = accepted.map(({ kind, file }) => ({
      kind,
      file,
      slot: placeholder(kind === 'image' ? 'image' : 'file', file.name),
    }))
    items.value = [...items.value, ...slots.map((entry) => entry.slot)]

    const failed: FileRejection[] = [...rejections]
    const drop = (id: string, fileName: string, reason: string) => {
      items.value = items.value.filter((item) => item.id !== id)
      failed.push({ fileName, reason })
    }

    await Promise.all(
      slots.map(async ({ kind, file, slot }) => {
        if (kind === 'text') {
          try {
            const data = await readTextAttachment(file, limits)
            replace(slot.id, { size: data.byteLength, input: { type: 'file', fileName: file.name, data } })
          } catch (error) {
            drop(slot.id, file.name, error instanceof Error ? error.message : ATTACHMENT_COPY.fileNotUtf8)
          }
          return
        }
        try {
          const processed = await processImage(file, limits)
          replace(slot.id, {
            fileName: processed.fileName,
            thumbnail: processed.thumbnail,
            width: processed.width,
            height: processed.height,
            input: {
              type: 'image',
              fileName: processed.fileName,
              mediaType: processed.mediaType,
              data: processed.data,
              width: processed.width,
              height: processed.height,
              thumbnail: processed.thumbnail,
            },
          })
        } catch (error) {
          drop(slot.id, file.name, error instanceof Error ? error.message : ATTACHMENT_COPY.imageDecodeFailed)
        }
      }),
    )
    return failed
  }

  function remove(id: string): void {
    items.value = items.value.filter((item) => item.id !== id)
  }

  function clear(): void {
    items.value = []
  }

  /** 发送时整条拿走（预览条清空）；失败时把返回的快照交给 `restore` 放回 */
  function takeAll(): ComposerAttachment[] {
    const snapshot = items.value
    items.value = []
    return snapshot
  }

  function restore(snapshot: ComposerAttachment[]): void {
    if (snapshot.length === 0) return
    const restored = snapshot.filter((item) => !items.value.some((current) => current.id === item.id))
    items.value = [...restored, ...items.value]
  }

  /** 发送入口要的内容（只含处理完的；按预览条顺序） */
  function toInputs(): AttachmentInput[] {
    return attachmentInputs(items.value)
  }

  return {
    items,
    isProcessing,
    isEmpty,
    hasImages,
    imageUnsupported,
    addFiles,
    remove,
    clear,
    takeAll,
    restore,
    toInputs,
  }
}
