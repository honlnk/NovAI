import { attachOutlineReminder } from './prompt'
import { REFERENCE_FILE_EXTENSIONS } from '../tools/path'
import type { ModelView } from './model-view'
import type { AgentImageRef, AgentMessage, AgentUserMessage } from './messages'
import type { Directory } from '../fs/storage'
import type { AttachmentRef, FileAttachmentRef, ImageAttachmentRef } from '../../types/chat'
import type { ProjectConfig } from '../../types/project'

/**
 * 附件的引擎侧出口（《图片与文件上传施工计划》§6.6）：限额常量、门控、请求装配、
 * 参考文件清单与占位文字。界面经附件策略（services/attachment-service）取同一份限额数值。
 */

// ---------- 限额（D6 / D7 / D9） ----------

export const ATTACHMENT_LIMITS = {
  /** 每条消息的图片上限（D7） */
  maxImagesPerMessage: 5,
  /** 每条消息的参考文件上限（D7） */
  maxFilesPerMessage: 5,
  /** 单次请求的图片预算：base64 字节口径，最新一条用户消息里的图不计入（D7） */
  requestImageBudgetBytes: 20 * 1024 * 1024,
  /** 图片长边上限，超过等比缩小（D6） */
  imageMaxEdge: 2000,
  /** 首次导出的 WebP 质量（D6） */
  imagePrimaryQuality: 0.9,
  /** 编码后 base64 仍超过此上限时降档重试（D6） */
  imageMaxBase64Bytes: 5 * 1024 * 1024,
  /** 降档重试：长边与质量（D6） */
  imageFallbackEdge: 1600,
  imageFallbackQuality: 0.75,
  /** 参考文件单个上限（D9） */
  referenceFileMaxBytes: 1024 * 1024,
  /** 参考文件扩展名白名单（D9）；与 ReadFile 的可读集合同源（tools/path.ts），智能体才读得回来 */
  referenceFileExtensions: REFERENCE_FILE_EXTENSIONS,
} as const

// ---------- 门控（U1 / U2 / D4） ----------

/**
 * 门控的判定函数：当前模型是否支持图片输入——「不支持就不允许添加图片」这条规则的引擎出口。
 * 开发分支上门控不生效，恒为「支持」（D4）；多模型分支合并后换成读当前主模型生效配置里
 * 「支持图片输入」的标记（计划 §13）——届时只改这一处，supportsImageInput 的签名不变。
 */
let imageInputGate = (_config: ProjectConfig): boolean => true

export function supportsImageInput(config: ProjectConfig): boolean {
  return imageInputGate(config)
}

/**
 * 替换门控判定：多模型合并后的接线点；单测用它验证门控为否时的降级路径
 * （一张都不读、全部换成占位文字）。
 */
export function setImageInputGate(gate: (config: ProjectConfig) => boolean): void {
  imageInputGate = gate
}

// ---------- 文案 ----------

/** 只有附件、没有文字时发给模型的引导句（D8）；气泡里不显示这句话。 */
export const ATTACHMENT_ONLY_PROMPT = '请查看我上传的附件。'

/** 首轮只有附件、没有文字时的会话标题（D8）：没有用户原句可取。 */
export const ATTACHMENT_ONLY_TITLE = '附件消息'

/** 占位文字（D3）：没带上数据的图片在协议层统一换成这一行，适配器不需要知道原因。 */
export function imagePlaceholder(fileName: string): string {
  return `[图片：${fileName}（内容未随本次请求发送）]`
}

/** 大小的人话显示（参考文件清单与界面标签共用一份）：「12 KB」「1.5 MB」。 */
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

// ---------- 引用转换 ----------

function isImageRef(ref: AttachmentRef): ref is ImageAttachmentRef {
  return ref.type === 'image'
}

function isFileRef(ref: AttachmentRef): ref is FileAttachmentRef {
  return ref.type === 'file'
}

export function imageRefsOf(attachments: AttachmentRef[] | undefined): ImageAttachmentRef[] {
  return (attachments ?? []).filter(isImageRef)
}

export function fileRefsOf(attachments: AttachmentRef[] | undefined): FileAttachmentRef[] {
  return (attachments ?? []).filter(isFileRef)
}

/** 显示层的附件引用 → 模型视图的图片引用：去掉缩略图，只留路径、类型与文件名（不落盘数据）。 */
export function toAgentImages(attachments: AttachmentRef[] | undefined): AgentImageRef[] | undefined {
  const images = imageRefsOf(attachments).map(({ path, mediaType, fileName }) => ({ path, mediaType, fileName }))
  return images.length > 0 ? images : undefined
}

/**
 * 进模型视图的正文（D8）：用户只发了附件没写字时换成引导句——模型需要一句引导，
 * 而用户没写过的话不该出现在气泡里，所以替换只发生在进模型视图这一步，显示层仍存空串。
 */
export function textForModel(text: string, attachments: AttachmentRef[] | undefined): string {
  if (text.trim()) {
    return text
  }
  return attachments && attachments.length > 0 ? ATTACHMENT_ONLY_PROMPT : text
}

