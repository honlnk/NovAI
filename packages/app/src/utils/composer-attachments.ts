import type { AttachmentPolicyView } from '@novai/core/services/types'

/**
 * 输入框附件的校验与文案（《图片与文件上传施工计划》§6.2、§6.4）。
 *
 * 界面这边先把能提前判断的都判掉——类型、数量、大小、编码——不让明显不合格的文件
 * 走到落盘那一步才报错。限额数值一律来自附件策略（引擎那一份），这里不另写。
 */

/** 附件限额（与引擎的限额常量同一类型） */
export type AttachmentLimits = AttachmentPolicyView['limits']

/** 没添加成功的文件及其原因；原因不含文件名前缀，汇总时再拼 */
export type FileRejection = { fileName: string; reason: string }

/** 文件选择框放行的类型：图片按 MIME 前缀放行，文本文件按扩展名 */
export const ATTACHMENT_ACCEPT = 'image/*,.md,.txt,.json,.csv,.log,.xml,.yaml,.yml'

/** 预览条与气泡里缩略图的大小 */
export const THUMBNAIL_EDGE = 96

/**
 * 浏览器没给出图片 MIME 时按扩展名认图片（部分来源拖进来的文件没有类型）。
 * HEIC 也在这里：它解码会失败，要走到图片处理那一侧才能给出「请先转成 JPG 或 PNG」的提示。
 */
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.heic', '.heif', '.svg'])

/**
 * 全部文案（§6.2 的表，不留给施工时现编）。带数字的几条按限额数值生成，
 * 见 `unsupportedFileReason` / `tooLargeFileReason` / `tooManyReason`。
 */
export const ATTACHMENT_COPY = {
  /** 附件按钮悬停 */
  addButton: '添加图片或参考文件',
  /** 附件按钮悬停（当前模型不支持图片输入时） */
  addButtonNoImage: '当前模型不支持图片输入',
  /** 预览条处理中 */
  processing: '处理中…',
  /** 图片格式无法识别 */
  imageUnrecognized: '无法识别的图片格式',
  /** 图片解码失败 */
  imageDecodeFailed: '无法读取这张图片，请先转成 JPG 或 PNG',
  /** 不是 UTF-8 文本 */
  fileNotUtf8: '不是 UTF-8 编码的文本文件',
  /** 当前模型不支持图片输入时，图片入口的拒绝原因 */
  imageNotSupported: '当前模型不支持图片输入，未添加图片',
  /** 预览条里已有图片而当前模型不支持：发送按钮的提示 */
  removeImageHint: '请先移除图片，或切回支持图片的模型',
  /** 预览条里图片的角标 */
  unsupportedBadge: '当前模型不支持',
  /** 原图读取失败（浮层内） */
  lightboxMissing: '图片文件不存在或已被删除',
  /** 删除附件按钮的无障碍标签 */
  remove: '移除附件',
  /** 点缩略图看原图 */
  viewImage: '查看原图',
} as const

/** 文件扩展名（小写、带点）；没有扩展名返回空串 */
export function fileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot >= 0 ? fileName.slice(dot).toLowerCase() : ''
}

export function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || IMAGE_EXTENSIONS.has(fileExtension(file.name))
}

/** 大小显示：与引擎里清单的写法一致（12 KB、1.5 MB） */
export function formatByteSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** 文本文件类型不支持的原因 */
export function unsupportedFileReason(limits: AttachmentLimits): string {
  return `暂不支持，支持 ${supportedExtensionsLabel(limits)}`
}

/** 文本文件过大的原因 */
export function tooLargeFileReason(limits: AttachmentLimits): string {
  return `超过 ${Math.round(limits.referenceFileMaxBytes / (1024 * 1024))} MB`
}

/** 数量超限的原因 */
export function tooManyReason(limits: AttachmentLimits): string {
  return `每条消息最多 ${limits.maxImagesPerMessage} 张图片、${limits.maxFilesPerMessage} 个文件`
}

/** 图片降档后仍超限的原因 */
export function imageTooLargeReason(limits: AttachmentLimits): string {
  return `压缩后仍超过 ${Math.round(limits.imageMaxBase64Bytes / (1024 * 1024))} MB`
}

/** 白名单扩展名的提示写法：去点、yaml 与 yml 合写 */
function supportedExtensionsLabel(limits: AttachmentLimits): string {
  const seen: string[] = []
  for (const extension of limits.referenceFileExtensions) {
    const name = extension.replace(/^\./, '')
    if (name === 'yml' && seen.includes('yaml')) continue
    seen.push(name)
  }
  return seen.join('、')
}

/** 收下的一个文件：图片交给处理函数重编码，文本文件读成字节 */
export type AcceptedFile = { kind: 'image' | 'text'; file: File }

/** 分拣结果：收下的按用户给的顺序，其余是拒绝 */
export type ClassifiedFiles = {
  accepted: AcceptedFile[]
  rejections: FileRejection[]
}

/**
 * 把一批文件分拣成图片与文本文件，并做同步就能判断的校验（类型、数量、模型是否支持图片）。
 * 大小与编码要读过文件才知道，放在 `readTextAttachment` 里。
 * `current` 是预览条里已有的数量，数量上限按合计算；超出的那几个逐个拒绝。
 */
export function classifyFiles(
  files: File[],
  current: { images: number; texts: number },
  limits: AttachmentLimits,
  options: { supportsImages: boolean },
): ClassifiedFiles {
  const result: ClassifiedFiles = { accepted: [], rejections: [] }
  let images = current.images
  let texts = current.texts

  for (const file of files) {
    if (isImageFile(file)) {
      if (!options.supportsImages) {
        result.rejections.push({ fileName: file.name, reason: ATTACHMENT_COPY.imageNotSupported })
        continue
      }
      if (images >= limits.maxImagesPerMessage) {
        result.rejections.push({ fileName: file.name, reason: tooManyReason(limits) })
        continue
      }
      images += 1
      result.accepted.push({ kind: 'image', file })
      continue
    }
    if (!(limits.referenceFileExtensions as readonly string[]).includes(fileExtension(file.name))) {
      result.rejections.push({ fileName: file.name, reason: unsupportedFileReason(limits) })
      continue
    }
    if (texts >= limits.maxFilesPerMessage) {
      result.rejections.push({ fileName: file.name, reason: tooManyReason(limits) })
      continue
    }
    texts += 1
    result.accepted.push({ kind: 'text', file })
  }
  return result
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

/**
 * 读取文本文件并校验大小与编码。不合格时抛出的错误带 §6.2 的原因（不含文件名前缀）。
 */
export async function readTextAttachment(file: File, limits: AttachmentLimits): Promise<Uint8Array> {
  if (file.size > limits.referenceFileMaxBytes) {
    throw new Error(tooLargeFileReason(limits))
  }
  const data = new Uint8Array(await file.arrayBuffer())
  let text: string
  try {
    text = utf8Decoder.decode(data)
  } catch {
    throw new Error(ATTACHMENT_COPY.fileNotUtf8)
  }
  if (text.includes('\0')) {
    throw new Error(ATTACHMENT_COPY.fileNotUtf8)
  }
  return data
}

/** 「文件名：原因」 */
export function describeRejection(rejection: FileRejection): string {
  return `${rejection.fileName}：${rejection.reason}`
}

/** 没添加成功的汇总提示；没有拒绝时返回空串 */
export function rejectionSummary(rejections: FileRejection[]): string {
  if (rejections.length === 0) {
    return ''
  }
  return `有 ${rejections.length} 个文件未添加：${rejections.map(describeRejection).join('；')}`
}
