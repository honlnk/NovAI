import { afterEach, describe, expect, it, vi } from 'vitest'

import { streamAgentCompletion } from '../../agent/llm'
import { imagePlaceholder } from '../../agent/attachments'
import type { AgentMessage } from '../../agent/messages'
import { splitUserImages, userTextWithPlaceholders } from './user-images'

/**
 * 用户消息里的图片在四种协议上的线格式（《图片与文件上传施工计划》§6.7 / 验收 A1）：
 * 有图 → 各协议的图片部分跟在正文之后；没带上数据的图 → 一行占位文字接在正文后面；
 * 无图消息 → 线格式与此前逐字节相同。全部经 streamAgentCompletion 走真实适配器，只 stub fetch 读请求体。
 */

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

const IMAGE_BASE64 = 'QUJD'
const IMAGE_DATA_URL = `data:image/webp;base64,${IMAGE_BASE64}`
const PLACEHOLDER = imagePlaceholder('a.webp')
const PLACEHOLDER_B = imagePlaceholder('b.png')

type ImageRef = { path: string; mediaType: string; fileName: string; dataUrl?: string }

const imageA: ImageRef = { path: '.novel/attachments/s1/a.webp', mediaType: 'image/webp', fileName: 'a.webp' }
const imageB: ImageRef = { path: '.novel/attachments/s1/b.png', mediaType: 'image/png', fileName: 'b.png' }

function user(content: string, images?: ImageRef[]): AgentMessage {
  return images ? { role: 'user', content, images } : { role: 'user', content }
}

function sseResponse(lines: string[], withDone: boolean): Response {
  const text = lines.map((line) => `data: ${line}\n\n`).join('') + (withDone ? 'data: [DONE]\n\n' : '')
  return new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

type ProtocolCase = {
  protocol: 'openai' | 'openai-responses' | 'anthropic' | 'gemini'
  baseUrl: string
  /** 一次正常收尾的最小流（各协议事件不同），请求体才是被测对象 */
  complete: () => Response
  /** 从请求体里取出用户轮：openai chat 与 anthropic 在 messages，responses 在 input，gemini 在 contents */
  userTurns: (body: Record<string, unknown>) => unknown[]
  /** 每种场景下用户轮应有的线格式 */
  wire: {
    withImage: unknown
    placeholder: unknown
    mixed: unknown
    plain: unknown
  }
}

const PLACEHOLDER_TEXT = `看看这张图\n\n${PLACEHOLDER}`

const cases: ProtocolCase[] = [
  {
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    complete: () => sseResponse([
      JSON.stringify({ choices: [{ delta: { content: '好的' }, finish_reason: 'stop' }] }),
    ], true),
    userTurns: (body) => (body.messages as Array<{ role: string }>).filter((message) => message.role === 'user'),
    wire: {
      withImage: {
        role: 'user',
        content: [
          { type: 'text', text: '看看这张图' },
          { type: 'image_url', image_url: { url: IMAGE_DATA_URL } },
        ],
      },
      placeholder: { role: 'user', content: PLACEHOLDER_TEXT },
      mixed: {
        role: 'user',
        content: [
          { type: 'text', text: `看看这张图\n\n${PLACEHOLDER_B}` },
          { type: 'image_url', image_url: { url: IMAGE_DATA_URL } },
        ],
      },
      plain: { role: 'user', content: '你好' },
    },
  },
  {
    protocol: 'openai-responses',
    baseUrl: 'https://api.openai.com/v1',
    complete: () => sseResponse([
      JSON.stringify({ type: 'response.output_text.delta', delta: '好的' }),
      JSON.stringify({
        type: 'response.completed',
        response: { status: 'completed', output: [] },
      }),
    ], true),
    userTurns: (body) => (body.input as Array<{ role?: string }>).filter((item) => item.role === 'user'),
    wire: {
      withImage: {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: '看看这张图' },
          { type: 'input_image', image_url: IMAGE_DATA_URL },
        ],
      },
      placeholder: { type: 'message', role: 'user', content: [{ type: 'input_text', text: PLACEHOLDER_TEXT }] },
      mixed: {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: `看看这张图\n\n${PLACEHOLDER_B}` },
          { type: 'input_image', image_url: IMAGE_DATA_URL },
        ],
      },
      plain: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '你好' }] },
    },
  },
  {
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    complete: () => sseResponse([
      JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }),
      JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '好的' } }),
      JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }),
      JSON.stringify({ type: 'message_stop' }),
    ], false),
    userTurns: (body) => (body.messages as Array<{ role: string }>).filter((message) => message.role === 'user'),
    wire: {
      withImage: {
        role: 'user',
        content: [
          { type: 'text', text: '看看这张图' },
          { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: IMAGE_BASE64 } },
        ],
      },
      placeholder: { role: 'user', content: [{ type: 'text', text: PLACEHOLDER_TEXT }] },
      mixed: {
        role: 'user',
        content: [
          { type: 'text', text: `看看这张图\n\n${PLACEHOLDER_B}` },
          { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: IMAGE_BASE64 } },
        ],
      },
      plain: { role: 'user', content: [{ type: 'text', text: '你好' }] },
    },
  },
  {
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    complete: () => sseResponse([
      JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: '好的' }] }, finishReason: 'STOP' }],
      }),
    ], false),
    userTurns: (body) => (body.contents as Array<{ role: string }>).filter((content) => content.role === 'user'),
    wire: {
      withImage: {
        role: 'user',
        parts: [
          { text: '看看这张图' },
          { inlineData: { mimeType: 'image/webp', data: IMAGE_BASE64 } },
        ],
      },
      placeholder: { role: 'user', parts: [{ text: PLACEHOLDER_TEXT }] },
      mixed: {
        role: 'user',
        parts: [
          { text: `看看这张图\n\n${PLACEHOLDER_B}` },
          { inlineData: { mimeType: 'image/webp', data: IMAGE_BASE64 } },
        ],
      },
      plain: { role: 'user', parts: [{ text: '你好' }] },
    },
  },
]

