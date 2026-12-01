import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import {
  attachmentInputs,
  useComposerAttachments,
  type ComposerAttachment,
} from './useComposerAttachments'
import { ImageProcessingError, type ImageProcessor, type ProcessedImage } from '../utils/composer-image'
import type { AttachmentLimits } from '../utils/composer-attachments'

/**
 * 预览条的状态与操作（《图片与文件上传施工计划》§6.2）：增删清空回填、数量上限、类型拒绝、
 * 处理中禁发。图片处理函数传假的（真实现依赖浏览器的画布，单测里跑不了）。
 */

const LIMITS: AttachmentLimits = {
  maxImagesPerMessage: 5,
  maxFilesPerMessage: 5,
  requestImageBudgetBytes: 20 * 1024 * 1024,
  imageMaxEdge: 2000,
  imagePrimaryQuality: 0.9,
  imageMaxBase64Bytes: 5 * 1024 * 1024,
  imageFallbackEdge: 1600,
  imageFallbackQuality: 0.75,
  referenceFileMaxBytes: 1024 * 1024,
  referenceFileExtensions: ['.md', '.txt', '.json', '.csv', '.log', '.xml', '.yaml', '.yml'],
}

function png(name = 'a.png'): File {
  return new File(['png'], name, { type: 'image/png' })
}

function text(name: string, content = '内容'): File {
  return new File([content], name, { type: 'text/plain' })
}

function processed(fileName: string): ProcessedImage {
  return {
    fileName,
    mediaType: 'image/webp',
    data: new Uint8Array([1, 2, 3]),
    width: 2000,
    height: 1500,
    thumbnail: 'data:image/png;base64,dGh1bWJuYWls',
  }
}

/** 可控的假处理器：测试决定每张图何时完成、结果是什么 */
function controlledProcessor() {
  const pending: Array<{ file: File; resolve: (image: ProcessedImage) => void; reject: (error: Error) => void }> = []
  const processImage: ImageProcessor = (file) =>
    new Promise<ProcessedImage>((resolve, reject) => {
      pending.push({ file, resolve, reject })
    })
  return { processImage, pending }
}

function setup(processImage: ImageProcessor, supportsImages = () => true) {
  const attachments = useComposerAttachments({ limits: () => LIMITS, supportsImages, processImage })
  return attachments
}

describe('useComposerAttachments 添加与删除', () => {
  it('添加图片：先占位显示处理中，处理完带上缩略图与内容', async () => {
    const { processImage, pending } = controlledProcessor()
    const attachments = setup(processImage)

    const adding = attachments.addFiles([png('截图.png')])
    expect(attachments.items.value).toHaveLength(1)
    expect(attachments.items.value[0]).toMatchObject({ type: 'image', fileName: '截图.png', processing: true, input: null })
    expect(attachments.isProcessing.value).toBe(true)

    pending[0]!.resolve(processed('截图.webp'))
    expect(await adding).toEqual([])
    expect(attachments.isProcessing.value).toBe(false)
    expect(attachments.items.value[0]).toMatchObject({
      type: 'image',
      fileName: '截图.webp',
      processing: false,
      thumbnail: 'data:image/png;base64,dGh1bWJuYWls',
      width: 2000,
      height: 1500,
      input: { type: 'image', fileName: '截图.webp', mediaType: 'image/webp', width: 2000, height: 1500 },
    })
  })

  it('添加文本文件：读成字节，记下大小', async () => {
    const attachments = setup(async () => processed('x.webp'))
    expect(await attachments.addFiles([text('设定集.md', '# 设定')])).toEqual([])
    const item = attachments.items.value[0]!
    expect(item).toMatchObject({ type: 'file', fileName: '设定集.md', processing: false, size: new TextEncoder().encode('# 设定').byteLength })
    expect(item.input).toEqual({ type: 'file', fileName: '设定集.md', data: new TextEncoder().encode('# 设定') })
    expect(attachments.isProcessing.value).toBe(false)
  })

  it('remove / clear；toInputs 按预览条顺序给出发送入口要的内容', async () => {
    const attachments = setup(async () => processed('x.webp'))
    await attachments.addFiles([png('a.png'), text('b.md'), png('c.png')])
    expect(attachmentInputs(attachments.items.value).map((input) => input.fileName)).toEqual(['x.webp', 'b.md', 'x.webp'])

    attachments.remove(attachments.items.value[1]!.id)
    expect(attachments.items.value.map((item) => item.fileName)).toEqual(['x.webp', 'x.webp'])

    attachments.clear()
    expect(attachments.isEmpty.value).toBe(true)
    expect(attachments.toInputs()).toEqual([])
  })

  it('限额取不到时一个都不收', async () => {
    const attachments = useComposerAttachments({ limits: () => undefined, supportsImages: () => true, processImage: async () => processed('x.webp') })
    expect(await attachments.addFiles([png(), text('a.md')])).toEqual([])
    expect(attachments.items.value).toEqual([])
  })
})

