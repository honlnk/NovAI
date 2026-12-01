import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryDirectory } from '@novai/storage'

import {
  _clearSessionCacheForTest,
  createSession,
  enqueueMessage,
  getSession,
  subscribeAgentEvents,
} from './agent-service'
import { clearRuntimeProjects, setRuntimeProject } from './project-runtime'
import { ATTACHMENT_ONLY_PROMPT, ATTACHMENT_ONLY_TITLE, bytesToBase64 } from '../core/agent/attachments'
import { buildSessionAttachmentsDir } from '../core/chat/attachments-store'
import { isChatDriverActive } from '../core/chat/session'
import { buildSessionFilePath, loadSession } from '../core/chat/session-store'
import { query } from '../core/agent/query'
import type { AttachmentInput } from '../types/chat'
import type { ProjectConfig, ProjectSnapshot } from '../types/project'
import type { AgentUiEvent, QueuedMessageView } from './types'

/**
 * 带附件发送的 service 层端到端（《图片与文件上传施工计划》W2 验收 A4/A2/D8/D5）：
 * enqueueMessage 的 attachments 参数 → 落盘 → 入队 → 请求体带图与参考文件清单 →
 * 消息视图/排队视图带引用。失败路径（校验不过、写盘失败、非主角色）一律不入队。
 */

const PROJECT_ID = 'proj-attach'

let logIdCounter = 0
vi.mock('../core/logging/agent-log', () => ({
  createLogId: (prefix: string) => `${prefix}-attach-test-${logIdCounter++}`,
  writeAgentLog: vi.fn(),
}))

// 可控闸门：排队视图用例把第一轮卡在模型请求上（照 idle-send 测试的做法挂在 query 上）
const actualQuery = vi.hoisted(() => ({ current: null as null | typeof import('../core/agent/query').query }))
let releaseFirstRun: (() => void) | undefined
let holdFirstQuery = false
let queryCalls = 0
vi.mock('../core/agent/query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/agent/query')>()
  actualQuery.current = actual.query
  return {
    ...actual,
    query: vi.fn(actual.query),
  }
})
const mockedQuery = vi.mocked(query)

// ---------- fetch stub（SSE，照 write-confirmation 测试） ----------

type CapturedCall = { messages: Array<{ role: string; content: unknown }> }
let fetchCalls: CapturedCall[] = []

