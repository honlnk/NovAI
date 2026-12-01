import type { ImageAttachmentRef } from '@novai/core/types/chat'

/**
 * 原图浮层要看的图。已发送的只落盘了路径引用，原图从本会话的图片目录读；
 * 预览条里的还没发送、不在盘上（D12），内容在内存里，直接给数据链接。
 */
export type LightboxImage =
  | { kind: 'sent'; image: ImageAttachmentRef }
  | { kind: 'composer'; fileName: string; dataUrl: string }
