import { ATTACHMENT_LIMITS, bytesToBase64, supportsImageInput } from '../core/agent/attachments'
import { buildSessionAttachmentsDir } from '../core/chat/attachments-store'
import { isNotFoundError } from '../core/fs/storage'
import { requireRuntimeProject } from './project-runtime'
import type { AttachmentPolicyView } from './types'
import type { ImageAttachmentInput } from '../types/chat'

/**
 * 附件服务（《图片与文件上传施工计划》§6.5）：界面经这里拿到附件策略（门控的界面出口 +
 * 各限额数值）、读取原图、把预览条里的图片转成能直接显示的数据链接。
 * 附件的落盘与入队走 agentService.enqueueMessage 的 attachments 参数。
 */

/** 附件策略：当前模型是否支持图片输入（U1），以及各限额数值（D6/D7/D9）。 */
export function getAttachmentPolicy(projectId: string): AttachmentPolicyView {
  const project = requireRuntimeProject(projectId)
  return {
    supportsImageInput: supportsImageInput(project.config),
    limits: ATTACHMENT_LIMITS,
  }
}

/**
 * 读取原图（点缩略图看大图，D13）：返回数据链接。
 * 路径必须落在本会话的图片目录内，否则报错——引用来自落盘的会话文件，不能让它把
 * 项目里别的文件当图片读出来。
 */
export async function readAttachmentImage(
  projectId: string,
  sessionId: string,
  image: { path: string; mediaType: string },
): Promise<string> {
  const project = requireRuntimeProject(projectId)
  if (!isInsideSessionAttachmentsDir(sessionId, image.path)) {
    throw new Error('图片路径不在本会话的图片目录内')
  }

  let bytes: Uint8Array
  try {
    bytes = await project.fs.readBytes(image.path)
  } catch (error) {
    if (isNotFoundError(error)) {
      throw new Error('图片文件不存在或已被删除')
    }
    throw error
  }
  return imageDataUrl(image.mediaType, bytes)
}

/**
 * 预览条里的图片还没落盘（D12），点缩略图看大图时不用读盘：
 * 把发送入口里的字节直接转成数据链接，形式与 readAttachmentImage 的返回一致。
 */
export function imageInputToDataUrl(input: ImageAttachmentInput): string {
  return imageDataUrl(input.mediaType, input.data)
}

function imageDataUrl(mediaType: string, bytes: Uint8Array): string {
  return `data:${mediaType};base64,${bytesToBase64(bytes)}`
}

/** 路径落在 `.novel/attachments/<sessionId>/` 之内：目录下直接放着图片文件（不再分子目录），且没有空段、`.`、`..`。 */
function isInsideSessionAttachmentsDir(sessionId: string, path: string): boolean {
  const segments = path.replace(/\\/g, '/').split('/')
  const dirSegments = buildSessionAttachmentsDir(sessionId).split('/')
  return segments.length === dirSegments.length + 1
    && segments.slice(0, -1).join('/') === dirSegments.join('/')
    && segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}
