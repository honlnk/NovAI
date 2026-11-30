import { ATTACHMENT_LIMITS } from '../agent/attachments'
import { isNotFoundError } from '../fs/storage'
import type { Directory } from '../fs/storage'
import type {
  AttachmentInput,
  AttachmentRef,
  FileAttachmentRef,
  ImageAttachmentRef,
} from '../../types/chat'

/**
 * 附件落盘（《图片与文件上传施工计划》§6.6）：发送入口先校验、写文件，再把带引用的消息
 * 放进收件箱。校验不过或写文件失败时这里抛错，调用方不入队——界面收到失败后把草稿和
 * 附件放回输入框。
 *
 * - 图片 → `.novel/attachments/<会话 id>/`（D1）：会话文件里只留路径引用和缩略图；目录对
 *   界面和智能体工具都不可见，随会话删除（D14）。
 * - 参考文件 → `references/`（D9）：属于项目，不随会话删除；重名不覆盖，自动加序号。
 *   第一次用到时才创建，不改项目骨架。
 *
 * 只用目录对象的读状态、写字节、写文本、删除四个动作，不碰目录句柄。
 */

/** 会话图片目录的根（D1）：每个会话一个子目录。 */
export const ATTACHMENTS_DIR = '.novel/attachments'

/** 参考文件目录（D9）。 */
export const REFERENCES_DIR = 'references'

/** 会话图片目录：`.novel/attachments/<会话 id>/` */
export function buildSessionAttachmentsDir(sessionId: string): string {
  return `${ATTACHMENTS_DIR}/${sessionId}`
}

/** D6 的两种输出；DeepSeek 等接口也只认 JPEG/PNG/GIF/WebP 这几种，重编码后只剩这两种。 */
const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/webp'])

const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

type PreparedImage = { ref: ImageAttachmentRef; data: Uint8Array }
type PreparedFile = { fileName: string; text: string; size: number }

/**
 * 把一条消息的附件落盘，返回进收件箱的引用（顺序与入参一致）。
 * 先把全部附件校验一遍（纯计算、不写盘）：任何一个不过就整条拒绝，不留半截文件。
 */
export async function persistAttachments(
  fs: Directory,
  sessionId: string,
  attachments: AttachmentInput[],
): Promise<AttachmentRef[]> {
  const { images, files } = validateAttachments(attachments)

  const written: string[] = []
  try {
    // 图片：本会话目录里重名也不覆盖（同名传两次时后一张另起序号，前一张仍归前一条消息）
    const sessionDir = buildSessionAttachmentsDir(sessionId)
    const imageRefs: ImageAttachmentRef[] = []
    for (const image of images) {
      const fileName = await dedupeFileName(fs, sessionDir, image.ref.fileName)
      const path = `${sessionDir}/${fileName}`
      await fs.writeBytes(path, image.data)
      written.push(path)
      imageRefs.push({ ...image.ref, path, fileName })
    }

    // 参考文件：项目目录里重名加序号（D9）
    const fileRefs: FileAttachmentRef[] = []
    for (const file of files) {
      const fileName = await dedupeFileName(fs, REFERENCES_DIR, file.fileName)
      const path = `${REFERENCES_DIR}/${fileName}`
      await fs.writeText(path, file.text)
      written.push(path)
      fileRefs.push({ type: 'file', path, fileName, size: file.size })
    }

    // 按入参顺序还原：引用的顺序就是用户在预览条里看到的顺序
    let imageIndex = 0
    let fileIndex = 0
    return attachments.map((attachment) =>
      attachment.type === 'image' ? imageRefs[imageIndex++]! : fileRefs[fileIndex++]!,
    )
  } catch (error) {
    // 写到一半失败：把这次写出的文件撤掉，不留孤儿文件，再交给调用方处理
    await Promise.allSettled(written.map((path) => fs.remove(path)))
    throw error
  }
}

/**
 * 删除会话的图片目录（D14）：随会话文件一起删。参考文件属于项目，不动。
 * 目录不存在视为删除成功。
 */
export async function removeSessionAttachments(fs: Directory, sessionId: string): Promise<void> {
  try {
    await fs.remove(buildSessionAttachmentsDir(sessionId), { recursive: true })
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error
    }
  }
}