async function captureUserTurns(protocolCase: ProtocolCase, messages: AgentMessage[]) {
  const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(protocolCase.complete()))
  globalThis.fetch = fetchMock as unknown as typeof fetch

  const result = await streamAgentCompletion({
    protocol: protocolCase.protocol,
    baseUrl: protocolCase.baseUrl,
    apiKey: 'test-key',
    model: 'test-model',
    messages,
    tools: [],
  }, () => {})

  expect(result.content).toBe('好的')
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const init = fetchMock.mock.calls[0]![1] as { body: string }
  return protocolCase.userTurns(JSON.parse(init.body))
}

describe.each(cases)('$protocol：用户消息里的图片（§6.7 线格式）', (protocolCase) => {
  it('有图：图片部分跟在正文之后，地址是 base64 数据链接 / 内联数据', async () => {
    const turns = await captureUserTurns(protocolCase, [user('看看这张图', [{ ...imageA, dataUrl: IMAGE_DATA_URL }])])
    expect(turns).toEqual([protocolCase.wire.withImage])
  })

  it('占位：没带上数据的图换成一行占位文字，接在正文后面', async () => {
    const turns = await captureUserTurns(protocolCase, [user('看看这张图', [imageA])])
    expect(turns).toEqual([protocolCase.wire.placeholder])
    expect(PLACEHOLDER).toBe('[图片：a.webp（内容未随本次请求发送）]')
  })

  it('同一消息里有图有占位：占位文字进正文，带数据的图照常发送', async () => {
    const turns = await captureUserTurns(protocolCase, [
      user('看看这张图', [{ ...imageA, dataUrl: IMAGE_DATA_URL }, imageB]),
    ])
    expect(turns).toEqual([protocolCase.wire.mixed])
  })

  it('无图消息：线格式与此前逐字节相同', async () => {
    const turns = await captureUserTurns(protocolCase, [user('你好')])
    expect(turns).toEqual([protocolCase.wire.plain])
  })
})

describe('user-images 拆分模块', () => {
  it('splitUserImages：按有没有数据链接拆成 inline 与 placeholders，base64 去掉 data: 前缀', () => {
    const { inline, placeholders } = splitUserImages({
      role: 'user',
      content: '正文',
      images: [
        { ...imageA, dataUrl: IMAGE_DATA_URL },
        imageB,
        { ...imageB, dataUrl: 'data:image/png;base64,ZGVm' },
      ],
    })

    expect(inline).toEqual([
      { ref: { ...imageA, dataUrl: IMAGE_DATA_URL }, dataUrl: IMAGE_DATA_URL, base64: IMAGE_BASE64, mediaType: 'image/webp' },
      { ref: { ...imageB, dataUrl: 'data:image/png;base64,ZGVm' }, dataUrl: 'data:image/png;base64,ZGVm', base64: 'ZGVm', mediaType: 'image/png' },
    ])
    expect(placeholders).toEqual([PLACEHOLDER_B])
  })

  it('userTextWithPlaceholders：没有占位时原样返回正文；有占位时空一行接在后面', () => {
    const content = '正文'
    expect(userTextWithPlaceholders(content, [])).toBe(content)
    expect(userTextWithPlaceholders(content, [PLACEHOLDER, PLACEHOLDER_B])).toBe(`正文\n\n${PLACEHOLDER}\n${PLACEHOLDER_B}`)
  })
})