function textSse(text: string): Response {
  const body = `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body))
      controller.close()
    },
  })
  return new Response(stream, { status: 200 })
}

const stubConfig = {
  project: { name: 'Attach Test', createdAt: '', updatedAt: '' },
  models: {
    providers: [{
      providerId: 'provider-1',
      name: '测试供应商',
      enabled: true,
      api: { type: 'openai', baseUrl: 'https://main.example.com/v1' },
      apiKey: 'key',
      // 主模型声明「支持图片输入」：门控读主模型生效配置（计划 §13），不声明的话图会被换成占位
      models: [{ modelId: 'main-model', enabled: true, useRecommendedConfig: true, config: { inputFormat: { supportsImage: true } } }],
    }],
    selection: { providerId: 'provider-1', modelId: 'main-model', reasoningLevel: 'disabled' },
  },
  settings: {
    enableDebugLogging: false,
    conversationTokenLimit: 120000,
    compressionKeepRecentTurns: 5,
    agentMaxTurns: 0,
  },
} as unknown as ProjectConfig

// ---------- 附件夹具 ----------

/** 200 KB 的图片本体：足够大，落盘的会话文件若混进 base64 一眼可见 */
const IMAGE_BYTES = new Uint8Array(200 * 1024).map((_, index) => (index * 7 + 3) % 256)
const IMAGE_DATA_URL = `data:image/png;base64,${bytesToBase64(IMAGE_BYTES)}`
const THUMBNAIL = 'data:image/png;base64,dGh1bWJuYWls'

const SETTING_TEXT = '# 设定'
/** 上面文本的 UTF-8 字节数（引用里的 size 按字节算，不按字符数） */
const SETTING_BYTES = new TextEncoder().encode(SETTING_TEXT).byteLength

function image(fileName = 'a.png'): AttachmentInput {
  return { type: 'image', fileName, mediaType: 'image/png', data: IMAGE_BYTES, width: 1200, height: 800, thumbnail: THUMBNAIL }
}

function file(fileName: string, text: string): AttachmentInput {
  return { type: 'file', fileName, data: new TextEncoder().encode(text) }
}

let project: ProjectSnapshot
let sessionId = ''
let events: AgentUiEvent[]
let unsubscribe: () => void

function buildProject(): ProjectSnapshot {
  const fs = createMemoryDirectory({ name: 'novel', files: { 'prompts/system.md': '系统提示' } })
  return {
    id: PROJECT_ID,
    name: 'Attach Test',
    rootName: 'novel',
    fs,
    config: stubConfig,
    manifest: {
      projectId: PROJECT_ID,
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: '2026-01-01T00:00:00.000Z',
    },
    tree: [],
    metadata: {} as ProjectSnapshot['metadata'],
  }
}

/** 等指定会话收敛（run-finish / run-error 按 sessionId 过滤）。 */
function waitForRunFinish(id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = subscribeAgentEvents((event) => {
      if (event.type === 'run-finish' && event.sessionId === id) {
        stop()
        resolve()
      }
      if (event.type === 'run-error' && event.sessionId === id) {
        stop()
        reject(new Error(event.error.message))
      }
    })
  })
}

/** 发一条主会话消息并等它收敛。 */
async function runTurn(input: { text: string; attachments?: AttachmentInput[]; sessionId?: string }) {
  const finished = waitForRunFinish(input.sessionId ?? sessionId)
  await enqueueMessage({
    projectId: PROJECT_ID,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    text: input.text,
    mode: 'queue',
    ...(input.attachments ? { attachments: input.attachments } : {}),
  })
  await finished
}

/** 请求体里最后一条用户消息（本轮刚发的那条）。 */
function lastUserContent(call: CapturedCall): string {
  const userMessages = call.messages.filter((message) => message.role === 'user')
  return JSON.stringify(userMessages.at(-1)?.content)
}

/** 指定会话收到的排队快照序列。 */
const queueSnapshots = (id: string): QueuedMessageView[][] => events
  .filter((event): event is Extract<AgentUiEvent, { type: 'queue-updated' }> => event.type === 'queue-updated' && event.sessionId === id)
  .map((event) => event.queue)

beforeEach(async () => {
  _clearSessionCacheForTest()
  clearRuntimeProjects()
  mockedQuery.mockReset()
  mockedQuery.mockImplementation(async (input) => {
    queryCalls += 1
    if (holdFirstQuery && queryCalls === 1) {
      await new Promise<void>((resolve) => { releaseFirstRun = resolve })
    }
    return actualQuery.current!(input)
  })
  queryCalls = 0
  holdFirstQuery = false
  releaseFirstRun = undefined
  fetchCalls = []
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: { body?: string }) => {
    const body = JSON.parse(init?.body ?? '{}')
    fetchCalls.push({ messages: body.messages ?? [] })
    return textSse('收到，我看了图和设定。')
  }))
  project = buildProject()
  setRuntimeProject(project)
  sessionId = (await createSession(PROJECT_ID)).sessionId
  events = []
  unsubscribe = subscribeAgentEvents((event) => events.push(event))
})

afterEach(() => {
  unsubscribe()
  vi.unstubAllGlobals()
  clearRuntimeProjects()
})

describe('带附件发送：落盘 → 入队 → 请求体 → 视图（A4）', () => {
  it('图片进会话目录、参考文件进 references/，引用随消息入队并出现在视图里', async () => {
    await runTurn({ text: '参考这张图和设定写一章', attachments: [image(), file('设定集.md', SETTING_TEXT)] })

    const dir = buildSessionAttachmentsDir(sessionId)
    expect([...(await project.fs.readBytes(`${dir}/a.png`))]).toEqual([...IMAGE_BYTES])
    expect(await project.fs.readText('references/设定集.md')).toBe(SETTING_TEXT)

    const view = await getSession(PROJECT_ID, sessionId)
    const user = view!.messages.find((message) => message.role === 'user' && message.kind === 'text')!
    expect(user.kind === 'text' && user.text).toBe('参考这张图和设定写一章')
    expect(user.attachments).toEqual([
      { type: 'image', path: `${dir}/a.png`, mediaType: 'image/png', fileName: 'a.png', width: 1200, height: 800, thumbnail: THUMBNAIL },
      { type: 'file', path: 'references/设定集.md', fileName: '设定集.md', size: SETTING_BYTES },
    ])
    // 自动标题照常取用户原话
    expect(view!.title).toBe('参考这张图和设定写一章')
  })

  it('请求体：图片按 OpenAI 图片线内联，参考文件以清单形式附在正文后、本体不进消息', async () => {
    await runTurn({ text: '参考这张图和设定写一章', attachments: [image(), file('设定集.md', SETTING_TEXT)] })

    expect(fetchCalls).toHaveLength(1)
    const content = lastUserContent(fetchCalls[0]!)
    expect(content).toContain('"type":"image_url"')
    expect(content).toContain(IMAGE_DATA_URL)
    expect(content).toContain('<attached-files>')
    expect(content).toContain(`- references/设定集.md（${SETTING_BYTES} B）`)
    // 参考文件正文没有塞进请求（走 ReadFile 按需读）
    expect(content).not.toContain(SETTING_TEXT)
  })

  it('只有附件没写字：标题「附件消息」，进模型的是引导句，气泡仍是空串（D8）', async () => {
    await runTurn({ text: '', attachments: [image()] })

    const view = await getSession(PROJECT_ID, sessionId)
    expect(view!.title).toBe(ATTACHMENT_ONLY_TITLE)
    const user = view!.messages.find((message) => message.role === 'user' && message.kind === 'text')!
    expect(user.kind === 'text' && user.text).toBe('')
    expect(user.attachments).toHaveLength(1)
    expect(lastUserContent(fetchCalls[0]!)).toContain(ATTACHMENT_ONLY_PROMPT)
  })

  it('落盘的会话里只有缩略图，没有图片本体（A2）', async () => {
    await runTurn({ text: '看图', attachments: [image()] })
    const withImage = await project.fs.readText(buildSessionFilePath(sessionId))
    await vi.waitFor(async () => {
      expect((await loadSession(project, sessionId))?.messages.length).toBeGreaterThan(0)
    })

    expect(withImage).toContain(THUMBNAIL)
    expect(withImage).not.toContain('"dataUrl"')
    expect(withImage).not.toContain(bytesToBase64(IMAGE_BYTES))

    // 同样一句话不带图：会话文件只差缩略图与引用那点体积
    const plain = (await createSession(PROJECT_ID)).sessionId
    await runTurn({ text: '看图', sessionId: plain })
    const withoutImage = await project.fs.readText(buildSessionFilePath(plain))
    expect(withImage.length - withoutImage.length).toBeLessThan(16 * 1024)
  })

  it('排队视图带附件引用：运行中发送时排队栏就能显示缩略图', async () => {
    holdFirstQuery = true
    const finished = waitForRunFinish(sessionId)
    await enqueueMessage({ projectId: PROJECT_ID, text: '第一条', mode: 'queue' })
    await vi.waitFor(() => expect(releaseFirstRun).toBeTypeOf('function'))
    expect(isChatDriverActive(sessionId)).toBe(true)

    await enqueueMessage({ projectId: PROJECT_ID, sessionId, text: '第二条', mode: 'queue', attachments: [image('b.png')] })

    const latest = queueSnapshots(sessionId).at(-1)!
    expect(latest.map((message) => message.text)).toEqual(['第二条'])
    expect(latest[0]!.attachments).toEqual([
      { type: 'image', path: `${buildSessionAttachmentsDir(sessionId)}/b.png`, mediaType: 'image/png', fileName: 'b.png', width: 1200, height: 800, thumbnail: THUMBNAIL },
    ])

    releaseFirstRun!()
    await finished
    expect(isChatDriverActive(sessionId)).toBe(false)
    // 两条消息都跑完：第二轮请求里内联了 b.png
    expect(fetchCalls).toHaveLength(2)
    expect(lastUserContent(fetchCalls[1]!)).toContain('"type":"image_url"')
    expect(lastUserContent(fetchCalls[1]!)).toContain(IMAGE_DATA_URL)
  })
})

describe('失败路径：一律不入队', () => {
  it('校验不过（类型不在白名单）：报拒绝原因，收件箱空、磁盘上没有半截文件、不发请求', async () => {
    await expect(enqueueMessage({ projectId: PROJECT_ID, text: '看看', mode: 'queue', attachments: [image(), file('坏的.pdf', 'x')] }))
      .rejects.toThrow('坏的.pdf：暂不支持，支持 md、txt、json、csv、log、xml、yaml')

    expect((await loadSession(project, sessionId))?.inbox?.nextTurn ?? []).toEqual([])
    expect(await project.fs.stat(buildSessionAttachmentsDir(sessionId))).toBeNull()
    expect(fetchCalls).toHaveLength(0)
  })

  it('写文件失败：错误原样抛出、已写出的撤回、消息不入队', async () => {
    vi.spyOn(project.fs, 'writeText').mockImplementation(async (path: string, text: string) => {
      if (path === 'references/设定集.md') {
        throw new Error('disk full')
      }
      return createMemoryDirectory().writeText(path, text)
    })

    await expect(enqueueMessage({ projectId: PROJECT_ID, text: '看看', mode: 'queue', attachments: [image(), file('设定集.md', SETTING_TEXT)] }))
      .rejects.toThrow('disk full')

    expect((await loadSession(project, sessionId))?.inbox?.nextTurn ?? []).toEqual([])
    // 已写出的图片被撤回（会话目录的空壳可能留着，随会话删除一并清掉）
    expect(await project.fs.stat(`${buildSessionAttachmentsDir(sessionId)}/a.png`)).toBeNull()
    expect(await project.fs.stat('references/设定集.md')).toBeNull()
    expect(fetchCalls).toHaveLength(0)
  })

  it('要素管理员直聊会话不收附件（D5）：报错、不写盘、不发请求', async () => {
    const direct = await createSession(PROJECT_ID, { agent: 'element-manager' })

    await expect(enqueueMessage({ projectId: PROJECT_ID, sessionId: direct.sessionId, text: '整理要素', mode: 'queue', attachments: [image()] }))
      .rejects.toThrow('当前会话的角色不支持附件')

    expect((await loadSession(project, direct.sessionId))?.inbox?.nextTurn ?? []).toEqual([])
    expect(await project.fs.stat(buildSessionAttachmentsDir(direct.sessionId))).toBeNull()
    expect(fetchCalls).toHaveLength(0)
  })

  it('空附件数组按普通消息放行（界面没选附件时不传内容）', async () => {
    await runTurn({ text: '普通消息', attachments: [] })
    expect(fetchCalls).toHaveLength(1)
    const user = (await getSession(PROJECT_ID, sessionId))!.messages.find((message) => message.role === 'user')!
    expect(user.attachments).toBeUndefined()
    expect(await project.fs.stat(buildSessionAttachmentsDir(sessionId))).toBeNull()
  })
})
