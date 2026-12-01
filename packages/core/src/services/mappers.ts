import type { ProjectConfig, ProjectFileContent, ProjectSnapshot, TreeNode } from '../types/project'
import type {
  FileContentView,
  ProjectConfigView,
  ProjectFileNodeView,
  ProjectView,
} from './types'
import { resolveProviderModelEffectiveConfig } from '../core/agent/model-selection'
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
    embedding: { ...config.embedding },
    rerank: { ...config.rerank },
    completion: { ...config.completion },
    search: { ...config.search },
    // 可选覆盖块：有则浅拷贝透传，无则不带键（设置页据此显示继承态）
    ...(config.elementManager ? { elementManager: { ...config.elementManager } } : {}),
    ...(config.elementReminder ? { elementReminder: { ...config.elementReminder } } : {}),
    settings: { ...config.settings },
  }
}

function toProviderView(provider: ProviderConfig): ProjectConfigView['models']['providers'][number] {
  return {
    ...provider,
    api: { ...provider.api },
    models: provider.models.map((entry) => resolveProviderModelEntryView(provider, entry)),
  }
}

/**
 * 单个模型条目的视图解析（设置页「模型」页签在编辑会话中对工作副本逐模型调用，
 * 与加载时的 toProviderView 同一条链路）：生效配置 + 完整性问题。
 */
export function resolveProviderModelEntryView(
  provider: ProviderConfig,
  entry: ProviderModelEntry,
): ProjectConfigView['models']['providers'][number]['models'][number] {
  const effectiveConfig = resolveProviderModelEffectiveConfig(provider, entry)
  return {
    ...entry,
    config: { ...entry.config },
    effectiveConfig,
    issues: collectModelIssues(provider, entry, effectiveConfig),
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
 * 旧 llm 兼容投影已随多模型接入 W3 删除：旧四档选择器、`config.llm` 读取面与
 * 「LLM 配置」页签全部退役，模型接入统一走 models.selection 与设置页「模型」页签。
 */

/** 要素管理员旧 llm 投影已随 W2「模型」页签上线删除（视图与补丁都改为 model 引用）。 */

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