/**
 * 参考文件清单（D9）：附在这条消息正文之后，告诉模型有哪些文件、放在哪、用 ReadFile 看。
 * 文件本体不进消息（长文占上下文，项目里也留了底）。
 */
export function buildAttachedFilesList(files: FileAttachmentRef[]): string {
  if (files.length === 0) {
    return ''
  }
  return [
    '<attached-files>',
    '用户随这条消息上传了以下参考文件，已存入项目，需要时用 ReadFile 查看：',
    ...files.map((file) => `- ${file.path}（${formatByteSize(file.size)}）`),
    '</attached-files>',
  ].join('\n')
}

// ---------- 请求装配（大纲提醒 + 读图 + 预算 + 缓存） ----------

/**
 * 一轮里读过的图片（路径 → 数据链接，null = 读不到），缓存在这一轮的视图对象上：
 * 视图随每个 turn 重建，缓存天然只活一轮；同一轮里多个 step 重复请求，每张图只读一次磁盘。
 */
const imageCacheByView = new WeakMap<ModelView, Map<string, Promise<string | null>>>()

function readImageData(fs: Directory, path: string, mediaType: string, cache: Map<string, Promise<string | null>>) {
  const cached = cache.get(path)
  if (cached) {
    return cached
  }
  const pending = fs
    .readBytes(path)
    .then((bytes) => `data:${mediaType};base64,${bytesToBase64(bytes)}`)
    .catch(() => null)
  cache.set(path, pending)
  return pending
}

/** 浏览器与 Node 都有的 btoa：按 32KB 分片拼二进制串，避免一次展开几十万个参数。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

/**
 * 请求装配——查询循环里每个请求的唯一出口（§6.6）：视图原样拷贝 → 给装得进预算的图片
 * 临时带上数据链接 → 附上大纲提醒。视图与会话文件里从不出现 base64。
 *
 * 读图规则：
 * - 门控为否（模型不支持图片）→ 一张都不读，全部不带数据，交给协议层换占位；
 * - 否则从最新一条用户消息往前读：最新一条里的图始终发送（不受预算限制），
 *   更早的按从新到旧装进 20 MB 预算，装不下的不带数据；
 * - 文件读不到的不带数据。不带数据的图在协议层统一换成占位文字（D3）。
 */
export async function assembleRequestMessages(input: {
  view: ModelView
  fs: Directory
  config: ProjectConfig
  /** 大纲 reminder 文本（session 层已过滤注入条件）；非空时附到最新 user 消息尾部，不落视图 */
  outlineReminder?: string
  /** 图片预算覆盖：缺省取限额常量（D7 的 20 MB）；显式传参仅测试用。 */
  imageBudgetBytes?: number
}): Promise<AgentMessage[]> {
  const { view, fs, config, outlineReminder } = input
  const budgetBytes = input.imageBudgetBytes ?? ATTACHMENT_LIMITS.requestImageBudgetBytes
  const messages = view.messages
  // 带图的用户消息下标（升序）；下面从新到旧倒着处理
  const imageMessageIndices: number[] = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message.role === 'user' && message.images && message.images.length > 0) {
      imageMessageIndices.push(index)
    }
  }

  let requestMessages: AgentMessage[] = [...messages]

  if (imageMessageIndices.length > 0 && supportsImageInput(config)) {
    let cache = imageCacheByView.get(view)
    if (!cache) {
      cache = new Map()
      imageCacheByView.set(view, cache)
    }

    // 从新到旧：最新一条用户消息里的图受保护（不计预算），其余按从新到旧装进预算
    const dataIndex = imageMessageIndices.length - 1
    const dataByUrl = new Map<AgentImageRef, string>()
    const indicesWithData = new Set<number>()
    let usedBytes = 0
    let budgetExhausted = false
    for (let i = dataIndex; i >= 0; i -= 1) {
      const index = imageMessageIndices[i]!
      const isLatest = i === dataIndex
      for (const ref of (messages[index] as AgentUserMessage).images!) {
        // 预算已满（或已判过装不下）：更早的图一张都装不进，连读都不读
        if (!isLatest && (budgetExhausted || usedBytes >= budgetBytes)) {
          budgetExhausted = true
          break
        }
        const dataUrl = await readImageData(fs, ref.path, ref.mediaType, cache)
        if (dataUrl === null) {
          continue
        }
        if (!isLatest && usedBytes + dataUrl.length > budgetBytes) {
          budgetExhausted = true
          break
        }
        usedBytes += dataUrl.length
        dataByUrl.set(ref, dataUrl)
        indicesWithData.add(index)
      }
    }

    if (indicesWithData.size > 0) {
      requestMessages = messages.map((message, index) => {
        if (!indicesWithData.has(index) || message.role !== 'user' || !message.images) {
          return message
        }
        return {
          ...message,
          images: message.images.map((ref) => {
            const dataUrl = dataByUrl.get(ref)
            return dataUrl ? { ...ref, dataUrl } : ref
          }),
        }
      })
    }
  }

  return attachOutlineReminder(requestMessages, outlineReminder)
}
