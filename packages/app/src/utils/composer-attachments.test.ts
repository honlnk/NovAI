import { describe, expect, it } from 'vitest'

import {
  ATTACHMENT_ACCEPT,
  classifyFiles,
  fileExtension,
  formatByteSize,
  imageTooLargeReason,
  isImageFile,
  readTextAttachment,
  rejectionSummary,
  tooLargeFileReason,
  tooManyReason,
  unsupportedFileReason,
  type AttachmentLimits,
} from './composer-attachments'

/**
 * 输入框附件的校验与文案（《图片与文件上传施工计划》§6.2、§6.4）。
 * 限额夹具照引擎的限额常量抄一份：界面这边只消费策略里的数值，不另写规则。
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

const SUPPORTS = { supportsImages: true }
const NONE = { images: 0, texts: 0 }

function png(name = 'a.png'): File {
  return new File(['png'], name, { type: 'image/png' })
}

describe('fileExtension / isImageFile', () => {
  it('扩展名小写带点；没有扩展名返回空串', () => {
    expect(fileExtension('设定集.MD')).toBe('.md')
    expect(fileExtension('README')).toBe('')
    expect(fileExtension('.gitignore')).toBe('.gitignore')
  })

  it('图片：按 MIME 前缀认；没有 MIME 时按扩展名认（含解码会失败的 HEIC）', () => {
    expect(isImageFile(png())).toBe(true)
    expect(isImageFile(new File(['x'], 'photo.jpg', { type: 'image/jpeg' }))).toBe(true)
    expect(isImageFile(new File(['x'], 'drag.png', { type: '' }))).toBe(true)
    expect(isImageFile(new File(['x'], 'IMG_0001.HEIC', { type: '' }))).toBe(true)
    expect(isImageFile(new File(['x'], 'notes.md', { type: 'text/markdown' }))).toBe(false)
    expect(isImageFile(new File(['x'], 'no-type', { type: '' }))).toBe(false)
  })

  it('文件选择框放行图片与参考文件白名单', () => {
    expect(ATTACHMENT_ACCEPT).toBe('image/*,.md,.txt,.json,.csv,.log,.xml,.yaml,.yml')
  })
})

describe('classifyFiles：分拣与同步校验', () => {
  it('图片与文本文件各归各位，其余按原因拒绝', () => {
    const result = classifyFiles(
      [png(), new File(['# 设定'], '设定集.md', { type: 'text/markdown' }), new File(['x'], '图.pdf', { type: 'application/pdf' })],
      NONE,
      LIMITS,
      SUPPORTS,
    )
    expect(result.accepted).toEqual([
      { kind: 'image', file: expect.any(File) },
      { kind: 'text', file: expect.any(File) },
    ])
    expect(result.accepted.map((entry) => entry.file.name)).toEqual(['a.png', '设定集.md'])
    expect(result.rejections).toEqual([
      { fileName: '图.pdf', reason: '暂不支持，支持 md、txt、json、csv、log、xml、yaml' },
    ])
  })

  it('扩展名不分大小写；没有扩展名拒收', () => {
    const result = classifyFiles(
      [new File(['x'], '设定集.MD'), new File(['x'], 'README')],
      NONE,
      LIMITS,
      SUPPORTS,
    )
    expect(result.accepted.map((entry) => entry.file.name)).toEqual(['设定集.MD'])
    expect(result.rejections).toEqual([{ fileName: 'README', reason: '暂不支持，支持 md、txt、json、csv、log、xml、yaml' }])
  })

  it('数量上限按预览条已有数量合计：图片与文件分开数，超出的逐个拒绝', () => {
    const result = classifyFiles(
      [...Array.from({ length: 4 }, (_, i) => png(`${i}.png`)), ...Array.from({ length: 3 }, (_, i) => new File(['x'], `${i}.md`))],
      { images: 2, texts: 3 },
      LIMITS,
      SUPPORTS,
    )
    expect(result.accepted.map((entry) => entry.kind)).toEqual(['image', 'image', 'image', 'text', 'text'])
    // 收下的保持用户给的顺序
    expect(result.accepted.map((entry) => entry.file.name)).toEqual(['0.png', '1.png', '2.png', '0.md', '1.md'])
    expect(result.rejections).toEqual([
      { fileName: '3.png', reason: '每条消息最多 5 张图片、5 个文件' },
      { fileName: '2.md', reason: '每条消息最多 5 张图片、5 个文件' },
    ])
  })

  it('当前模型不支持图片输入：图片一律拒绝，同批的文本文件照常收', () => {
    const result = classifyFiles([png(), new File(['x'], '设定集.md')], NONE, LIMITS, { supportsImages: false })
    expect(result.accepted.map((entry) => entry.file.name)).toEqual(['设定集.md'])
    expect(result.rejections).toEqual([{ fileName: 'a.png', reason: '当前模型不支持图片输入，未添加图片' }])
  })
})

describe('readTextAttachment：大小与编码', () => {
  it('合格文件返回原始字节', async () => {
    const file = new File(['# 设定\n'], '设定集.md', { type: 'text/markdown' })
    expect(new TextDecoder().decode(await readTextAttachment(file, LIMITS))).toBe('# 设定\n')
  })

  it('超过 1 MB 拒收', async () => {
    const big = new File([new Uint8Array(1024 * 1024 + 1)], 'big.log')
    await expect(readTextAttachment(big, LIMITS)).rejects.toThrow('超过 1 MB')
  })

  it('不是 UTF-8（解码失败或含二进制零字节）拒收', async () => {
    await expect(readTextAttachment(new File([new Uint8Array([0xff, 0xfe, 0x61])], 'a.txt'), LIMITS))
      .rejects.toThrow('不是 UTF-8 编码的文本文件')
    await expect(readTextAttachment(new File(['a\0b'], 'b.txt'), LIMITS))
      .rejects.toThrow('不是 UTF-8 编码的文本文件')
  })
})

describe('文案', () => {
  it('大小显示与引擎清单的写法一致', () => {
    expect(formatByteSize(7)).toBe('7 B')
    expect(formatByteSize(12 * 1024)).toBe('12 KB')
    expect(formatByteSize(1.5 * 1024 * 1024)).toBe('1.5 MB')
  })

  it('带数字的原因按限额数值生成', () => {
    expect(unsupportedFileReason(LIMITS)).toBe('暂不支持，支持 md、txt、json、csv、log、xml、yaml')
    expect(tooLargeFileReason(LIMITS)).toBe('超过 1 MB')
    expect(tooManyReason(LIMITS)).toBe('每条消息最多 5 张图片、5 个文件')
    expect(imageTooLargeReason(LIMITS)).toBe('压缩后仍超过 5 MB')
  })

  it('汇总提示：有 {n} 个文件未添加：{各文件的原因，分号分隔}', () => {
    expect(rejectionSummary([
      { fileName: '图.pdf', reason: '暂不支持，支持 md、txt、json、csv、log、xml、yaml' },
      { fileName: 'b.png', reason: '每条消息最多 5 张图片、5 个文件' },
    ])).toBe('有 2 个文件未添加：图.pdf：暂不支持，支持 md、txt、json、csv、log、xml、yaml；b.png：每条消息最多 5 张图片、5 个文件')
    expect(rejectionSummary([])).toBe('')
  })
})
