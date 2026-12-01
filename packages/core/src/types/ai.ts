export type ModelKind = 'llm' | 'embedding'

/**
 * 模型服务的 API 协议。
 *
 * OpenAI 有两套协议：`openai`（Chat Completions，`/chat/completions`）与
 * `openai-responses`（Responses API，`/responses`，o 系列 / gpt-5 系列主推）。
 *
 * 四种协议的生成链路（Agent Loop / 流式 tool_calls / 思考流）均已接入
 * （core/llm/protocol/ 适配器按协议分发）；anthropic / gemini 真机待 key 复核。
 */
export type ModelProtocol = 'openai' | 'openai-responses' | 'anthropic' | 'gemini'

/**
 * 思考强度档位（配置层四档，输入框选择器与 config.llm.reasoningEffort 共用）。
 *
 * - `off`：关闭思考（配置缺省也按它解析——默认关闭，2026-09-24 拍板，对齐 dsh 无「默认」档的形态）；
 * - `low` / `high` / `max`：三档强度（DeepSeek 全集；其他协议的 wire 映射与降级见各适配器）。
 *
 * 曾有的 `default` 档（不传参数、provider 自决）已移除：dsh 的 DeepSeek 单适配兜底 high、
 * 多供应商 pi-ai 适配兜底省略，两者都依赖模型能力表；NovAI 无能力表，跨协议兜底 off 最稳。
 */
export type ReasoningEffort = 'off' | 'low' | 'high' | 'max'

/**
 * 服务商上报的单次调用用量（多模型接入计划 §5.4）。已用 Token = 输入 + 输出；
 * 缓存命中仅在服务端上报时存在（输入的子集）。
 */
export type ModelUsage = {
  inputTokens: number
  outputTokens: number
  cachedTokens?: number
}

export type ModelConnectionInput = {
  baseUrl: string
  apiKey: string
  model?: string
  protocol?: ModelProtocol
  kind: ModelKind
}

export type ModelConnectionResult = {
  ok: boolean
  message: string
}

export type LlmStreamEvent =
  | { type: 'start' }
  | { type: 'delta'; text: string }
  | { type: 'finish'; text: string }
  | { type: 'error'; message: string }

export type LlmStreamInput = {
  baseUrl: string
  apiKey: string
  model: string
  /** API 协议，缺省 openai；随生成链路分发到对应适配器。 */
  protocol?: ModelProtocol
  systemPrompt?: string
  instruction: string
  /**
   * 目录模型选择（多模型接入计划 §5.2）：传入时辅助请求按第一档 + 模型上限装配映射；
   * 缺省时映射退化为恒空补丁（裸连接行为，最大输出不写请求字段）。
   */
  selection?: import('../core/agent/model-selection').ResolvedModelSelection
  maxTokens?: number
}
