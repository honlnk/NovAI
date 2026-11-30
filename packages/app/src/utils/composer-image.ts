import { ATTACHMENT_COPY, THUMBNAIL_EDGE, imageTooLargeReason, type AttachmentLimits } from './composer-attachments'

/**
 * 浏览器里的图片处理（《图片与文件上传施工计划》§6.3、D6）。
 *
 * 全部用画布接口，不引第三方库：解码原图（浏览器按拍摄方向摆正）→ 长边超过上限就等比缩小
 * → 有透明像素导出 PNG、没有导出 WebP → 导出结果的 base64 超限就降档再试一次 → 另画一张
 * 小缩略图给历史消息直接显示。重编码顺带去掉了原图的元数据（含位置信息）。
 *
 * 这段依赖浏览器的图片与画布，单元测试里跑不了，所以做成可替换的：`useComposerAttachments`
 * 接收一个 `ImageProcessor`，缺省是这里的 `processImageBrowser`，测试时传假的。
 */

export type ProcessedImage = {
  fileName: string
  mediaType: 'image/png' | 'image/webp'
  data: Uint8Array
  width: number
  height: number
  /** 缩略图的数据链接 */
  thumbnail: string
}

/** 图片处理函数：成功返回重编码结果，失败抛 `ImageProcessingError`（带 §6.2 的原因） */
export type ImageProcessor = (file: File, limits: AttachmentLimits) => Promise<ProcessedImage>

export class ImageProcessingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImageProcessingError'
  }
}

/** base64 长度按 4/3 向上取整（含填充），与引擎判限的口径一致 */
function base64Length(byteLength: number): number {
  return Math.ceil(byteLength / 3) * 4
}

type DecodedImage = { image: HTMLImageElement; release: () => void }

/** 用 <img> 解码：空文件按「无法识别的图片格式」报，解码失败（HEIC、损坏文件）按「无法读取」报；方向由浏览器按 EXIF 摆正 */
async function decodeImage(file: File): Promise<DecodedImage> {
  if (file.size === 0) {
    throw new ImageProcessingError(ATTACHMENT_COPY.imageUnrecognized)
  }
  const url = URL.createObjectURL(file)
  const image = new Image()
  image.decoding = 'async'
  try {
    image.src = url
    await image.decode()
    if (image.naturalWidth === 0 || image.naturalHeight === 0) {
      throw new ImageProcessingError(ATTACHMENT_COPY.imageUnrecognized)
    }
  } catch (error) {
    URL.revokeObjectURL(url)
    if (error instanceof ImageProcessingError) throw error
    throw new ImageProcessingError(ATTACHMENT_COPY.imageDecodeFailed)
  }
  return { image, release: () => URL.revokeObjectURL(url) }
}

/** 画到不超过 longEdge 的画布上（不放大小图） */
function render(image: HTMLImageElement, longEdge: number): HTMLCanvasElement {
  const scale = Math.min(1, longEdge / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) {
    throw new ImageProcessingError(ATTACHMENT_COPY.imageDecodeFailed)
  }
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  // 动图只取第一帧（<img> 默认画的就是当前帧，解码完即首帧）
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

/** 有任何一个像素不是完全不透明，就按带透明通道处理 */
function hasTransparency(canvas: HTMLCanvasElement): boolean {
  const context = canvas.getContext('2d')
  if (!context) {
    return false
  }
  const alpha = context.getImageData(0, 0, canvas.width, canvas.height).data
  for (let index = 3; index < alpha.length; index += 4) {
    if (alpha[index] !== 255) {
      return true
    }
  }
  return false
}

const EXPORT_FAILED = () => new ImageProcessingError(ATTACHMENT_COPY.imageDecodeFailed)

function encode(canvas: HTMLCanvasElement, mediaType: 'image/png' | 'image/webp', quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(EXPORT_FAILED())
          return
        }
        if (mediaType === 'image/webp' && blob.type !== 'image/webp') {
          // 浏览器不支持 WebP 编码时 toBlob 会退回别的格式：按 PNG 重新导出
          canvas.toBlob((png) => (png ? resolve(png) : reject(EXPORT_FAILED())), 'image/png')
          return
        }
        resolve(blob)
      },
      mediaType,
      quality,
    )
  })
}

/** 导出一次：按透明与不定格式 */
async function exportOnce(
  image: HTMLImageElement,
  longEdge: number,
  quality: number,
): Promise<{ blob: Blob; mediaType: 'image/png' | 'image/webp'; width: number; height: number }> {
  const canvas = render(image, longEdge)
  const mediaType = hasTransparency(canvas) ? 'image/png' : 'image/webp'
  const blob = await encode(canvas, mediaType, quality)
  return { blob, mediaType: blob.type === 'image/png' ? 'image/png' : 'image/webp', width: canvas.width, height: canvas.height }
}

export const processImageBrowser: ImageProcessor = async (file, limits) => {
  const { image, release } = await decodeImage(file)
  try {
    let result = await exportOnce(image, limits.imageMaxEdge, limits.imagePrimaryQuality)
    if (base64Length(result.blob.size) > limits.imageMaxBase64Bytes) {
      // 降档重试（D6）：长边 1600、质量 0.75；仍超限就拒绝
      result = await exportOnce(image, limits.imageFallbackEdge, limits.imageFallbackQuality)
      if (base64Length(result.blob.size) > limits.imageMaxBase64Bytes) {
        throw new ImageProcessingError(imageTooLargeReason(limits))
      }
    }

    const thumbnailCanvas = render(image, THUMBNAIL_EDGE)
    return {
      fileName: imageFileName(file.name, result.mediaType),
      mediaType: result.mediaType,
      data: new Uint8Array(await result.blob.arrayBuffer()),
      width: result.width,
      height: result.height,
      thumbnail: thumbnailCanvas.toDataURL('image/png'),
    }
  } finally {
    release()
  }
}

/** 落盘用的文件名：扩展名跟导出格式走（截图粘贴进来的文件常常没有名字，按格式起一个） */
function imageFileName(rawName: string, mediaType: 'image/png' | 'image/webp'): string {
  const extension = mediaType === 'image/png' ? '.png' : '.webp'
  const base = rawName.replace(/\.[^.]*$/, '').trim() || `图片-${Date.now()}`
  return `${base}${extension}`
}
