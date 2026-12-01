import { describe, expect, it, vi } from 'vitest'
import { createMemoryDirectory } from '@novai/storage'

import {
  ATTACHMENTS_DIR,
  REFERENCES_DIR,
  buildSessionAttachmentsDir,
  persistAttachments,
  removeSessionAttachments,
} from './attachments-store'
import { buildSessionFilePath, deleteSessionFile } from './session-store'
import type { AttachmentInput } from '../../types/chat'
import type { ProjectSnapshot } from '../../types/project'
import type { Directory } from '../fs/storage'

/**
 * 附件落盘（《图片与文件上传施工计划》W2）：落盘位置与重名序号（D1/D9）、各项校验的
 * 拒绝原因、写到一半失败时撤回、删除会话时清理图片目录（D14）。
 */

const SESSION_ID = 'session-att'

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function image(fileName = 'a.png', data = encode('image-a')): AttachmentInput {
  return {
    type: 'image',
    fileName,
    mediaType: 'image/png',
    data,
    width: 10,
    height: 20,
    thumbnail: 'data:image/png;base64,dGh1bWJuYWls',
  }
}

function file(fileName: string, text: string, data = encode(text)): AttachmentInput {
  return { type: 'file', fileName, data }
}

async function exists(fs: Directory, path: string): Promise<boolean> {
  return (await fs.stat(path)) !== null
}

describe('落盘位置与引用', () => {
  it('图片进本会话目录、参考文件进 references/；引用顺序与入参一致', async () => {
    const fs = createMemoryDirectory()

    const refs = await persistAttachments(fs, SESSION_ID, [file('设定集.md', '# 设定'), image('a.png'), image('b.webp', encode('image-b'))])

    expect(refs).toEqual([
      { type: 'file', path: 'references/设定集.md', fileName: '设定集.md', size: encode('# 设定').byteLength },
      {
        type: 'image',
        path: `${ATTACHMENTS_DIR}/${SESSION_ID}/a.png`,
        mediaType: 'image/png',
        fileName: 'a.png',
        width: 10,
        height: 20,
        thumbnail: 'data:image/png;base64,dGh1bWJuYWls',
      },
      {
        type: 'image',
        path: `${ATTACHMENTS_DIR}/${SESSION_ID}/b.webp`,
        mediaType: 'image/png',
        fileName: 'b.webp',
        width: 10,
        height: 20,
        thumbnail: 'data:image/png;base64,dGh1bWJuYWls',
      },
    ])

    expect(await fs.readText('references/设定集.md')).toBe('# 设定')
    expect([...(await fs.readBytes(`${ATTACHMENTS_DIR}/${SESSION_ID}/a.png`))]).toEqual([...encode('image-a')])
    expect([...(await fs.readBytes(`${ATTACHMENTS_DIR}/${SESSION_ID}/b.webp`))]).toEqual([...encode('image-b')])
    expect(buildSessionAttachmentsDir(SESSION_ID)).toBe('.novel/attachments/session-att')
  })

  it('空数组不写任何文件', async () => {
    const fs = createMemoryDirectory()
    expect(await persistAttachments(fs, SESSION_ID, [])).toEqual([])
    expect(await fs.stat(REFERENCES_DIR)).toBeNull()
  })

  it('文件名带路径分隔线时只取最后一段', async () => {
    const fs = createMemoryDirectory()
    const refs = await persistAttachments(fs, SESSION_ID, [file('C:\\fakepath\\大纲.md', '大纲')])
    expect(refs[0]).toEqual({ type: 'file', path: 'references/大纲.md', fileName: '大纲.md', size: encode('大纲').byteLength })
  })
})

