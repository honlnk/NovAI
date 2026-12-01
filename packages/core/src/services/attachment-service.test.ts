import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryDirectory } from '@novai/storage'

import { getAttachmentPolicy, imageInputToDataUrl, readAttachmentImage } from './attachment-service'
import { clearRuntimeProjects, setRuntimeProject } from './project-runtime'
import { ATTACHMENT_LIMITS } from '../core/agent/attachments'
import { buildSessionAttachmentsDir } from '../core/chat/attachments-store'
import type { ProjectConfig, ProjectSnapshot } from '../types/project'

/**
 * 附件服务（《图片与文件上传施工计划》§6.5）：附件策略是门控的界面出口，「是否支持图片」
 * 跟着主模型的生效配置走（计划 §13）；读取原图只认本会话图片目录里的文件——引用来自落盘的
 * 会话文件，不能让它把项目里别的文件当图片读出来；预览条里的图片还没落盘，看大图时直接把
 * 字节转成数据链接，不读盘。
 */

const PROJECT_ID = 'proj-policy'
const SESSION_ID = 'session-img'
const IMAGE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const IMAGE_DATA_URL = `data:image/png;base64,${btoa('\x89PNG\r\n\x1a\n')}`
const SESSION_DIR = buildSessionAttachmentsDir(SESSION_ID)

/** 一个供应商、若干模型的配置；selection 指向选中的那个。supportsImage 写进模型手动配置的「输入类型」。 */
function configOf(models: Array<{ modelId: string; supportsImage?: boolean }>, selected: string): ProjectConfig {
  return {
    models: {
      providers: [{
        providerId: 'provider-1',
        name: '测试供应商',
        enabled: true,
        api: { type: 'openai', baseUrl: 'https://example.com' },
        apiKey: 'key',
        models: models.map((model) => ({
          modelId: model.modelId,
          enabled: true,
          useRecommendedConfig: true,
          config: model.supportsImage === undefined ? {} : { inputFormat: { supportsImage: model.supportsImage } },
        })),
      }],
      selection: { providerId: 'provider-1', modelId: selected },
    },
  } as unknown as ProjectConfig
}

const IMAGE_MODEL = { modelId: 'vision-model', supportsImage: true }
/** 没声明支持图片：目录推荐兜底为不支持 */
const TEXT_MODEL = { modelId: 'text-model' }

let project: ProjectSnapshot

beforeEach(() => {
  clearRuntimeProjects()
  const fs = createMemoryDirectory({
    name: 'novel',
    files: {
      'chapters/第001章.txt': '第一章正文',
      'references/设定集.md': '# 设定',
      [`${SESSION_DIR}/a.png`]: IMAGE_BYTES,
      [`${buildSessionAttachmentsDir('other-session')}/a.png`]: IMAGE_BYTES,
      [`${SESSION_DIR}/sub/b.png`]: IMAGE_BYTES,
    },
  })
  project = {
    id: PROJECT_ID,
    name: 'Policy Test',
    rootName: 'novel',
    fs,
    config: configOf([IMAGE_MODEL], IMAGE_MODEL.modelId),
    manifest: {
      projectId: PROJECT_ID,
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: '2026-01-01T00:00:00.000Z',
    },
    tree: [],
    metadata: {} as ProjectSnapshot['metadata'],
  }
  setRuntimeProject(project)
})

afterEach(() => {
  vi.restoreAllMocks()
  clearRuntimeProjects()
})

