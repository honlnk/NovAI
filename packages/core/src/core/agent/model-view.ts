import type { AgentAssistantMessage, AgentImageRef, AgentMessage, AgentToolResultMessage } from './messages'

/**
 * 模型视图（ModelView）：发给 LLM 的当前消息序列的唯一来源。
 *
 * 与显示层 ChatMessage[] 彻底分离：
 * - 显示层是全量 transcript（UI 展示 + 完整持久化），一字不动；
 * - 模型层是发给 LLM 的当前视图，支持「区间替换」压缩（compaction），
 *   会话 JSON 里持久化的是这个视图压缩后的样子，而不是全量历史。
 */
export type ModelView = {
  messages: AgentMessage[]
}

export function createModelView(messages: AgentMessage[] = []): ModelView {
  return { messages: [...messages] }
}

/**
 * 追加用户消息。images 为可选的图片引用（《图片与文件上传施工计划》§6.6）：只有真的
 * 带图时才落 images 字段——无图消息的对象形状与此前完全相同（线格式不变、旧会话零迁移）。
 */
export function appendUserMessage(view: ModelView, content: string, images?: AgentImageRef[]): void {
  view.messages = [
    ...view.messages,
    { role: 'user', content, ...(images && images.length > 0 ? { images } : {}) },
  ]
}

export function appendAssistantMessage(view: ModelView, message: AgentAssistantMessage): void {
  view.messages = [...view.messages, message]
}

export function appendToolResults(view: ModelView, results: AgentToolResultMessage[]): void {
  view.messages = [...view.messages, ...results]
}

/**
 * 把 [startIdx, endIdx]（含两端）的消息区间替换为一条摘要消息——上下文压缩的落地原语。
 * 区间非法时抛错：调用方（compaction）必须先算出合法区间，这里不做静默容错。
 */
export function replaceRangeWithSummary(
  view: ModelView,
  startIdx: number,
  endIdx: number,
  summaryMessage: AgentMessage,
): void {
  if (
    !Number.isInteger(startIdx)
    || !Number.isInteger(endIdx)
    || startIdx < 0
    || endIdx < startIdx
    || endIdx >= view.messages.length
  ) {
    throw new Error(`非法的压缩区间：[${startIdx}, ${endIdx}]（当前共 ${view.messages.length} 条消息）`)
  }

  view.messages = [
    ...view.messages.slice(0, startIdx),
    summaryMessage,
    ...view.messages.slice(endIdx + 1),
  ]
}

/**
 * 写入/刷新 system message。system message 恒在 index 0（query 循环只追加 assistant/tool，
 * 从不新增 system）：已是 system 则替换 content，否则（首轮空视图）插入头部。
 */
export function setSystemMessage(view: ModelView, content: string): void {
  if (view.messages[0]?.role === 'system') {
    view.messages = [{ ...view.messages[0], content }, ...view.messages.slice(1)]
    return
  }
  view.messages = [{ role: 'system', content }, ...view.messages]
}

/**
 * 在 system（index 0）之后插入一条消息。项目记忆/约束文档 reminder 的专用位置：
 * 紧跟 system、先于全部历史；压缩选区从 index 1 起，reminder 被吞后由 digest 机制重插。
 * 视图尚无 system（空视图）时直接作为首条插入，不塞入 undefined 占位。
 */
export function insertAfterSystem(view: ModelView, message: AgentMessage): void {
  if (!view.messages[0]) {
    view.messages = [message]
    return
  }
  view.messages = [view.messages[0], message, ...view.messages.slice(1)]
}

/**
 * 插到 system（index 0）之后连续 `<system-reminder>` 块的末尾（《技能包底层能力
 * 施工计划》决策 11）：引用层目录（如技能目录）排在宪法层与项目记忆 reminder 之后、
 * 先于全部历史。与 insertAfterSystem 并存：后者恒插第 1 位（后注入者在前），
 * 现有 reminder 的位置不动。空视图直接作为首条插入。
 */
export function insertAfterLeadingReminders(view: ModelView, message: AgentMessage): void {
  let index = view.messages[0]?.role === 'system' ? 1 : 0
  while (
    index < view.messages.length
    && view.messages[index]?.role === 'user'
    && view.messages[index]!.content.trimStart().startsWith('<system-reminder>')
  ) {
    index += 1
  }
  view.messages = [...view.messages.slice(0, index), message, ...view.messages.slice(index)]
}

