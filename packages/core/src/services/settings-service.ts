import { testCompletionConnection } from '../core/ai/completion-client'
import { filterModelsByPurpose, listAvailableModels } from '../core/ai/models-client'
import { resolveDashScopeBuiltinModels } from '../core/ai/dashscope-models'

export type { DashScopeModelDoc } from '../core/ai/dashscope-models'
export {
  DASHSCOPE_EMBEDDING_MODELS,
  DASHSCOPE_RERANK_MODELS,
} from '../core/ai/dashscope-models'
import { testRerankConnection } from '../core/ai/rerank-client'
import { testEmbeddingConnection } from '../core/embedding/client'
import { resolveSearchProvider } from '../core/web/search-provider'
import {
  readProjectConfig,
  writeProjectConfig,
} from '../core/fs/project-fs'
import { testLlmConnection } from '../core/llm/client'

import type { ProjectConfig } from '../types/project'
import {
  requireRuntimeProject,
  setRuntimeProject,
} from './project-runtime'
import { toProjectConfigView } from './mappers'
import type {
  CompletionConfigView,
  ConnectionTestResultView,
  EmbeddingConfigView,
  ListModelsInputView,
  ListModelsResultView,
  LlmConfigView,
  ModelListPurposeView,
  ProjectConfigPatch,
  ProjectConfigView,
  RerankConfigView,
  SearchConfigView,
} from './types'

export async function getConfig(projectId: string): Promise<ProjectConfigView> {
  const project = requireRuntimeProject(projectId)
  return toProjectConfigView(await readProjectConfig(project.fs))
}

export async function updateConfig(
  projectId: string,
  patch: ProjectConfigPatch,
): Promise<ProjectConfigView> {
  const project = requireRuntimeProject(projectId)
  const currentConfig = await readProjectConfig(project.fs)
  // 补丁翻译（仅施工期兼容层）：patch.llm → models 结构变更；patch.elementManager.llm →
  // elementManager.model 引用（§7 同款匹配）。翻译以 currentConfig 的 models 为底稿。
  const models = patch.models !== undefined
    ? structuredReplaceModels(patch.models)
    : applyLegacyLlmPatch(currentConfig.models, patch.llm)
  const elementManagerModels = patch.elementManager !== undefined
    ? translateElementManagerPatch(currentConfig, patch.elementManager)
    : (currentConfig.elementManager ?? undefined)

  const nextConfig: ProjectConfig = {
    ...currentConfig,
    project: {
      ...currentConfig.project,
      ...patch.project,
    },
    models,
    embedding: {
      ...currentConfig.embedding,
      ...patch.embedding,
    },
    rerank: {
      ...currentConfig.rerank,
      ...patch.rerank,
    },
    completion: {
      ...currentConfig.completion,
      ...patch.completion,
    },
    search: {
      ...currentConfig.search,
      ...patch.search,
    },
    // 要素管理员块整组替换语义：patch 带 elementManager 键即替换（两项覆盖都空 → 删除块回退全继承）；
    // 不带键保持现状。与其他组的浅合并不同，见 ProjectConfigPatch 注释。
    // 带 model 或旧 llm 补丁时写翻译后的引用块；都没有（显式清空）→ undefined 回退全继承。
    elementManager: elementManagerModels,
    // 要素整理提醒块（入口重构 W3）：浅合并（同 settings 组），template 空串经 normalize 落盘时剔除
    elementReminder: {
      ...currentConfig.elementReminder,
      ...patch.elementReminder,
    },
    settings: {
      ...currentConfig.settings,
      // conversationTokenLimit（v1 阈值）退役：补丁里的残留值直接丢弃，不写回
      ...stripLegacySettings(patch.settings),
    },
  }

  const savedConfig = await writeProjectConfig(project.fs, nextConfig)

  setRuntimeProject({
    ...project,
    name: savedConfig.project.name || project.rootName,
    config: savedConfig,
  })

  return toProjectConfigView(savedConfig)
}

