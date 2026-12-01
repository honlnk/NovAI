import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryDirectory } from '@novai/storage'

import { createChatSession, runChatDriver } from './session'
import { enqueueToInbox } from './inbox'
import { ATTACHMENT_ONLY_PROMPT, buildAttachedFilesList } from '../agent/attachments'
import type { ChatSessionState, UserTextMessage } from '../../types/chat'
import type { AgentUserMessage } from '../agent/messages'
import type { ProjectConfig, ProjectSnapshot } from '../../types/project'

/**
 * 会话轮次里的附件（《图片与文件上传施工计划》§6.6 / W1 第 7 项）：本轮首批消息进显示层和
 * 模型视图时带附件；非主角色丢图（D5）；参考文件清单附在正文后（D9）；只有附件没写字时
 * 进模型视图的正文换成引导句（D8）；查询循环中途取到的插话同样带图片引用。
 * 全链只 stub fetch（SSE 编排）与 agent-log（不落盘），query/请求装配/协议适配全真实。
 */

vi.mock('../logging/agent-log', () => ({
  createLogId: (prefix: string) => `${prefix}-test`,
  writeAgentLog: vi.fn(),
}))

const SESSION_ID = 'session-att'
const IMAGE_PATH = `.novel/attachments/${SESSION_ID}/a.webp`
const IMAGE_DATA_URL = 'data:image/webp;base64,aW1hZ2UtYQ=='

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

/** 假项目目录：磁盘是内存目录，种了约束文档（要素管理员会话要读）与本会话的一张图。 */
const stubProject = {
  id: 'proj-attachments',
  name: '附件测试项目',
  config: {} as ProjectConfig,
  // 空树：要素目录扫描返回空集，不注入目录 reminder
  tree: [],
  fs: createMemoryDirectory({
    name: 'novel',
    files: {
      'prompts/ELEMENT.md': '# 要素规范\n一人一文件。',
      [IMAGE_PATH]: encode('image-a'),
    },
  }),
} as unknown as ProjectSnapshot

const stubConfig = {
  models: {
    providers: [{
      providerId: 'provider-1',
      name: '测试供应商',
      enabled: true,
      api: { type: 'openai', baseUrl: 'https://example.com' },
      apiKey: 'key',
      // 主模型声明「支持图片输入」：门控读主模型生效配置（计划 §13），不声明的话图会被换成占位
      models: [{ modelId: 'model', enabled: true, useRecommendedConfig: true, config: { inputFormat: { supportsImage: true } } }],
    }],
    selection: { providerId: 'provider-1', modelId: 'model', reasoningLevel: 'disabled' },
  },
  settings: {
    enableDebugLogging: false,
    conversationTokenLimit: 120000,
    compressionKeepRecentTurns: 5,
  },
} as unknown as ProjectConfig

const imageAttachment = {
  type: 'image',
  path: IMAGE_PATH,
  mediaType: 'image/webp',
  fileName: 'a.webp',
  width: 1200,
  height: 800,
  thumbnail: 'data:image/webp;base64,dGh1bWJuYWls',
} as const

const fileAttachment = {
  type: 'file',
  path: 'references/设定集.md',
  fileName: '设定集.md',
  size: 12 * 1024,
} as const

type WireMessage = { role: string; content: unknown }
let fetchCalls: Array<{ messages: WireMessage[] }>
let fetchHandler: (index: number) => Response

function sseResponse(lines: string[]): Response {
  const text = lines.map((line) => `data: ${line}\n\n`).join('') + 'data: [DONE]\n\n'
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text))
      controller.close()
    },
  })
  return new Response(stream, { status: 200 })
}

function textSse(text: string): Response {
  return sseResponse([JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })])
}

function toolCallSse(id: string, name: string, args: Record<string, unknown>): Response {
  return sseResponse([
    JSON.stringify({
      choices: [{
        delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] },
        finish_reason: 'tool_calls',
      }],
    }),
  ])
}

