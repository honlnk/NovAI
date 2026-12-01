import { describe, expect, it } from 'vitest'

import type { ProjectConfigView } from '@novai/core/services/types'

import { buildElementManagerPatch, elementManagerFormFromConfig } from './element-manager-form'

function configFixture(elementManager?: ProjectConfigView['elementManager']): ProjectConfigView {
  return {
    version: 2,
    project: { name: '测试书', createdAt: '', updatedAt: '' },
    models: { providers: [], selection: null },
    elementManager,
  } as unknown as ProjectConfigView
}

describe('elementManagerFormFromConfig（回填）', () => {
  it('无覆盖块 → 双开关关、引用为空', () => {
    const form = elementManagerFormFromConfig(configFixture(undefined))
    expect(form).toMatchObject({
      modelOverride: false,
      providerId: '',
      modelId: '',
      reasoningLevel: '',
      permissionOverride: false,
      permissionPreset: 'material',
      reminderTemplate: '',
    })
  })

  it('有覆盖块 → 开关开、引用与档位回填', () => {
    const form = elementManagerFormFromConfig(configFixture({
      model: { providerId: 'deepseek', modelId: 'deepseek-v4-pro', reasoningLevel: 'high' },
      permissionPreset: 'material',
    }))
    expect(form).toMatchObject({
      modelOverride: true,
      providerId: 'deepseek',
      modelId: 'deepseek-v4-pro',
      reasoningLevel: 'high',
      permissionOverride: true,
      permissionPreset: 'material',
    })
  })

  it('reasoningLevel 缺省（跟随主 Agent）回填为空串', () => {
    const form = elementManagerFormFromConfig(configFixture({
      model: { providerId: 'deepseek', modelId: 'deepseek-v4-pro' },
    }))
    expect(form.reasoningLevel).toBe('')
    expect(form.modelOverride).toBe(true)
  })
})

describe('buildElementManagerPatch（补丁构建，整组替换语义）', () => {
  const baseForm = {
    modelOverride: true,
    providerId: 'deepseek',
    modelId: 'deepseek-v4-pro',
    reasoningLevel: '',
    permissionOverride: false,
    permissionPreset: 'material' as const,
    reminderTemplate: '',
  }

  it('模型引用 + 档位缺省 → 只写 model 引用（reasoningLevel 不写 = 跟随主 Agent）', () => {
    expect(buildElementManagerPatch(baseForm)).toEqual({
      model: { providerId: 'deepseek', modelId: 'deepseek-v4-pro' },
    })
  })

  it('指定档位 → 写进引用块', () => {
    expect(buildElementManagerPatch({ ...baseForm, reasoningLevel: 'max' })).toEqual({
      model: { providerId: 'deepseek', modelId: 'deepseek-v4-pro', reasoningLevel: 'max' },
    })
  })

  it('引用残缺（供应商没选）→ 不写 model；权限覆盖开着 → 只写权限档位', () => {
    expect(buildElementManagerPatch({ ...baseForm, providerId: '', permissionOverride: true })).toEqual({
      permissionPreset: 'material',
    })
  })

  it('两项覆盖都关 → 空对象（patch 带键 = 整组替换删除块、回退全继承）', () => {
    expect(buildElementManagerPatch({
      modelOverride: false,
      providerId: '',
      modelId: '',
      reasoningLevel: '',
      permissionOverride: false,
      permissionPreset: 'material',
      reminderTemplate: '',
    })).toEqual({})
  })

  it('开关关但表单里残留引用 → 不写 model（开关即真值）', () => {
    expect(buildElementManagerPatch({
      ...baseForm,
      modelOverride: false,
    })).toEqual({})
  })
})
