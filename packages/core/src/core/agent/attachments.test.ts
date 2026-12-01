import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryDirectory } from '@novai/storage'

import {
  ATTACHMENT_LIMITS,
  ATTACHMENT_ONLY_PROMPT,
  assembleRequestMessages,
  buildAttachedFilesList,
  fileRefsOf,
  formatByteSize,
  imagePlaceholder,
  imageRefsOf,
  supportsImageInput,
  textForModel,
  toAgentImages,
} from './attachments'
import { appendUserMessage, createModelView, estimateMessagesTokens, IMAGE_TOKENS } from './model-view'
import { resolveProviderModelEntryView } from '../../services/mappers'
import { readFileTool } from '../tools/file-tools/read-file'
import { createFileTool } from '../tools/file-tools/create-file'
import type { AgentImageRef, AgentUserMessage } from './messages'
import type { AttachmentRef, FileAttachmentRef, ImageAttachmentRef } from '../../types/chat'
import type { ProjectConfig, ProviderConfig } from '../../types/project'

/**
 * 附件引擎出口（图片与文件上传施工计划 W1）：模型视图带图追加与估算（D11）、请求装配
 * （预算顺序、最新消息受保护、读失败、门控为否、同轮只读一次，D3/D7）、文案与引用转换、
 * 以及参考文件读得回来（D9：ReadFile 可读集合含参考文件类型，写集合不变）。
 * 门控读主模型生效配置（计划 §13）：用例用「支持图片」「不支持」「没选模型」三种配置驱动。
 */

/** 一个供应商、一个模型的配置；inputFormat 是模型手动配置里「输入类型」的稀疏覆盖。 */
function configWithModel(inputFormat?: { supportsImage?: boolean }): ProjectConfig {
  return {
    models: {
      providers: [{
        providerId: 'provider-1',
        name: '测试供应商',
        enabled: true,
        api: { type: 'openai', baseUrl: 'https://example.com' },
        apiKey: 'key',
        models: [{ modelId: 'model', enabled: true, useRecommendedConfig: true, config: inputFormat ? { inputFormat } : {} }],
      }],
      selection: { providerId: 'provider-1', modelId: 'model' },
    },
  } as unknown as ProjectConfig
}

/** 主模型声明「支持图片输入」 */
const config = configWithModel({ supportsImage: true })
/** 主模型没声明（目录推荐兜底为不支持）：门控为否 */
const textOnlyConfig = configWithModel()

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function dataUrlOf(text: string, mediaType = 'image/webp'): string {
  return `data:${mediaType};base64,${btoa(text)}`
}

function imageRef(name: string, mediaType = 'image/webp'): AgentImageRef {
  return { path: `.novel/attachments/s1/${name}`, mediaType, fileName: name }
}

const fileRef: FileAttachmentRef = { type: 'file', path: 'references/设定集.md', fileName: '设定集.md', size: 12 * 1024 }
const displayImageRef: ImageAttachmentRef = {
  type: 'image',
  path: '.novel/attachments/s1/a.webp',
  mediaType: 'image/webp',
  fileName: 'a.webp',
  width: 1200,
  height: 800,
  thumbnail: 'data:image/webp;base64,dGh1bWJuYWls',
}

/** 假项目目录：四张图落在会话图片目录里（a/b/d 各 8 字节、c 20 字节），missing 不存在。 */
function createFs() {
  return createMemoryDirectory({
    files: {
      '.novel/attachments/s1/a.webp': encode('image-a'),
      '.novel/attachments/s1/b.png': encode('image-b'),
      '.novel/attachments/s1/c.png': encode('x'.repeat(20)),
      '.novel/attachments/s1/d.webp': encode('image-d'),
    },
  })
}

function userMessages(messages: Array<{ role: string }>): AgentUserMessage[] {
  return messages.filter((message): message is AgentUserMessage => message.role === 'user')
}