describe('getAttachmentPolicy：附件策略', () => {
  it('主模型支持图片输入时策略放行，限额数值与引擎同一份', () => {
    const policy = getAttachmentPolicy(PROJECT_ID)
    expect(policy.supportsImageInput).toBe(true)
    expect(policy.limits).toBe(ATTACHMENT_LIMITS)
    expect(policy.limits.maxImagesPerMessage).toBe(5)
    expect(policy.limits.maxFilesPerMessage).toBe(5)
    expect(policy.limits.referenceFileMaxBytes).toBe(1024 * 1024)
  })

  it('「是否支持图片」跟着主模型走：切到不支持的模型就关上（U1）；选不到可用模型时也关上', () => {
    project.config = configOf([IMAGE_MODEL, TEXT_MODEL], TEXT_MODEL.modelId)
    expect(getAttachmentPolicy(PROJECT_ID).supportsImageInput).toBe(false)

    project.config = configOf([IMAGE_MODEL, TEXT_MODEL], IMAGE_MODEL.modelId)
    expect(getAttachmentPolicy(PROJECT_ID).supportsImageInput).toBe(true)

    project.config = configOf([IMAGE_MODEL], 'missing-model')
    expect(getAttachmentPolicy(PROJECT_ID).supportsImageInput).toBe(false)
  })

  it('项目未打开时报错，与其它服务一致', () => {
    expect(() => getAttachmentPolicy('proj-closed')).toThrow('项目未打开或运行时已释放：proj-closed')
  })
})

describe('readAttachmentImage：读取原图', () => {
  it('返回带媒体类型的数据链接', async () => {
    const dataUrl = await readAttachmentImage(PROJECT_ID, SESSION_ID, { path: `${SESSION_DIR}/a.png`, mediaType: 'image/png' })
    expect(dataUrl).toBe(IMAGE_DATA_URL)
  })

  it('路径不在本会话图片目录内的一律拒绝：别的目录、别的会话、子目录、缺文件名、带 . 或 ..', async () => {
    const rejected = [
      'chapters/第001章.txt',
      'references/设定集.md',
      `${buildSessionAttachmentsDir('other-session')}/a.png`,
      `${SESSION_DIR}/sub/b.png`,
      `${SESSION_DIR}/../${SESSION_ID}/a.png`,
      `${SESSION_DIR}/./a.png`,
      SESSION_DIR,
      `${SESSION_DIR}/`,
      '',
    ]
    for (const path of rejected) {
      await expect(readAttachmentImage(PROJECT_ID, SESSION_ID, { path, mediaType: 'image/png' }))
        .rejects.toThrow('图片路径不在本会话的图片目录内')
    }
  })

  it('文件不存在时报「不存在或已被删除」', async () => {
    await expect(readAttachmentImage(PROJECT_ID, SESSION_ID, { path: `${SESSION_DIR}/missing.png`, mediaType: 'image/png' }))
      .rejects.toThrow('图片文件不存在或已被删除')
  })

  it('读文件时的其它错误原样抛出', async () => {
    vi.spyOn(project.fs, 'readBytes').mockRejectedValue(new Error('IO error'))
    await expect(readAttachmentImage(PROJECT_ID, SESSION_ID, { path: `${SESSION_DIR}/a.png`, mediaType: 'image/png' }))
      .rejects.toThrow('IO error')
  })
})

describe('imageInputToDataUrl：预览条里的图片看大图', () => {
  it('把发送入口里的字节转成带媒体类型的数据链接，不读盘（图片还没落盘）', () => {
    const readBytes = vi.spyOn(project.fs, 'readBytes')
    const dataUrl = imageInputToDataUrl({
      type: 'image',
      fileName: 'a.webp',
      mediaType: 'image/webp',
      data: IMAGE_BYTES,
      width: 3,
      height: 2,
      thumbnail: 'data:image/png;base64,dGh1bWJuYWls',
    })
    expect(dataUrl).toBe(`data:image/webp;base64,${btoa('\x89PNG\r\n\x1a\n')}`)
    expect(readBytes).not.toHaveBeenCalled()
  })

  it('字节量大时分块编码，不爆调用栈', () => {
    const data = new Uint8Array(0x8000 * 3 + 5).fill(0x41)
    const dataUrl = imageInputToDataUrl({ type: 'image', fileName: 'a.png', mediaType: 'image/png', data, width: 1, height: 1, thumbnail: '' })
    expect(dataUrl).toBe(`data:image/png;base64,${btoa('A'.repeat(data.length))}`)
  })
})
