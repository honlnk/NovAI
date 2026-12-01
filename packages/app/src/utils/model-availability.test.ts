import { describe, expect, it } from 'vitest'

import type { ProjectConfigView } from '@novai/core/services/types'
import type { ProviderConfig, ProviderModelEntry } from '@novai/core/types/project'
import { resolveProviderModelEntryView } from '@novai/core/services/mappers'

import { findSelectedModelRef, hasAvailableModel, listAvailableModelRefs } from './model-availability'

/** 构造视图形状的供应商（模型带 issues/effectiveConfig，与 projectStore 的真实调用一致）。 */
function providerFixture(overrides: Partial<ProviderConfig> = {}) {
  const provider: ProviderConfig = {
    providerId: 'deepseek',
    templateId: 'deepseek',
    name: 'DeepSeek',
    enabled: true,
    api: { type: 'anthropic', baseUrl: 'https://api.deepseek.com/anthropic' },
    apiKey: 'sk-test',
    models: [
      { modelId: 'deepseek-flash', enabled: true, useRecommendedConfig: true, config: {} },
    ],
    ...overrides,
  }
  const shell = {
    providerId: provider.providerId,
    templateId: provider.templateId,
    api: provider.api,
  } as ProviderConfig
  return {
    ...provider,
    models: provider.models.map((entry: ProviderModelEntry) => resolveProviderModelEntryView(shell, entry)),
  }
}

function configFixture(overrides: Record<string, unknown> = {}): ProjectConfigView {
  return {
    version: 2,
    project: { name: '测试书', createdAt: '', updatedAt: '' },
    models: {
      providers: [providerFixture()],
      selection: { providerId: 'deepseek', modelId: 'deepseek-flash' },
    },
    ...overrides,
  } as ProjectConfigView
}

describe('listAvailableModelRefs（可用模型判定）', () => {
  it('启用供应商 + Key + 启用模型 + 配置完整 → 可用', () => {
    const refs = listAvailableModelRefs(configFixture())
    expect(refs).toHaveLength(1)
    expect(refs[0]).toMatchObject({
      providerId: 'deepseek',
      modelId: 'deepseek-flash',
      supportsImage: true,
    })
    // deepseek-flash × DeepSeek 模板（Anthropic）按目录四档（A2 同款样本）
    expect(refs[0]!.reasoningLevels).toEqual(['disabled', 'low', 'high', 'max'])
  })

  it('供应商停用 / Key 为空 / 模型停用都不可用', () => {
    expect(listAvailableModelRefs(configFixture({ models: { providers: [providerFixture({ enabled: false })], selection: null } }))).toHaveLength(0)
    expect(listAvailableModelRefs(configFixture({ models: { providers: [providerFixture({ apiKey: ' ' })], selection: null } }))).toHaveLength(0)
    expect(
      listAvailableModelRefs(configFixture({
        models: {
          providers: [providerFixture({ models: [{ modelId: 'deepseek-flash', enabled: false, useRecommendedConfig: true, config: {} }] })],
          selection: null,
        },
      })),
    ).toHaveLength(0)
  })

  it('配置残缺（手动模式无任何手动值 → issues 非空）的模型不可用', () => {
    const broken = providerFixture({
      models: [{ modelId: 'broken', enabled: true, useRecommendedConfig: false, config: {} }],
    })
    expect(listAvailableModelRefs(configFixture({ models: { providers: [broken], selection: null } }))).toHaveLength(0)
  })

  it('config 未载入（null）时空数组', () => {
    expect(listAvailableModelRefs(null)).toEqual([])
    expect(hasAvailableModel(undefined)).toBe(false)
  })

  it('多供应商多模型按配置顺序列出', () => {
    const config = configFixture({
      models: {
        providers: [
          providerFixture(),
          providerFixture({ providerId: 'custom-1', templateId: undefined, name: '自定义供应商', api: { type: 'openai', baseUrl: 'https://api.some-relay.example/v1' }, models: [
            { modelId: 'm-a', enabled: true, useRecommendedConfig: true, config: {} },
            { modelId: 'm-b', enabled: true, useRecommendedConfig: true, config: {} },
          ] }),
        ],
        selection: null,
      },
    })
    const refs = listAvailableModelRefs(config)
    expect(refs.map((ref) => ref.modelId)).toEqual(['deepseek-flash', 'm-a', 'm-b'])
  })
})

describe('hasAvailableModel / findSelectedModelRef', () => {
  it('无供应商 → false（首次引导的「没有可用模型」即 !hasAvailableModel）；有可用 → true', () => {
    expect(hasAvailableModel(configFixture({ models: { providers: [], selection: null } }))).toBe(false)
    expect(hasAvailableModel(configFixture())).toBe(true)
  })

  it('selection 指向可用模型返回引用；指向停用或缺失模型返回 null', () => {
    expect(findSelectedModelRef(configFixture())?.modelId).toBe('deepseek-flash')
    expect(
      findSelectedModelRef(configFixture({
        models: {
          providers: [providerFixture({ models: [{ modelId: 'deepseek-flash', enabled: false, useRecommendedConfig: true, config: {} }] })],
          selection: { providerId: 'deepseek', modelId: 'deepseek-flash' },
        },
      })),
    ).toBeNull()
    expect(
      findSelectedModelRef(configFixture({ models: { providers: [providerFixture()], selection: { providerId: 'x', modelId: 'y' } } })),
    ).toBeNull()
  })
})