// ---------- 补丁翻译（仅施工期兼容层，W2/W3 删除） ----------

function structuredReplaceModels(models: ProjectConfig['models']): ProjectConfig['models'] {
  return {
    providers: models.providers.map((provider) => ({
      ...provider,
      api: { ...provider.api },
      models: provider.models.map((entry) => ({
        ...entry,
        config: { ...entry.config },
      })),
    })),
    selection: models.selection ? { ...models.selection } : null,
  }
}

/**
 * 旧 llm 补丁翻译：reasoningEffort → selection.reasoningLevel；连接信息写到 selection
 * 指向的供应商（改地址/协议/Key/模型名）。没有供应商时按旧表单语义建自定义供应商 + selection
 * （旧「LLM 配置」面板在 W2 删除前的过渡行为）。
 */
function applyLegacyLlmPatch(
  models: ProjectConfig['models'],
  llmPatch: Partial<ProjectConfigView['llm']> | undefined,
): ProjectConfig['models'] {
  const next = structuredReplaceModels(models)
  if (!llmPatch) {
    return next
  }
  const selection = next.selection
  const provider = selection
    ? next.providers.find((candidate) => candidate.providerId === selection.providerId)
    : undefined
  if (provider && selection) {
    if (llmPatch.baseUrl !== undefined) provider.api.baseUrl = llmPatch.baseUrl
    if (llmPatch.apiKey !== undefined) provider.apiKey = llmPatch.apiKey
    if (llmPatch.protocol !== undefined) provider.api.type = llmPatch.protocol
    if (llmPatch.model !== undefined && llmPatch.model !== selection.modelId) {
      // 模型改名：保留该条目的手动配置，仅换 modelId
      const entry = provider.models.find((candidate) => candidate.modelId === selection.modelId)
      if (entry) {
        entry.modelId = llmPatch.model
      }
      selection.modelId = llmPatch.model
    }
    if (llmPatch.reasoningEffort !== undefined) {
      const level = legacyEffortToReasoningLevel(llmPatch.reasoningEffort)
      if (level) {
        selection.reasoningLevel = level
      } else {
        delete selection.reasoningLevel
      }
    }
    return next
  }
  // 无供应商：整组字段齐了才建（旧面板保存时五项都在视图里， Partial 只带变化键）
  if (llmPatch.baseUrl && llmPatch.model && llmPatch.protocol) {
    const newProvider = {
      providerId: 'custom-provider',
      name: '自定义供应商',
      enabled: true,
      api: { type: llmPatch.protocol, baseUrl: llmPatch.baseUrl },
      apiKey: llmPatch.apiKey ?? '',
      models: [{ modelId: llmPatch.model, enabled: true, useRecommendedConfig: true, config: {} }],
    }
    next.providers.push(newProvider)
    next.selection = {
      providerId: newProvider.providerId,
      modelId: llmPatch.model,
      ...(llmPatch.reasoningEffort !== undefined && legacyEffortToReasoningLevel(llmPatch.reasoningEffort)
        ? { reasoningLevel: legacyEffortToReasoningLevel(llmPatch.reasoningEffort) }
        : {}),
    }
  }
  return next
}