function dataUrlsOf(message: AgentUserMessage): Array<string | undefined> {
  return (message.images ?? []).map((ref) => ref.dataUrl)
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('模型视图：带图追加与估算', () => {
  it('appendUserMessage 带图时 images 落在消息上；无图（含空数组）不落 images 字段，对象形状与此前相同', () => {
    const view = createModelView()
    appendUserMessage(view, '有图', [imageRef('a.webp')])
    appendUserMessage(view, '无图')
    appendUserMessage(view, '空数组', [])

    expect(view.messages).toEqual([
      { role: 'user', content: '有图', images: [imageRef('a.webp')] },
      { role: 'user', content: '无图' },
      { role: 'user', content: '空数组' },
    ])
  })

  it('用量估算：每张图固定计 1200 token（D11），无图消息不受影响', () => {
    const plain = createModelView()
    appendUserMessage(plain, '看看这张图')

    const withImages = createModelView()
    appendUserMessage(withImages, '看看这张图', [imageRef('a.webp'), imageRef('b.png', 'image/png')])

    expect(IMAGE_TOKENS).toBe(1200)
    expect(estimateMessagesTokens(withImages.messages) - estimateMessagesTokens(plain.messages)).toBe(2400)
  })
})

describe('请求装配：读图 + 预算 + 缓存（D7）', () => {
  it('带数据的图临时附上数据链接，视图本身不被污染', async () => {
    const view = createModelView()
    appendUserMessage(view, '看看', [imageRef('a.webp')])

    const request = await assembleRequestMessages({ view, fs: createFs(), config })

    expect(dataUrlsOf(userMessages(request)[0]!)).toEqual([dataUrlOf('image-a')])
    expect(dataUrlsOf(userMessages(view.messages)[0]!)).toEqual([undefined])
  })

  it('预算顺序：最新一条之后，更早的按从新到旧装预算；装不下的不带数据，再往前的连读都不读', async () => {
    const view = createModelView()
    appendUserMessage(view, '最旧', [imageRef('a.webp')])
    appendUserMessage(view, '中间', [imageRef('b.png', 'image/png'), imageRef('c.png', 'image/png')])
    appendUserMessage(view, '最新', [imageRef('d.webp')])
    const fs = createFs()
    const readSpy = vi.spyOn(fs, 'readBytes')

    // 预算 100：最新一条（d，35 字符）受保护；中间条 b（35）装得进（70），c（51）装不下；最旧条不再读
    const request = await assembleRequestMessages({ view, fs, config, imageBudgetBytes: 100 })

    const [oldest, middle, latest] = userMessages(request)
    expect(dataUrlsOf(latest!)).toEqual([dataUrlOf('image-d')])
    expect(dataUrlsOf(middle!)).toEqual([dataUrlOf('image-b', 'image/png'), undefined])
    expect(dataUrlsOf(oldest!)).toEqual([undefined])
    expect(readSpy.mock.calls.map((call) => call[0])).toEqual([
      '.novel/attachments/s1/d.webp',
      '.novel/attachments/s1/b.png',
      '.novel/attachments/s1/c.png',
    ])
  })

  it('最新一条消息里的图不受预算限制：自己就超预算也全部发送', async () => {
    const view = createModelView()
    appendUserMessage(view, '更早', [imageRef('a.webp')])
    appendUserMessage(view, '最新', [imageRef('c.png', 'image/png'), imageRef('d.webp')])
    const fs = createFs()
    const readSpy = vi.spyOn(fs, 'readBytes')

    const request = await assembleRequestMessages({ view, fs, config, imageBudgetBytes: 10 })

    const [older, latest] = userMessages(request)
    expect(dataUrlsOf(latest!)).toEqual([dataUrlOf('x'.repeat(20), 'image/png'), dataUrlOf('image-d')])
    expect(dataUrlsOf(older!)).toEqual([undefined])
    expect(readSpy).toHaveBeenCalledTimes(2)
  })

  it('文件读不到的图不带数据（协议层换占位），其余照常', async () => {
    const view = createModelView()
    appendUserMessage(view, '看看', [imageRef('missing.webp'), imageRef('a.webp')])

    const request = await assembleRequestMessages({ view, fs: createFs(), config })

    expect(dataUrlsOf(userMessages(request)[0]!)).toEqual([undefined, dataUrlOf('image-a')])
  })

  it('门控为否（模型不支持图片）：一张都不读，全部不带数据', async () => {
    expect(supportsImageInput(textOnlyConfig)).toBe(false)

    const view = createModelView()
    appendUserMessage(view, '看看', [imageRef('a.webp'), imageRef('d.webp')])
    const fs = createFs()
    const readSpy = vi.spyOn(fs, 'readBytes')

    const request = await assembleRequestMessages({ view, fs, config: textOnlyConfig })

    expect(readSpy).not.toHaveBeenCalled()
    expect(dataUrlsOf(userMessages(request)[0]!)).toEqual([undefined, undefined])
  })

  it('门控读主模型的生效配置（§13 第 1 条），与「视觉」徽标同一来源（§13 第 4 条）', () => {
    for (const configUnderTest of [config, textOnlyConfig]) {
      const provider = (configUnderTest.models.providers[0] as ProviderConfig)
      const entry = provider.models[0]!
      // 「视觉」徽标在模型菜单里的读法：设置视图的 effectiveConfig.properties.inputFormat.supportsImage
      const badge = resolveProviderModelEntryView(provider, entry).effectiveConfig.properties?.inputFormat?.supportsImage === true
      expect(supportsImageInput(configUnderTest)).toBe(badge)
    }
    expect(supportsImageInput(config)).toBe(true)
    expect(supportsImageInput(textOnlyConfig)).toBe(false)

    // 没选模型、选到已停用的模型：没有可用的主模型，视为不支持
    const noSelection = { models: { ...textOnlyConfig.models, selection: null } } as unknown as ProjectConfig
    expect(supportsImageInput(noSelection)).toBe(false)
    const provider = textOnlyConfig.models.providers[0] as ProviderConfig
    const disabledModel = {
      models: {
        providers: [{ ...provider, models: [{ ...provider.models[0]!, enabled: false }] }],
        selection: textOnlyConfig.models.selection,
      },
    } as unknown as ProjectConfig
    expect(supportsImageInput(disabledModel)).toBe(false)
  })

  it('同一轮里每张图只读一次磁盘：同一视图多次装配共用缓存', async () => {
    const view = createModelView()
    appendUserMessage(view, '看看', [imageRef('a.webp')])
    const fs = createFs()
    const readSpy = vi.spyOn(fs, 'readBytes')

    const first = await assembleRequestMessages({ view, fs, config })
    const second = await assembleRequestMessages({ view, fs, config })

    expect(readSpy).toHaveBeenCalledTimes(1)
    expect(dataUrlsOf(userMessages(first)[0]!)).toEqual([dataUrlOf('image-a')])
    expect(dataUrlsOf(userMessages(second)[0]!)).toEqual([dataUrlOf('image-a')])
  })

  it('大纲提醒仍然附在最新 user 消息尾部（两个职责合在同一个出口）', async () => {
    const view = createModelView()
    appendUserMessage(view, '看看', [imageRef('a.webp')])

    const request = await assembleRequestMessages({
      view,
      fs: createFs(),
      config,
      outlineReminder: '<outline-reminder>主线大纲</outline-reminder>',
    })

    const latest = userMessages(request)[0]!
    expect(latest.content).toContain('看看')
    expect(latest.content).toContain('<outline-reminder>主线大纲</outline-reminder>')
    expect(userMessages(view.messages)[0]!.content).toBe('看看')
  })

  it('限额常量：每条消息 5 张图、5 个文件；单次请求图片预算 20 MB；参考文件白名单与 D9 一致', () => {
    expect(ATTACHMENT_LIMITS.maxImagesPerMessage).toBe(5)
    expect(ATTACHMENT_LIMITS.maxFilesPerMessage).toBe(5)
    expect(ATTACHMENT_LIMITS.requestImageBudgetBytes).toBe(20 * 1024 * 1024)
    expect(ATTACHMENT_LIMITS.referenceFileMaxBytes).toBe(1024 * 1024)
    expect([...ATTACHMENT_LIMITS.referenceFileExtensions]).toEqual(['.md', '.txt', '.json', '.csv', '.log', '.xml', '.yaml', '.yml'])
  })
})

describe('文案与引用转换', () => {
  it('占位文字（D3）', () => {
    expect(imagePlaceholder('草图.webp')).toBe('[图片：草图.webp（内容未随本次请求发送）]')
  })

  it('textForModel：只有附件没写字时换成引导句（D8）；有字或没附件时原样返回', () => {
    expect(textForModel('   ', [fileRef])).toBe(ATTACHMENT_ONLY_PROMPT)
    expect(textForModel('', [displayImageRef])).toBe(ATTACHMENT_ONLY_PROMPT)
    expect(textForModel('   ', undefined)).toBe('   ')
    expect(textForModel('   ', [])).toBe('   ')
    expect(textForModel('帮我看看', [fileRef])).toBe('帮我看看')
  })

  it('参考文件清单（D9）：路径与大小，空清单返回空串', () => {
    expect(buildAttachedFilesList([
      fileRef,
      { type: 'file', path: 'references/大纲-2.md', fileName: '大纲.md', size: 1536 * 1024 },
    ])).toBe([
      '<attached-files>',
      '用户随这条消息上传了以下参考文件，已存入项目，需要时用 ReadFile 查看：',
      '- references/设定集.md（12 KB）',
      '- references/大纲-2.md（1.5 MB）',
      '</attached-files>',
    ].join('\n'))
    expect(buildAttachedFilesList([])).toBe('')
  })

  it('toAgentImages：只留路径、类型、文件名（缩略图不进模型视图）；没有图片返回 undefined', () => {
    const attachments: AttachmentRef[] = [displayImageRef, fileRef]
    expect(toAgentImages(attachments)).toEqual([
      { path: '.novel/attachments/s1/a.webp', mediaType: 'image/webp', fileName: 'a.webp' },
    ])
    expect(toAgentImages([fileRef])).toBeUndefined()
    expect(toAgentImages([])).toBeUndefined()
    expect(toAgentImages(undefined)).toBeUndefined()
  })

  it('imageRefsOf / fileRefsOf 按类型拆分', () => {
    const attachments: AttachmentRef[] = [displayImageRef, fileRef]
    expect(imageRefsOf(attachments)).toEqual([displayImageRef])
    expect(fileRefsOf(attachments)).toEqual([fileRef])
    expect(imageRefsOf(undefined)).toEqual([])
    expect(fileRefsOf(undefined)).toEqual([])
  })

  it('formatByteSize：B / KB / MB 三档', () => {
    expect(formatByteSize(512)).toBe('512 B')
    expect(formatByteSize(1024)).toBe('1.0 KB')
    expect(formatByteSize(20 * 1024)).toBe('20 KB')
    expect(formatByteSize(1536 * 1024)).toBe('1.5 MB')
  })
})

describe('参考文件读得回来（D9）：ReadFile 的可读集合含参考文件类型，写集合不变', () => {
  it.each([...ATTACHMENT_LIMITS.referenceFileExtensions])('ReadFile 放行 references/设集%s', (extension) => {
    expect(readFileTool.validateInput({ path: `references/设定集${extension}` })).toEqual({
      path: `references/设定集${extension}`,
      offset: undefined,
      limit: undefined,
    })
  })

  it('ReadFile 仍拒绝白名单之外的二进制扩展名', () => {
    expect(() => readFileTool.validateInput({ path: 'references/图.bin' })).toThrow('当前工具只支持')
    expect(() => readFileTool.validateInput({ path: 'references/文档.pdf' })).toThrow('当前工具只支持')
  })

  it('写入侧不放开：CreateFile 对 .csv 仍报「只支持 .md、.json、.txt」', () => {
    expect(() => createFileTool.validateInput({ path: 'references/notes.csv', content: '' }))
      .toThrow('当前工具只支持 .md、.json、.txt 文本文件')
  })
})
