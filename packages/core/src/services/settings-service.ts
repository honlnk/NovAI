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
import { compileModelOptionMap } from '../core/model-catalog/option-map'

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
  LlmConnectionTestInput,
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
  // models 整组替换语义：带键即整体落盘（结构化克隆防外部引用）；不带键保持现状。
  // 旧 llm 补丁通道已随 W2「模型」页签上线移除。
  const models = patch.models !== undefined
    ? structuredReplaceModels(patch.models)
    : structuredReplaceModels(currentConfig.models)
  const elementManager = patch.elementManager !== undefined
    ? normalizeElementManagerPatch(patch.elementManager)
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
    elementManager,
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

// ---------- 补丁结构化（仅克隆与空块判断，不翻译字段） ----------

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
 * 要素管理员补丁按整组替换语义规整：两项覆盖都空 → undefined（写盘删除块、回退全继承）。
 * 残缺的 model 引用（缺 providerId/modelId）不拦截——写盘时的 normalize 会整组剔除。
 */
function normalizeElementManagerPatch(
  patch: NonNullable<ProjectConfigPatch['elementManager']>,
): ProjectConfig['elementManager'] | undefined {
  const model = patch.model
  if (!model && !patch.permissionPreset) {
    return undefined
  }
  return {
    ...(model ? { model: { ...model } } : {}),
    ...(patch.permissionPreset ? { permissionPreset: patch.permissionPreset } : {}),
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

export async function testLlm(config: LlmConnectionTestInput): Promise<ConnectionTestResultView> {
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

/**
 * 校验模型配置弹窗的映射表达式（D12 校验文案「推理参数映射无效」）：与请求装配走
 * 同一个编译器（option-map），可编译且结果必须为对象才算有效；失败带出编译器的人话原因。
 */
export function validateModelOptionMap(
  source: string,
  optionName: 'reasoningLevel' | 'maxOutputTokens',
): { ok: true } | { ok: false; message: string } {
  try {
    compileModelOptionMap(source, optionName)
    return { ok: true }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '表达式无效' }
  }
}
