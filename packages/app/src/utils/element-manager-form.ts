import type { ProjectConfigPatch, ProjectConfigView } from '@novai/core/services/types'

/**
 * 要素管理员覆盖表单（多模型接入 D14 改「引用已配置模型」）：
 * 表单状态 ↔ elementManager 补丁的纯转换，SettingsModal 挂载时回填、watch 时构建补丁。
 * 模型覆盖开关关闭或引用残缺（供应商/模型未选全）→ 不写 model（等于删覆盖回退继承）；
 * '' 思考档 = 跟随主 Agent（不写 reasoningLevel）。
 */

export type ElementManagerFormState = {
  modelOverride: boolean
  providerId: string
  modelId: string
  /** '' = 跟随主 Agent（缺省）；否则固定该模型档位列表中的一档。 */
  reasoningLevel: string
  permissionOverride: boolean
  permissionPreset: 'review' | 'material' | 'full'
  /** 整理提醒模板（入口重构 W3）；'' = 默认模板。 */
  reminderTemplate: string
}

export function elementManagerFormFromConfig(config: ProjectConfigView): ElementManagerFormState {
  const model = config.elementManager?.model
  return {
    modelOverride: Boolean(model?.providerId && model.modelId),
    providerId: model?.providerId ?? '',
    modelId: model?.modelId ?? '',
    reasoningLevel: model?.reasoningLevel ?? '',
    permissionOverride: Boolean(config.elementManager?.permissionPreset),
    permissionPreset: config.elementManager?.permissionPreset ?? 'material',
    reminderTemplate: config.elementReminder?.template ?? '',
  }
}

/**
 * 表单 → elementManager 补丁。整组替换语义：两项覆盖都空 → 空对象
 * （patch 带 elementManager 键 = 整组替换，落盘删除块、回退全继承）。
 */
export function buildElementManagerPatch(form: ElementManagerFormState): ProjectConfigPatch['elementManager'] {
  const modelComplete = form.modelOverride && form.providerId.trim() !== '' && form.modelId.trim() !== ''
  const model = modelComplete
    ? {
      providerId: form.providerId,
      modelId: form.modelId,
      ...(form.reasoningLevel ? { reasoningLevel: form.reasoningLevel } : {}),
    }
    : undefined
  const permissionPreset = form.permissionOverride ? form.permissionPreset : undefined
  return {
    ...(model ? { model } : {}),
    ...(permissionPreset ? { permissionPreset } : {}),
  }
}
