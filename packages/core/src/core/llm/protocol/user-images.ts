import { imagePlaceholder } from '../../agent/attachments'
import type { AgentImageRef, AgentUserMessage } from '../../agent/messages'

/**
 * 拆分用户消息里的图片（《图片与文件上传施工计划》§6.7）：四个协议适配器共用，
 * 不各写一遍。带数据的图片进 inline（按各家线格式输出图片部分）；没带上数据的
 * （压缩请求、文件读不到、模型不支持、超出预算）换成一行占位文字，作为文字接在正文
 * 后面——一个出口管住所有降级场景，适配器不需要知道原因（D3）。
 */

export type InlineUserImage = {
  ref: AgentImageRef
  /** base64 数据链接原样（`data:image/webp;base64,…`）：OpenAI 两种接口直接用它 */
  dataUrl: string
  /** 去掉前缀的纯 base64：Anthropic / Gemini 要分开给媒体类型与数据 */
  base64: string
  mediaType: string
}

export type SplitUserImages = {
  inline: InlineUserImage[]
  /** 占位文字，顺序与引用顺序一致 */
  placeholders: string[]
}

export function splitUserImages(message: AgentUserMessage): SplitUserImages {
  const inline: InlineUserImage[] = []
  const placeholders: string[] = []

  for (const ref of message.images ?? []) {
    if (ref.dataUrl) {
      inline.push({
        ref,
        dataUrl: ref.dataUrl,
        base64: ref.dataUrl.slice(ref.dataUrl.indexOf(',') + 1),
        mediaType: ref.mediaType,
      })
    } else {
      placeholders.push(imagePlaceholder(ref.fileName))
    }
  }

  return { inline, placeholders }
}

/** 正文 + 占位文字：每张没带上的图一行，接在正文之后；没有占位时原样返回正文。 */
export function userTextWithPlaceholders(content: string, placeholders: string[]): string {
  if (placeholders.length === 0) {
    return content
  }
  return `${content}\n\n${placeholders.join('\n')}`
}
