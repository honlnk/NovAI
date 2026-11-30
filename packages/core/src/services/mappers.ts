import type { ProjectConfig, ProjectFileContent, ProjectSnapshot, TreeNode } from '../types/project'
import type {
  FileContentView,
  ProjectConfigView,
  ProjectFileNodeView,
  ProjectView,
} from './types'
import { resolveProviderModelEffectiveConfig } from '../core/agent/model-selection'
import { reasoningLevelToLegacyEffort } from '../core/agent/model-selection'
import type { ProviderConfig, ProviderModelEntry } from '../types/project'
import type { ModelConfigData } from '../core/model-catalog/types'

export function toProjectView(
  project: ProjectSnapshot,
  options?: {
    activeFilePath?: string
  },
): ProjectView {
  return {
    id: project.id,
    name: project.name,
    rootName: project.rootName,
    files: toProjectFileNodeViews(project.tree),
    config: toProjectConfigView(project.config),
    activeFilePath: options?.activeFilePath,
  }
}

export function toProjectConfigView(config: ProjectConfig): ProjectConfigView {
  const providers = config.models.providers.map((provider) => toProviderView(provider))
  return {
    version: config.version,
    project: { ...config.project },
    models: {
      providers,
      selection: config.models.selection ? { ...config.models.selection } : null,
    },
    // 旧 llm 视图（仅施工期存在，W3 删除）：由 selection 派生，旧界面继续可用
    llm: deriveLlmProjection(config),
    embedding: { ...config.embedding },
    rerank: { ...config.rerank },
    completion: { ...config.completion },
    search: { ...config.search },
    // 可选覆盖块：有则浅拷贝透传 + 旧 llm 投影，无则不带键（设置页据此显示继承态）
    ...(config.elementManager
      ? {
          elementManager: {
            ...config.elementManager,
            ...(deriveElementManagerLlmProjection(config) ? { llm: deriveElementManagerLlmProjection(config) } : {}),
          },
        }
      : {}),
    ...(config.elementReminder ? { elementReminder: { ...config.elementReminder } } : {}),
    settings: { ...config.settings },
  }
}

function toProviderView(provider: ProviderConfig): ProjectConfigView['models']['providers'][number] {
  return {
    ...provider,
    api: { ...provider.api },
    models: provider.models.map((entry) => {
      const effectiveConfig = resolveProviderModelEffectiveConfig(provider, entry)
      return {
        ...entry,
        config: { ...entry.config },
        effectiveConfig,
        issues: collectModelIssues(provider, entry, effectiveConfig),
      }
    }),
  }
}

/** 模型完整性问题：选不出档位表或映射时给出可执行的提示（轻量版，交给模型配置弹窗展示）。 */
function collectModelIssues(
  provider: ProviderConfig,
  entry: ProviderModelEntry,
  effective: ModelConfigData,
): ProjectConfigView['models']['providers'][number]['models'][number]['issues'] {
  const issues: ProjectConfigView['models']['providers'][number]['models'][number]['issues'] = []
  if (!effective.optionSpecs?.reasoningLevel?.values?.length) {
    issues.push({
      code: 'required-field-missing',
      path: ['optionSpecs', 'reasoningLevel', 'values'],
      message: '推理档位列表为空',
    })
  }
  if (!effective.optionSpecs?.reasoningLevel?.map) {
    issues.push({
      code: 'required-field-missing',
      path: ['optionSpecs', 'reasoningLevel', 'map'],
      message: '推理参数映射缺失',
    })
  }
  if (effective.optionSpecs?.maxOutputTokens?.max === undefined) {
    issues.push({
      code: 'required-field-missing',
      path: ['optionSpecs', 'maxOutputTokens', 'max'],
      message: '最大输出上限缺失',
    })
  }
  if (!effective.optionSpecs?.maxOutputTokens?.map) {
    issues.push({
      code: 'required-field-missing',
      path: ['optionSpecs', 'maxOutputTokens', 'map'],
      message: '最大输出映射缺失',
    })
  }
  if (effective.properties?.contextWindow === undefined) {
    issues.push({
      code: 'required-field-missing',
      path: ['properties', 'contextWindow'],
      message: '上下文窗口缺失',
    })
  }
  void provider
  return issues
}

/**
 * 旧 llm 兼容投影（仅施工期存在，W3 删除）：selection → 供应商 + 模型 → 裸连接五项。
 * 没有可用选择时返回与旧出厂默认一致的空值形态。
 */
function deriveLlmProjection(config: ProjectConfig): ProjectConfigView['llm'] {
  const selection = config.models.selection
  const provider = selection
    ? config.models.providers.find((candidate) => candidate.providerId === selection.providerId)
    : undefined
  if (!selection || !provider) {
    return { baseUrl: '', apiKey: '', model: '', protocol: 'openai' }
  }
  return {
    baseUrl: provider.api.baseUrl,
    apiKey: provider.apiKey,
    model: selection.modelId,
    protocol: provider.api.type,
    reasoningEffort: selection.reasoningLevel
      ? reasoningLevelToLegacyEffort(selection.reasoningLevel)
      : undefined,
  }
}

/** 要素管理员旧 llm 投影的类型：裸连接五项（与旧 elementManager.llm 同形）。 */
type ElementManagerLlmProjection = {
  baseUrl: string
  apiKey: string
  model: string
  protocol: 'openai' | 'openai-responses' | 'anthropic' | 'gemini'
  reasoningEffort?: 'off' | 'low' | 'high' | 'max'
}

/** 要素管理员旧 llm 投影：model 引用 → 裸连接五项；无引用或缺引用对象时 undefined。 */
function deriveElementManagerLlmProjection(config: ProjectConfig): ElementManagerLlmProjection | undefined {
  const model = config.elementManager?.model
  if (!model) {
    return undefined
  }
  const provider = config.models.providers.find((candidate) => candidate.providerId === model.providerId)
  if (!provider) {
    return undefined
  }
  return {
    baseUrl: provider.api.baseUrl,
    apiKey: provider.apiKey,
    model: model.modelId,
    protocol: provider.api.type,
    reasoningEffort: model.reasoningLevel
      ? reasoningLevelToLegacyEffort(model.reasoningLevel)
      : undefined,
  }
}

export function toProjectFileNodeViews(nodes: TreeNode[]): ProjectFileNodeView[] {
  return nodes.map((node) => ({
    name: node.name,
    path: node.path,
    kind: node.kind,
    children: node.children ? toProjectFileNodeViews(node.children) : undefined,
  }))
}

export function toFileContentView(file: ProjectFileContent): FileContentView {
  return {
    path: file.path,
    name: file.name,
    format: file.format,
    content: file.content,
    updatedAt: file.updatedAt,
  }
}