describe('useComposerAttachments 拒绝路径', () => {
  it('类型不支持与数量超限：合格的照常添加，没添加的返回原因', async () => {
    const attachments = setup(async () => processed('x.webp'))
    const rejected = await attachments.addFiles([
      ...Array.from({ length: 6 }, (_, i) => png(`${i}.png`)),
      text('坏的.pdf'),
      text('好的.md'),
    ])
    // 按文件顺序给出
    expect(rejected).toEqual([
      { fileName: '5.png', reason: '每条消息最多 5 张图片、5 个文件' },
      { fileName: '坏的.pdf', reason: '暂不支持，支持 md、txt、json、csv、log、xml、yaml' },
    ])
    expect(attachments.items.value.filter((item) => item.type === 'image')).toHaveLength(5)
    expect(attachments.items.value.filter((item) => item.type === 'file')).toHaveLength(1)
  })

  it('图片处理失败（解码不了）：占位撤掉，原因返回给调用方', async () => {
    const { processImage, pending } = controlledProcessor()
    const attachments = setup(processImage)

    const adding = attachments.addFiles([png('照片.heic')])
    pending[0]!.reject(new ImageProcessingError('无法读取这张图片，请先转成 JPG 或 PNG'))
    expect(await adding).toEqual([{ fileName: '照片.heic', reason: '无法读取这张图片，请先转成 JPG 或 PNG' }])
    expect(attachments.items.value).toEqual([])
    expect(attachments.isProcessing.value).toBe(false)
  })

  it('文本文件读不了（不是 UTF-8）：占位撤掉，原因返回', async () => {
    const attachments = setup(async () => processed('x.webp'))
    const rejected = await attachments.addFiles([new File([new Uint8Array([0xff, 0xfe])], 'a.txt')])
    expect(rejected).toEqual([{ fileName: 'a.txt', reason: '不是 UTF-8 编码的文本文件' }])
    expect(attachments.items.value).toEqual([])
  })

  it('处理期间用户删掉了这一项：处理结果丢弃，不复活', async () => {
    const { processImage, pending } = controlledProcessor()
    const attachments = setup(processImage)

    const adding = attachments.addFiles([png('a.png')])
    attachments.remove(attachments.items.value[0]!.id)
    pending[0]!.resolve(processed('a.webp'))
    expect(await adding).toEqual([])
    expect(attachments.items.value).toEqual([])
  })

  it('当前模型不支持图片：图片拒绝、文本文件照收；预览条里留着图片时 imageUnsupported 为真', async () => {
    const supports = ref(true)
    const attachments = setup(async () => processed('x.webp'), () => supports.value)
    await attachments.addFiles([png('a.png'), text('b.md')])
    expect(attachments.imageUnsupported.value).toBe(false)

    supports.value = false
    expect(attachments.imageUnsupported.value).toBe(true)
    expect(await attachments.addFiles([png('c.png'), text('d.md')])).toEqual([
      { fileName: 'c.png', reason: '当前模型不支持图片输入，未添加图片' },
    ])
    expect(attachments.items.value.map((item) => item.fileName)).toEqual(['x.webp', 'b.md', 'd.md'])

    attachments.remove(attachments.items.value[0]!.id)
    expect(attachments.imageUnsupported.value).toBe(false)
  })
})

describe('useComposerAttachments 发送与回填', () => {
  it('takeAll 清空预览条并返回快照；restore 原样放回', async () => {
    const attachments = setup(async () => processed('x.webp'))
    await attachments.addFiles([png('a.png'), text('b.md')])
    const before: ComposerAttachment[] = [...attachments.items.value]

    const snapshot = attachments.takeAll()
    expect(attachments.items.value).toEqual([])
    expect(snapshot.map((item) => item.id)).toEqual(before.map((item) => item.id))

    attachments.restore(snapshot)
    expect(attachments.items.value.map((item) => item.id)).toEqual(before.map((item) => item.id))
    expect(attachments.items.value[0]).toBe(before[0])
  })

  it('restore 不重复放回已经在预览条里的项，也不顶掉发送期间新加的', async () => {
    const attachments = setup(async () => processed('x.webp'))
    await attachments.addFiles([text('a.md')])
    const snapshot = attachments.takeAll()
    await attachments.addFiles([text('new.md')])

    attachments.restore(snapshot)
    attachments.restore(snapshot)
    expect(attachments.items.value.map((item) => item.fileName)).toEqual(['a.md', 'new.md'])
  })
})

describe('attachmentInputs', () => {
  it('只取处理完的内容，处理中的跳过', () => {
    const ready: ComposerAttachment = {
      id: '1', type: 'file', fileName: 'a.md', processing: false, input: { type: 'file', fileName: 'a.md', data: new Uint8Array() },
    }
    const processing: ComposerAttachment = { id: '2', type: 'image', fileName: 'b.png', processing: true, input: null }
    expect(attachmentInputs([ready, processing])).toEqual([ready.input])
    expect(attachmentInputs([])).toEqual([])
  })
})

describe('useComposerAttachments 的缺省处理器是浏览器的实现', () => {
  it('不传 processImage 时走 processImageBrowser（单测里只验证接到了它：没有画布会按解码失败报）', async () => {
    vi.stubGlobal('Image', class {
      decoding = ''
      src = ''
      naturalWidth = 0
      naturalHeight = 0
      decode() {
        return Promise.reject(new Error('no image support'))
      }
    })
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:fake', revokeObjectURL: () => {} })
    try {
      const attachments = useComposerAttachments({ limits: () => LIMITS, supportsImages: () => true })
      expect(await attachments.addFiles([png('a.png')])).toEqual([
        { fileName: 'a.png', reason: '无法读取这张图片，请先转成 JPG 或 PNG' },
      ])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
