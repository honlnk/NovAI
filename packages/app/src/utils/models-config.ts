import type { ProjectConfig } from '@novai/core/types/project'

/**
 * models 块的 raw 形状深克隆（多模型接入 W2）：视图里派生的 effectiveConfig/issues
 * 不进工作副本与补丁；用于设置页工作副本初始化、补丁组装与 store 写回。
 * 入参声明为 raw 形状（视图形状是其超集，可直接传入）。
 */
export function cloneModelsConfig(models: ProjectConfig['models']): ProjectConfig['models'] {
  return JSON.parse(JSON.stringify({
    providers: models.providers.map((provider) => ({
      providerId: provider.providerId,
      ...(provider.templateId ? { templateId: provider.templateId } : {}),
      name: provider.name,
      enabled: provider.enabled,
      api: { type: provider.api.type, baseUrl: provider.api.baseUrl },
      apiKey: provider.apiKey,
      models: provider.models.map((model) => ({
        modelId: model.modelId,
        enabled: model.enabled,
        useRecommendedConfig: model.useRecommendedConfig,
        config: model.config,
      })),
    })),
    selection: models.selection,
  })) as ProjectConfig['models']
}