describe('重名加序号，绝不覆盖（D9）', () => {
  it('参考文件：已有同名文件时另起 -2、-3，原文件内容不动', async () => {
    const fs = createMemoryDirectory({ files: { 'references/设定集.md': '旧内容' } })

    const first = await persistAttachments(fs, SESSION_ID, [file('设定集.md', '第一版')])
    const second = await persistAttachments(fs, SESSION_ID, [file('设定集.md', '第二版')])
    const third = await persistAttachments(fs, SESSION_ID, [file('设定集.md', '第三版')])

    expect(first[0]).toMatchObject({ path: 'references/设定集-2.md', fileName: '设定集-2.md' })
    expect(second[0]).toMatchObject({ path: 'references/设定集-3.md', fileName: '设定集-3.md' })
    expect(third[0]).toMatchObject({ path: 'references/设定集-4.md', fileName: '设定集-4.md' })
    expect(await fs.readText('references/设定集.md')).toBe('旧内容')
    expect(await fs.readText('references/设定集-2.md')).toBe('第一版')
    expect(await fs.readText('references/设定集-3.md')).toBe('第二版')
  })

  it('只有最后一个点算扩展名：设定集.v2.md → 设定集.v2-2.md；无扩展名的图片名直接在后面加序号', async () => {
    const fs = createMemoryDirectory({ files: { 'references/设定集.v2.md': '旧' } })
    const refs = await persistAttachments(fs, SESSION_ID, [file('设定集.v2.md', '新')])
    expect(refs[0]).toMatchObject({ path: 'references/设定集.v2-2.md', fileName: '设定集.v2-2.md' })

    await persistAttachments(fs, SESSION_ID, [image('photo')])
    const again = await persistAttachments(fs, SESSION_ID, [image('photo')])
    expect(again[0]).toMatchObject({ path: `${ATTACHMENTS_DIR}/${SESSION_ID}/photo-2` })
  })

  it('图片：同一会话目录里重名也不覆盖（同名传两次时后一张另起序号，前一张仍归前一条消息）', async () => {
    const fs = createMemoryDirectory()

    await persistAttachments(fs, SESSION_ID, [image('截图.png', encode('first'))])
    const second = await persistAttachments(fs, SESSION_ID, [image('截图.png', encode('second')), image('截图.png', encode('third'))])

    expect(second.map((ref) => ref.path)).toEqual([
      `${ATTACHMENTS_DIR}/${SESSION_ID}/截图-2.png`,
      `${ATTACHMENTS_DIR}/${SESSION_ID}/截图-3.png`,
    ])
    expect(new TextDecoder().decode(await fs.readBytes(`${ATTACHMENTS_DIR}/${SESSION_ID}/截图.png`))).toBe('first')
    expect(new TextDecoder().decode(await fs.readBytes(`${ATTACHMENTS_DIR}/${SESSION_ID}/截图-2.png`))).toBe('second')
  })

  it('不同会话的图片目录互不相干：同名各用各的', async () => {
    const fs = createMemoryDirectory()
    await persistAttachments(fs, 's1', [image('a.png')])
    const refs = await persistAttachments(fs, 's2', [image('a.png')])
    expect(refs[0]).toMatchObject({ path: `${ATTACHMENTS_DIR}/s2/a.png` })
  })
})

describe('校验：拒绝原因与整条拒绝', () => {
  it('数量超限：每条消息最多 5 张图片、5 个文件', async () => {
    const fs = createMemoryDirectory()
    await expect(persistAttachments(fs, SESSION_ID, Array.from({ length: 6 }, (_, i) => image(`${i}.png`))))
      .rejects.toThrow('每条消息最多 5 张图片、5 个文件')
    await expect(persistAttachments(fs, SESSION_ID, Array.from({ length: 6 }, (_, i) => file(`${i}.md`, 'x'))))
      .rejects.toThrow('每条消息最多 5 张图片、5 个文件')
    // 恰好 5 张 + 5 个放行
    const refs = await persistAttachments(fs, SESSION_ID, [
      ...Array.from({ length: 5 }, (_, i) => image(`${i}.png`)),
      ...Array.from({ length: 5 }, (_, i) => file(`${i}.md`, 'x')),
    ])
    expect(refs).toHaveLength(10)
  })

  it('文本文件类型：白名单外拒收；扩展名不分大小写', async () => {
    const fs = createMemoryDirectory()
    await expect(persistAttachments(fs, SESSION_ID, [file('图.pdf', 'x')]))
      .rejects.toThrow('图.pdf：暂不支持，支持 md、txt、json、csv、log、xml、yaml')
    await expect(persistAttachments(fs, SESSION_ID, [file('无扩展名', 'x')]))
      .rejects.toThrow('无扩展名：暂不支持')
    await expect(persistAttachments(fs, SESSION_ID, [file('.gitignore', 'x')]))
      .rejects.toThrow('.gitignore：暂不支持')
    const refs = await persistAttachments(fs, SESSION_ID, [file('设定集.MD', 'x')])
    expect(refs[0]).toMatchObject({ path: 'references/设定集.MD' })
  })

  it('文本文件过大：超过 1 MB 拒收，恰好 1 MB 放行', async () => {
    const fs = createMemoryDirectory()
    const oneMegabyte = 1024 * 1024
    await expect(persistAttachments(fs, SESSION_ID, [file('big.log', '', new Uint8Array(oneMegabyte + 1))]))
      .rejects.toThrow('big.log：超过 1 MB')
    const refs = await persistAttachments(fs, SESSION_ID, [file('ok.log', '', new Uint8Array(oneMegabyte).fill(0x61))])
    expect(refs[0]).toMatchObject({ size: oneMegabyte })
  })

  it('不是 UTF-8 文本（解码失败或含二进制零字节）拒收', async () => {
    const fs = createMemoryDirectory()
    await expect(persistAttachments(fs, SESSION_ID, [file('a.txt', '', new Uint8Array([0xff, 0xfe, 0x61]))]))
      .rejects.toThrow('a.txt：不是 UTF-8 编码的文本文件')
    await expect(persistAttachments(fs, SESSION_ID, [file('b.txt', 'a\0b')]))
      .rejects.toThrow('b.txt：不是 UTF-8 编码的文本文件')
  })

  it('图片：只认 D6 的两种输出，空数据与压缩后仍超 5 MB 的拒收', async () => {
    const fs = createMemoryDirectory()
    await expect(persistAttachments(fs, SESSION_ID, [{ ...image('a.gif'), mediaType: 'image/gif' }]))
      .rejects.toThrow('a.gif：无法识别的图片格式')
    await expect(persistAttachments(fs, SESSION_ID, [image('empty.png', new Uint8Array())]))
      .rejects.toThrow('empty.png：无法识别的图片格式')
    // 4 MB 字节的 base64 ≈ 5.59 MB > 5 MB
    await expect(persistAttachments(fs, SESSION_ID, [image('huge.webp', new Uint8Array(4 * 1024 * 1024))]))
      .rejects.toThrow('huge.webp：压缩后仍超过 5 MB')
    const refs = await persistAttachments(fs, SESSION_ID, [{ ...image('ok.webp'), mediaType: 'image/webp' }])
    expect(refs[0]).toMatchObject({ mediaType: 'image/webp', path: `${ATTACHMENTS_DIR}/${SESSION_ID}/ok.webp` })
  })

  it('文件名无效（空、「.」、「..」）拒收', async () => {
    const fs = createMemoryDirectory()
    for (const fileName of ['', '.', '..', 'dir/..']) {
      await expect(persistAttachments(fs, SESSION_ID, [file(fileName, 'x')])).rejects.toThrow('附件文件名无效')
    }
  })

  it('整条拒绝：有一个附件不过，其余合格的也不写盘', async () => {
    const fs = createMemoryDirectory()
    await expect(persistAttachments(fs, SESSION_ID, [file('好的.md', 'x'), image('a.png'), file('坏的.pdf', 'x')]))
      .rejects.toThrow('坏的.pdf：暂不支持')
    expect(await exists(fs, 'references/好的.md')).toBe(false)
    expect(await exists(fs, `${ATTACHMENTS_DIR}/${SESSION_ID}/a.png`)).toBe(false)
  })
})