beforeEach(() => {
  fetchCalls = []
  fetchHandler = () => textSse('默认回答')
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: { body?: string }) => {
    const call = { messages: JSON.parse(init?.body ?? '{}').messages ?? [] }
    fetchCalls.push(call)
    return fetchHandler(fetchCalls.length - 1)
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function buildTurnInput() {
  return {
    instruction: '',
    project: stubProject,
    config: stubConfig,
    systemPrompt: '',
    activeFilePath: null,
  }
}

function createSession(agent?: 'main' | 'element-manager'): ChatSessionState {
  const session = createChatSession('proj-attachments', agent ? { agent } : undefined)
  session.sessionId = SESSION_ID
  return session
}

function enqueue(session: ChatSessionState, target: 'next-turn' | 'next-step', input: Parameters<typeof enqueueToInbox>[2]) {
  session.inbox = enqueueToInbox(session.inbox, target, input).state
}

function modelUserMessages(session: ChatSessionState): AgentUserMessage[] {
  return (session.modelView?.messages ?? []).filter(
    (message): message is AgentUserMessage => message.role === 'user',
  )
}

/** 视图里「真正的那条用户消息」：排除角色 reminder（以 <system-reminder> 开头）与大纲切换记录。 */
function modelUserText(session: ChatSessionState): AgentUserMessage {
  const candidates = modelUserMessages(session).filter((message) => !message.content.startsWith('<system-reminder>'))
  return candidates[candidates.length - 1]!
}

function displayUserMessages(session: ChatSessionState): UserTextMessage[] {
  return session.messages.filter(
    (message): message is UserTextMessage => message.role === 'user' && message.kind === 'text',
  )
}

function wireUserMessages(call: { messages: WireMessage[] }): WireMessage[] {
  return call.messages.filter((message) => message.role === 'user')
}

describe('会话轮次里的附件（主角色）', () => {
  it('引用进视图：显示层带附件引用，模型视图只带图片引用（无缩略图无数据），参考文件清单附在正文后', async () => {
    const session = createSession()
    enqueue(session, 'next-turn', { text: '帮我看看', attachments: [imageAttachment, fileAttachment] })

    await runChatDriver({ session, input: buildTurnInput() })

    // 显示层：用户气泡带附件引用，正文原样
    expect(displayUserMessages(session).length).toBe(1)
    expect(displayUserMessages(session)[0]!.text).toBe('帮我看看')
    expect(displayUserMessages(session)[0]!.attachments).toEqual([imageAttachment, fileAttachment])

    // 模型视图：图片引用只有路径、类型、文件名；正文 = 角色包装 + 空一行 + 清单
    const modelMessage = modelUserText(session)
    expect(modelMessage.images).toEqual([
      { path: IMAGE_PATH, mediaType: 'image/webp', fileName: 'a.webp' },
    ])
    expect(modelMessage.content.startsWith('用户意图：帮我看看')).toBe(true)
    expect(modelMessage.content.endsWith(`\n\n${buildAttachedFilesList([fileAttachment])}`)).toBe(true)
    expect(modelMessage.content).toContain('- references/设定集.md（12 KB）')

    // 线上请求：正文段之后紧跟图片段（base64 数据链接，每轮请求前才读盘）
    const wireUser = wireUserMessages(fetchCalls[0]!)[0]!
    expect(wireUser.content).toEqual([
      { type: 'text', text: modelMessage.content },
      { type: 'image_url', image_url: { url: IMAGE_DATA_URL } },
    ])

    // 落盘的会话里只有缩略图，没有图片本体（A2）
    const serialized = JSON.stringify(session)
    expect(serialized).not.toContain(IMAGE_DATA_URL)
    expect(serialized).toContain(imageAttachment.thumbnail)
  })

  it('只有附件没写字（D8）：显示层正文为空，模型视图正文换成引导句', async () => {
    const session = createSession()
    enqueue(session, 'next-turn', { text: '', attachments: [imageAttachment] })

    await runChatDriver({ session, input: buildTurnInput() })

    expect(displayUserMessages(session)[0]!.text).toBe('')
    expect(displayUserMessages(session)[0]!.attachments).toEqual([imageAttachment])

    const modelMessage = modelUserText(session)
    expect(modelMessage.content.startsWith(`用户意图：${ATTACHMENT_ONLY_PROMPT}`)).toBe(true)
    expect(modelMessage.content).not.toContain('<attached-files>')
  })

  it('查询循环中途取到的插话：带图片引用进模型视图，显示层 steering 气泡带附件', async () => {
    const session = createSession()
    enqueue(session, 'next-turn', { text: '开始' })
    fetchHandler = (index) => {
      if (index === 0) {
        // 第一次模型调用期间入队插话：下一个 step 边界被抽干
        enqueue(session, 'next-step', { text: '顺便看这张图', attachments: [imageAttachment] })
        return toolCallSse('call-1', 'ReadFile', { path: 'chapters/不存在.txt' })
      }
      return textSse('完成')
    }

    await runChatDriver({ session, input: buildTurnInput() })

    expect(fetchCalls.length).toBe(2)
    const steering = modelUserMessages(session).find((message) => message.content.includes('顺便看这张图'))
    expect(steering?.images).toEqual([{ path: IMAGE_PATH, mediaType: 'image/webp', fileName: 'a.webp' }])
    expect(steering?.content.startsWith('用户插话（任务执行中发送，优先响应最新意图）：顺便看这张图')).toBe(true)

    // 第二次请求里插话消息带图片段
    const wireSteering = wireUserMessages(fetchCalls[1]!).find(
      (message) => JSON.stringify(message.content).includes('顺便看这张图'),
    )
    expect(wireSteering?.content).toEqual([
      { type: 'text', text: steering!.content },
      { type: 'image_url', image_url: { url: IMAGE_DATA_URL } },
    ])

    // 显示层：steering 气泡带附件
    const steeredDisplay = displayUserMessages(session).find((message) => message.steered)
    expect(steeredDisplay?.text).toBe('顺便看这张图')
    expect(steeredDisplay?.attachments).toEqual([imageAttachment])
  })

  it('插话带参考文件：清单同样附在插话正文后', async () => {
    const session = createSession()
    enqueue(session, 'next-turn', { text: '开始' })
    fetchHandler = (index) => {
      if (index === 0) {
        enqueue(session, 'next-step', { text: '参考这个文件', attachments: [fileAttachment] })
        return toolCallSse('call-1', 'ReadFile', { path: 'chapters/不存在.txt' })
      }
      return textSse('完成')
    }

    await runChatDriver({ session, input: buildTurnInput() })

    const steering = modelUserMessages(session).find((message) => message.content.includes('参考这个文件'))
    expect(steering?.content.endsWith(`\n\n${buildAttachedFilesList([fileAttachment])}`)).toBe(true)
  })

  it('插话作为本轮首批（没有运行中的任务时发插话）：图片同样进模型视图与请求', async () => {
    const session = createSession()
    enqueue(session, 'next-step', { text: '看这张图', attachments: [imageAttachment] })

    await runChatDriver({ session, input: buildTurnInput() })

    expect(fetchCalls.length).toBe(1)
    const steering = modelUserText(session)
    expect(steering.content.startsWith('用户插话（任务执行中发送，优先响应最新意图）：看这张图')).toBe(true)
    expect(steering.images).toEqual([{ path: IMAGE_PATH, mediaType: 'image/webp', fileName: 'a.webp' }])
    expect(wireUserMessages(fetchCalls[0]!)[0]!.content).toEqual([
      { type: 'text', text: steering.content },
      { type: 'image_url', image_url: { url: IMAGE_DATA_URL } },
    ])
    // 显示层是 steering 气泡，带附件
    expect(displayUserMessages(session)[0]).toMatchObject({ text: '看这张图', steered: true, attachments: [imageAttachment] })
  })
})

describe('会话轮次里的附件（非主角色，D5）', () => {
  it('本轮首批：要素管理员的模型视图不带图、不附参考文件清单，正文是裸文本', async () => {
    const session = createSession('element-manager')
    enqueue(session, 'next-turn', { text: '整理要素', attachments: [imageAttachment, fileAttachment] })

    await runChatDriver({ session, input: buildTurnInput() })

    const modelMessage = modelUserText(session)
    expect(modelMessage.images).toBeUndefined()
    expect(modelMessage.content).toBe('整理要素')
    expect(modelMessage.content).not.toContain('<attached-files>')

    // 线上请求：正文仍是字符串（OpenAI 兼容格式的无图形态）
    const wireUser = wireUserMessages(fetchCalls[0]!).find((message) => message.content === '整理要素')
    expect(wireUser).toBeDefined()
  })

  it('只有附件没写字：非主角色不换成引导句（没有附件可看）', async () => {
    const session = createSession('element-manager')
    enqueue(session, 'next-turn', { text: '', attachments: [imageAttachment] })

    await runChatDriver({ session, input: buildTurnInput() })

    expect(modelUserText(session).content).toBe('')
    expect(modelUserText(session).images).toBeUndefined()
  })

  it('查询循环中途的插话：交给查询循环之前先摘掉附件引用', async () => {
    const session = createSession('element-manager')
    enqueue(session, 'next-turn', { text: '整理要素' })
    fetchHandler = (index) => {
      if (index === 0) {
        enqueue(session, 'next-step', { text: '顺便看这张图', attachments: [imageAttachment, fileAttachment] })
        return toolCallSse('call-1', 'ReadFile', { path: 'elements/characters/主角.md' })
      }
      return textSse('完成')
    }

    await runChatDriver({ session, input: buildTurnInput() })

    expect(fetchCalls.length).toBe(2)
    const steering = modelUserMessages(session).find((message) => message.content.includes('顺便看这张图'))
    expect(steering?.images).toBeUndefined()
    expect(steering?.content).not.toContain('<attached-files>')
    expect(steering?.content).not.toContain('请查看我上传的附件')

    // 第二次请求里插话消息是纯字符串正文，没有图片段
    const wireSteering = wireUserMessages(fetchCalls[1]!).find(
      (message) => typeof message.content === 'string' && message.content.includes('顺便看这张图'),
    )
    expect(wireSteering).toBeDefined()
  })

  it('插话作为本轮首批：非主角色同样不带图', async () => {
    const session = createSession('element-manager')
    enqueue(session, 'next-step', { text: '看这张图', attachments: [imageAttachment] })

    await runChatDriver({ session, input: buildTurnInput() })

    expect(modelUserText(session).images).toBeUndefined()
    expect(modelUserText(session).content).not.toContain('请查看我上传的附件')
    expect(typeof wireUserMessages(fetchCalls[0]!)[0]!.content).toBe('string')
  })
})

describe('enqueueChatMessage / 排队消息', () => {
  it('排队消息快照附件引用，随消息进显示层', async () => {
    const session = createSession()
    enqueue(session, 'next-turn', { text: '第一条' })
    enqueue(session, 'next-turn', { text: '第二条', attachments: [imageAttachment] })

    await runChatDriver({ session, input: buildTurnInput() })

    const texts = displayUserMessages(session).map((message) => message.text)
    expect(texts).toEqual(['第一条', '第二条'])
    expect(displayUserMessages(session)[1]!.attachments).toEqual([imageAttachment])
  })
})
