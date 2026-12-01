import type { ModelUsage } from '../../types/ai'
import type { FileChange } from '../tools/types'

export type AgentToolName =
  | 'ReadFile'
  | 'EditFile'
  | 'CreateFile'
  | 'RenameFile'
  | 'DeleteFile'
  | 'ListDirectory'
  | 'FindFiles'
  | 'SearchFiles'
  | 'RagSearch'
  | 'LoadElements'
  | 'LoadSkill'
  | 'ListPlans'
  | 'ReadPlan'
  | 'CreatePlan'
  | 'UpdatePlan'
  | 'DeletePlan'
  | 'ListForeshadowing'
  | 'ReadForeshadowing'
  | 'ReadForeshadowingForPlanning'
  | 'CreateForeshadowing'
  | 'UpdateForeshadowing'
  | 'DeleteForeshadowing'
  | 'ForeshadowingCheck'
  | 'ForeshadowingSync'
  | 'RhythmList'
  | 'RhythmRead'
  | 'RhythmCreate'
  | 'RhythmUpdate'
  | 'RhythmDelete'
  | 'RhythmCheck'
  | 'RhythmSync'
  | 'RhythmCurve'
  | 'RelationList'
  | 'RelationRead'
  | 'RelationCreate'
  | 'RelationUpdate'
  | 'RelationDelete'
  | 'RelationQuery'
  | 'RelationCheck'
  | 'TimelineList'
  | 'TimelineRead'
  | 'TimelineCreatePoint'
  | 'TimelineCreateSpan'
  | 'TimelineUpdate'
  | 'TimelineDelete'
  | 'GetFileChangeHistory'
  | 'WebSearch'
  | 'WebFetch'
  | 'KnowledgeLookup'
  | 'DelegateToElementManager'
  | 'AskUserQuestion'

export type AgentToolCall = {
  id: string
  name: AgentToolName
  input: Record<string, unknown>
  /**
   * gemini 函数调用的思考签名（thoughtSignature）：Gemini 2.5 思考模型在
   * functionCall part 上携带，后续请求必须原样回传，否则 API 校验拒绝。
   * 协议内部字段，随 assistant 消息持久化，不进 UI、不进工具 schema。
   */
  thoughtSignature?: string
}

export type AgentSystemMessage = {
  role: 'system'
  content: string
}

/**
 * 模型视图里用户消息的图片引用（《图片与文件上传施工计划》§6.6）：视图与会话文件里
 * 只存路径、类型与文件名；数据链接（dataUrl）只在请求装配时临时带到请求消息的拷贝上，
 * 不落盘。没带上数据的图片（压缩请求、文件读不到、模型不支持、超出预算）由协议层
 * 统一换成一行占位文字（D3）。
 */
export type AgentImageRef = {
  path: string
  mediaType: string
  fileName: string
  /** 请求装配时临时附上的 base64 数据链接；模型视图里的引用不带此字段 */
  dataUrl?: string
}

export type AgentUserMessage = {
  role: 'user'
  content: string
  /** 用户消息随附的图片引用；无图的消息与旧会话无此字段（线格式与此前逐字节相同） */
  images?: AgentImageRef[]
}

export type AgentAssistantMessage = {
  role: 'assistant'
  content: string
  /**
   * 模型思考流（DeepSeek reasoning_content / anthropic thinking / gemini thought）。
   * 持久化供 UI 展示，并按协议要求随历史回传（DeepSeek 思考模式工具轮硬要求
   * reasoning_content；anthropic 回传 thinking block）——不产思考的模型天然缺省。
   */
  reasoning?: string
  /**
   * anthropic 思考块签名（thinking block 的 signature）：真 Anthropic 思考模式
   * 工具轮强制验签回传；DeepSeek anthropic 端点不校验但回传亦安全。
   */
  thinkingSignature?: string
  toolCalls?: AgentToolCall[]
}

export type AgentToolResultMessage = {
  role: 'tool'
  toolCallId: string
  name: AgentToolName
  content: string
  /**
   * 写工具成功执行后携带的结构化文件变更。
   * 只读工具或失败的工具不携带（undefined）。
   * service 层据此推导 changedFiles，不再依赖 content 文本反推。
   */
  fileChange?: FileChange
}

export type AgentMessage =
  | AgentSystemMessage
  | AgentUserMessage
  | AgentAssistantMessage
  | AgentToolResultMessage

export type AgentToolSchema = {
  type: 'function'
  function: {
    name: AgentToolName
    description: string
    parameters: {
      type: 'object'
      properties: Record<string, unknown>
      required?: string[]
      additionalProperties: boolean
    }
  }
}

export type AgentAssistantResponse = {
  content: string
  /** 思考流全文（存在时随 assistant 消息持久化，见 AgentAssistantMessage.reasoning）。 */
  reasoning?: string
  /** anthropic 思考块签名，随 assistant 消息持久化用于回传（见 AgentAssistantMessage.thinkingSignature）。 */
  thinkingSignature?: string
  toolCalls: AgentToolCall[]
  finishReason?: string
  /** 服务商上报的本次调用用量（多模型接入计划 §5.4）；解析不到时缺省，上层回退字符估算。 */
  usage?: ModelUsage
  diagnostics?: AgentLlmDiagnostics
}

export type AgentLlmDiagnostics = {
  responseMode: 'stream' | 'non_streaming' | 'non_streaming_fallback'
  chunkCount: number
  dataLineCount: number
  parseErrorCount: number
  toolCallDeltaCount: number
  pendingToolCallCount: number
  finalizedToolCallCount: number
  droppedToolCallCount: number
  droppedToolCalls: Array<{
    index: number
    hasId: boolean
    hasName: boolean
    argumentsLength: number
    argumentsParseable: boolean
  }>
  fallback?: {
    from: 'stream'
    to: 'non_streaming'
    reason: string
    succeeded: boolean
    originalToolCallCount: number
    originalDroppedToolCallCount: number
    errorMessage?: string
  }
}

export function createAgentId(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}