describe('写文件失败', () => {
  it('写到一半失败：撤回已写出的文件，错误原样抛给调用方', async () => {
    const fs = createMemoryDirectory()
    vi.spyOn(fs, 'writeText').mockImplementation(async (path: string) => {
      if (path.endsWith('第二份.md')) {
        throw new Error('disk full')
      }
      return createMemoryDirectory().writeText(path, '')
    })

    await expect(persistAttachments(fs, SESSION_ID, [
      image('a.png'),
      file('第一份.md', '一'),
      file('第二份.md', '二'),
    ])).rejects.toThrow('disk full')

    expect(await exists(fs, `${ATTACHMENTS_DIR}/${SESSION_ID}/a.png`)).toBe(false)
    expect(await exists(fs, 'references/第一份.md')).toBe(false)
    expect(await exists(fs, 'references/第二份.md')).toBe(false)
  })
})

describe('删除会话时清理图片目录（D14）', () => {
  function buildProject(fs: Directory): ProjectSnapshot {
    return { id: 'p', name: 'p', fs, config: {}, tree: [] } as unknown as ProjectSnapshot
  }

  it('removeSessionAttachments：整个目录删除；目录不存在也视为成功', async () => {
    const fs = createMemoryDirectory()
    await persistAttachments(fs, SESSION_ID, [image('a.png'), image('b.png')])

    await removeSessionAttachments(fs, SESSION_ID)

    expect(await fs.stat(buildSessionAttachmentsDir(SESSION_ID))).toBeNull()
    await expect(removeSessionAttachments(fs, 'never-existed')).resolves.toBeUndefined()
  })

  it('deleteSessionFile：会话文件与图片目录一起删，参考文件不动；会话文件已不在也照常清理', async () => {
    const fs = createMemoryDirectory()
    const project = buildProject(fs)
    await fs.writeText(buildSessionFilePath(SESSION_ID), '{}')
    const refs = await persistAttachments(fs, SESSION_ID, [image('a.png'), file('设定集.md', '# 设定')])
    expect(refs).toHaveLength(2)

    await deleteSessionFile(project, SESSION_ID)

    expect(await fs.stat(buildSessionFilePath(SESSION_ID))).toBeNull()
    expect(await fs.stat(buildSessionAttachmentsDir(SESSION_ID))).toBeNull()
    expect(await fs.readText('references/设定集.md')).toBe('# 设定')
    await expect(deleteSessionFile(project, SESSION_ID)).resolves.toBeUndefined()
  })
})
