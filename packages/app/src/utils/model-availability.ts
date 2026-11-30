import type { ProjectConfigView } from '@novai/core/services/types'

/**
 * 可用模型判定（多模型接入计划 §5.2 第 1 步的界面侧同口径）：
 * 供应商启用 + Key 非空 + 模型启用 + 生效配置完整（issues 为空）。
 * 首次引导（「没有可用模型」）、输入框模型菜单（W3）共用这一份判定。
 */

export type AvailableModelRef = {
  providerId: string
  providerName: string
  /** 供应商在配置里的顺序（菜单按配置顺序列出）。 */
  providerIndex: number
  modelId: string
  /** 模型在该供应商列表里的顺序。 */
  modelIndex: number
  /** 生效配置支持图片输入（输入框「视觉」徽标）。 */
  supportsImage: boolean
  /** 上下文窗口（用量环分母）；生效配置缺失时 undefined。 */
  contextWindow: number | undefined
  /** 思考档位列表（从低到高）。 */
  reasoningLevels: readonly string[]
}

/** 按配置顺序列出全部可用模型；config 未载入时为空数组。 */
export function listAvailableModelRefs(config: ProjectConfigView | null | undefined): AvailableModelRef[] {
  const refs: AvailableModelRef[] = []
  for (const [providerIndex, provider] of (config?.models.providers ?? []).entries()) {
    if (!provider.enabled || !provider.apiKey.trim()) continue
    for (const [modelIndex, model] of provider.models.entries()) {
      if (!model.enabled || (model.issues?.length ?? 0) > 0) continue
      refs.push({
        providerId: provider.providerId,
        providerName: provider.name,
        providerIndex,
        modelId: model.modelId,
        modelIndex,
        supportsImage: model.effectiveConfig.properties?.inputFormat?.supportsImage === true,
        contextWindow: model.effectiveConfig.properties?.contextWindow,
        reasoningLevels: model.effectiveConfig.optionSpecs?.reasoningLevel?.values ?? [],
      })
    }
  }
  return refs
}

/** 项目是否已有可用模型（首次引导判定：没有 → 引导）。 */
export function hasAvailableModel(config: ProjectConfigView | null | undefined): boolean {
  return listAvailableModelRefs(config).length > 0
}

/**
 * 当前 selection 指向的模型是否可用；不可用（被停用、Key 空、配置残缺或指向缺失）
 * 时返回 null——输入框触发器据此显示「选择模型」。
 */
export function findSelectedModelRef(config: ProjectConfigView | null | undefined): AvailableModelRef | null {
  const selection = config?.models.selection
  if (!selection) return null
  return (
    listAvailableModelRefs(config).find(
      (ref) => ref.providerId === selection.providerId && ref.modelId === selection.modelId,
    ) ?? null
  )
}