function validateAttachments(attachments: AttachmentInput[]): { images: PreparedImage[]; files: PreparedFile[] } {
  const images: PreparedImage[] = []
  const files: PreparedFile[] = []

  for (const attachment of attachments) {
    if (attachment.type === 'image') {
      images.push(validateImage(attachment))
    } else {
      files.push(validateFile(attachment))
    }
  }

  if (images.length > ATTACHMENT_LIMITS.maxImagesPerMessage || files.length > ATTACHMENT_LIMITS.maxFilesPerMessage) {
    throw new Error(`每条消息最多 ${ATTACHMENT_LIMITS.maxImagesPerMessage} 张图片、${ATTACHMENT_LIMITS.maxFilesPerMessage} 个文件`)
  }

  return { images, files }
}

function validateImage(image: Extract<AttachmentInput, { type: 'image' }>): PreparedImage {
  const fileName = sanitizeFileName(image.fileName)
  const byteLength = image.data.byteLength
  // base64 长度按 4/3 向上取整（含填充），与界面侧 D6 的判限口径一致
  const base64Length = Math.ceil(byteLength / 3) * 4

  if (byteLength === 0 || !IMAGE_MEDIA_TYPES.has(image.mediaType)) {
    throw new Error(`${fileName}：无法识别的图片格式`)
  }
  if (base64Length > ATTACHMENT_LIMITS.imageMaxBase64Bytes) {
    throw new Error(`${fileName}：压缩后仍超过 ${Math.round(ATTACHMENT_LIMITS.imageMaxBase64Bytes / (1024 * 1024))} MB`)
  }

  return {
    ref: {
      type: 'image',
      path: '',
      mediaType: image.mediaType,
      fileName,
      width: image.width,
      height: image.height,
      thumbnail: image.thumbnail,
    },
    data: image.data,
  }
}

function validateFile(file: Extract<AttachmentInput, { type: 'file' }>): PreparedFile {
  const fileName = sanitizeFileName(file.fileName)
  const dot = fileName.lastIndexOf('.')
  const extension = dot >= 0 ? fileName.slice(dot).toLowerCase() : ''

  if (!(ATTACHMENT_LIMITS.referenceFileExtensions as readonly string[]).includes(extension)) {
    throw new Error(`${fileName}：暂不支持，支持 ${supportedExtensionsLabel()}`)
  }
  if (file.data.byteLength > ATTACHMENT_LIMITS.referenceFileMaxBytes) {
    throw new Error(`${fileName}：超过 ${Math.round(ATTACHMENT_LIMITS.referenceFileMaxBytes / (1024 * 1024))} MB`)
  }

  let text: string
  try {
    text = utf8Decoder.decode(file.data)
  } catch {
    throw new Error(`${fileName}：不是 UTF-8 编码的文本文件`)
  }
  if (text.includes('\0')) {
    throw new Error(`${fileName}：不是 UTF-8 编码的文本文件`)
  }

  return { fileName, text, size: file.data.byteLength }
}

/** 界面提示里的扩展名清单（§6.2 文案）：去点、yaml 与 yml 合写。 */
function supportedExtensionsLabel(): string {
  return 'md、txt、json、csv、log、xml、yaml'
}

/** 取路径的最后一段当文件名；为空或只是「.」「..」的拒收。 */
function sanitizeFileName(rawName: string): string {
  const fileName = rawName.replace(/\\/g, '/').split('/').pop()?.trim() ?? ''
  if (!fileName || fileName === '.' || fileName === '..') {
    throw new Error('附件文件名无效')
  }
  return fileName
}

/**
 * 重名加序号（D9）：名字.ext → 名字-2.ext、名字-3.ext…直到不与现有条目重名，绝不覆盖。
 * 空扩展名（如 README）也照此处理；目录不存在时 stat 返回 null，直接用原名。
 */
async function dedupeFileName(fs: Directory, dir: string, fileName: string): Promise<string> {
  const dot = fileName.lastIndexOf('.')
  const base = dot > 0 ? fileName.slice(0, dot) : fileName
  const extension = dot > 0 ? fileName.slice(dot) : ''

  let candidate = fileName
  let serial = 1
  while (await fs.stat(`${dir}/${candidate}`) !== null) {
    serial += 1
    candidate = `${base}-${serial}${extension}`
  }
  return candidate
}
