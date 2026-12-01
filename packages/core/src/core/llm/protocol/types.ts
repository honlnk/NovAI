import type { ModelProtocol, ModelUsage } from '../../../types/ai'
import type { AgentAssistantResponse, AgentMessage, AgentToolSchema } from '../../agent/messages'
import type { ModelRequestOptions } from '../../agent/model-selection'

/**
 * 协议适配层的统一请求输入：中立消息词汇 + 协议无关参数。
 *
 * 各适配器负责把 AgentMessage 翻译成自家线格式（含 system/tool 消息的协议特有形态），
 * 并把线上的流式事件翻译回 ProtocolLlmEvent。历史消息里的 reasoning（思考流）
 * 除持久化展示外，还按协议要求随历史回传（DeepSeek 工具轮硬要求 reasoning_content、
 * anthropic 回传 thinking block）——不产思考的模型天然缺省。
 */
export type ProtocolLlmInput = {
  baseUrl: string
  apiKey: string
  model: string
  messages: AgentMessage[]
  tools: AgentToolSchema[]
  /**
   * 目录驱动的请求选项（多模型接入计划 §5.2）：两个映射表达式按模型编译一次，
   * 每个请求绑定本轮档位与最大输出。适配器构造基础请求体（模型/流式/消息/工具）后
   * 求值两个补丁并入，不再写入思考字段与最大输出。缺省不写任何补丁
   * （仅测试与无目录身份的裸调用用；生产调用链一律显式传入）。
   */
  options?: ModelRequestOptions
  /** 外部停止信号（用户点击停止）。 */
  signal?: AbortSignal
}


/**
 * 协议中立的事件词汇。delta 为用户可见正文，reasoning-delta 为模型思考流
 * （DeepSeek reasoning_content / anthropic thinking / gemini thought）。
 */
export type ProtocolLlmEvent =
  | { type: 'start' }
  | { type: 'delta'; text: string }
  | { type: 'reasoning-delta'; text: string }
  | { type: 'finish'; response: AgentAssistantResponse }
  | { type: 'error'; message: string }



/**
 * 一次模型调用的协议适配器。
 *
 * 契约（对齐 agent/llm.ts 既有语义，全部适配器一致遵守）：
 * - finishReason 归一为 'stop' | 'tool_calls' | 'length'，wire 原文进 diagnostics；
 * - 用户主动停止（input.signal abort）抛 AgentAbortedError，partialContent 只含正文；
 * - 请求失败先发 error 事件再抛错，两者消息一致；
 * - 流式空闲 90 秒超时（openai 适配器另带非流式 fallback，其余协议首版没有）。
 */
export type ProtocolAdapter = {
  readonly protocol: ModelProtocol
  stream(input: ProtocolLlmInput, onEvent: (event: ProtocolLlmEvent) => void): Promise<AgentAssistantResponse>
}

/** options 缺省（测试/裸调用）时映射退化为恒空补丁。 */
export function resolveRequestOptions(input: ProtocolLlmInput): ModelRequestOptions {
  return input.options ?? { applyOptionMaps: (body) => body, reasoningLevel: '', maxOutputTokens: 0 }
}

/** 用户主动停止运行时抛出的错误，用于区分超时与 fallback。 */
export class AgentAbortedError extends Error {
  readonly aborted = true
  readonly partialContent: string

  constructor(partialContent: string) {
    super('Agent 已被用户停止')
    this.name = 'AgentAbortedError'
    this.partialContent = partialContent
  }
}