/** 原地替换指定下标的消息（reminder 内容更新用，保持其余消息对象不变）。 */
export function replaceMessage(view: ModelView, index: number, message: AgentMessage): void {
  view.messages = view.messages.map((item, i) => (i === index ? message : item))
}

/** 产出最终发给模型的 messages 数组（防御性拷贝，调用方改动不影响视图）。 */
export function toRequestMessages(view: ModelView): AgentMessage[] {
  return [...view.messages]
}

/** 每条消息的结构开销（role/字段封装等），参照常见 token 估算惯例。 */
const MESSAGE_OVERHEAD_TOKENS = 4

/**
 * 每张图片固定按多少 token 计（D11）：各家算法不同，取中间量级；只用于压缩阈值判断，
 * 对 DeepSeek 偏保守（它单张图的 Token 有上限，官方文档写 1024）。
 */
export const IMAGE_TOKENS = 1200

/**
 * 估算整个视图发给模型时的 token 量。
 * 只用于压缩阈值判断，不需要精确——稳定、单调、量级正确即可。
 */
export function estimateTokens(view: ModelView): number {
  return estimateMessagesTokens(view.messages)
}

/** 估算任意消息序列的 token 量（压缩选区、收缩校验共用）。 */
export function estimateMessagesTokens(messages: AgentMessage[]): number {
  let total = 0

  for (const message of messages) {
    total += MESSAGE_OVERHEAD_TOKENS + estimateTextTokens(message.content)
    if (message.role === 'assistant' && message.toolCalls?.length) {
      total += estimateTextTokens(JSON.stringify(message.toolCalls))
    }
    // 用户消息里的图片按固定 token 计（D11），让压缩阈值对图片有感知——视图里只有引用，
    // 不带 base64，不能按字符串长度估
    if (message.role === 'user' && message.images?.length) {
      total += IMAGE_TOKENS * message.images.length
    }
  }

  return total
}

/** 上下文用量的来源分解（多模型接入计划 D15）：系统提示词 / 工具定义 / 消息历史（含工具结果）。 */
export type ModelUsageBreakdown = {
  systemTokens: number
  toolsTokens: number
  messagesTokens: number
}

/**
 * 按来源分解估算一次请求的 token 构成（§5.4 的估算口径、D15 的三分类图例数据）：
 * - 系统提示词 = 首条 system 消息 + 其后连续的 `<system-reminder>` 注入块（视图注入语境）；
 * - 工具定义 = 请求工具 schema 的 JSON 估算；
 * - 消息历史 = 其余消息（含工具结果与 toolCalls 结构开销）。
 * 只用于用量环的占比展示，与 estimateTokens 同精度级别。
 */
export function estimateUsageBreakdown(view: ModelView, toolSchemas: readonly unknown[]): ModelUsageBreakdown {
  let index = 0
  let systemTokens = 0
  if (view.messages[0]?.role === 'system') {
    systemTokens += MESSAGE_OVERHEAD_TOKENS + estimateTextTokens(view.messages[0].content)
    index = 1
  }
  while (
    index < view.messages.length
    && view.messages[index]!.role === 'user'
    && view.messages[index]!.content.trimStart().startsWith('<system-reminder>')
  ) {
    systemTokens += MESSAGE_OVERHEAD_TOKENS + estimateTextTokens(view.messages[index]!.content)
    index += 1
  }
  const toolsTokens = toolSchemas.length > 0 ? estimateTextTokens(JSON.stringify(toolSchemas)) : 0
  const messagesTokens = estimateMessagesTokens(view.messages.slice(index))
  return { systemTokens, toolsTokens, messagesTokens }
}

/**
 * 文本 token 启发式：CJK 字符按 1 token 计，其余按 ceil(len / 4)。
 *
 * dsh 的 chars/4 对中文正文的低估约 4 倍（4000 字章节实际约 4000 token），
 * 小说场景的上下文几乎全是中文，必须分治，否则压缩阈值会偏离预期数倍。
 */
export function estimateTextTokens(text: string): number {
  let cjk = 0
  let rest = 0

  for (const char of text) {
    if (CJK_CHAR_PATTERN.test(char)) {
      cjk += 1
    } else {
      rest += 1
    }
  }

  return cjk + Math.ceil(rest / 4)
}

// CJK 统一表意文字（含扩展 A 与兼容区）、CJK 符号标点（。、「」等）、日文假名、韩文音节、全角标点
const CJK_CHAR_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\u3040-\u30ff\uac00-\ud7af\uff01-\uff60\uffe0-\uffe6]/