/** 旧 elementManager.llm 补丁 → elementManager.model 引用（§7 同款匹配；都缺时按整组替换删块）。 */
function translateElementManagerPatch(
  current: ProjectConfig,
  patch: NonNullable<ProjectConfigPatch['elementManager']>,
): ProjectConfig['elementManager'] | undefined {
  const permissionPreset = patch.permissionPreset
  let model = patch.model
    ? { ...patch.model }
    : (current.elementManager?.model ? { ...current.elementManager.model } : undefined)
  if (patch.llm) {
    const llmPatch = patch.llm
    const models = applyLegacyLlmPatch(current.models, llmPatch)
    // applyLegacyLlmPatch 可能已把 selection 指到新建/更新的供应商——引用同一供应商与模型
    const selection = models.selection
    if (selection) {
      model = {
        providerId: selection.providerId,
        modelId: selection.modelId,
        ...(llmPatch.reasoningEffort !== undefined && legacyEffortToReasoningLevel(llmPatch.reasoningEffort)
          ? { reasoningLevel: legacyEffortToReasoningLevel(llmPatch.reasoningEffort) }
          : {}),
      }
    }
  }
  if (!model && !permissionPreset) {
    return undefined
  }
  return {
    ...(model ? { model } : {}),
    ...(permissionPreset ? { permissionPreset } : {}),
  }
}

function stripLegacySettings(
  settings: Partial<ProjectConfig['settings']> | undefined,
): Partial<ProjectConfig['settings']> | undefined {
  if (!settings) return settings
  const { conversationTokenLimit: _dropped, ...rest } = settings as Partial<ProjectConfig['settings']> & {
    conversationTokenLimit?: unknown
  }
  void _dropped
  return rest
}

function legacyEffortToReasoningLevel(effort: 'off' | 'low' | 'high' | 'max'): string | undefined {
  if (effort === 'off') return 'disabled'
  if (effort === 'low' || effort === 'high' || effort === 'max') return effort
  return undefined
}

export async function testLlm(config: LlmConfigView): Promise<ConnectionTestResultView> {
  return testLlmConnection({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
    protocol: config.protocol,
  })
}

export async function testEmbedding(
  config: EmbeddingConfigView,
): Promise<ConnectionTestResultView> {
  return testEmbeddingConnection({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
  })
}

export async function testRerank(
  config: Pick<RerankConfigView, 'baseUrl' | 'apiKey' | 'model'>,
): Promise<ConnectionTestResultView> {
  return testRerankConnection({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
  })
}

export async function testCompletion(
  config: Pick<CompletionConfigView, 'baseUrl' | 'apiKey' | 'model'>,
): Promise<ConnectionTestResultView> {
  return testCompletionConnection({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
  })
}

/**
 * 联网搜索「测试连接」：按当前表单配置解析 provider 并发一次真实搜索。
 * 四档通用（托管档测绿灯连通性；第三方档验证 Key 与地址）。
 */
export async function testSearch(
  config: SearchConfigView & { webClientId?: string },
): Promise<ConnectionTestResultView> {
  try {
    const provider = resolveSearchProvider(config)
    const outcome = await provider.search('连接测试')
    const sourceCount = outcome.sources.length
    return {
      ok: true,
      message: sourceCount > 0
        ? `连接成功，返回 ${sourceCount} 条结果。`
        : '连接成功（该查询无结果，属正常现象）。',
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : '连接失败',
    }
  }
}

/**
 * 拉取模型服务的可用模型列表（用于设置页「获取列表」下拉）。
 * 直接使用表单当前填写的信息，不要求配置已保存。
 * 指定 purpose 时同时返回按用途过滤后的子集，调用方可两者切换展示。
 *
 * 百炼（DashScope）的 embedding / rerank 模型不走 API 拉取——百炼列表接口
 * 不返回这两类模型——直接使用内置清单（见 dashscope-models.ts）。
 */
export async function listModels(
  input: ListModelsInputView & { purpose?: ModelListPurposeView },
): Promise<ListModelsResultView> {
  const builtinModels = resolveDashScopeBuiltinModels(input.baseUrl, input.purpose ?? 'llm')

  if (builtinModels) {
    return { models: builtinModels, filtered: builtinModels, source: 'builtin' }
  }

  const { models } = await listAvailableModels({
    baseUrl: input.baseUrl,
    apiKey: input.apiKey,
    protocol: input.protocol,
  })

  return {
    models,
    filtered: input.purpose ? filterModelsByPurpose(models, input.purpose) : models,
    source: 'api',
  }
}
