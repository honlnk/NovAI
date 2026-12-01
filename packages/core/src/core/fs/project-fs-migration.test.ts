import { describe, expect, it } from 'vitest'
import { createMemoryDirectory } from '@novai/storage'
import { readProjectConfig, writeProjectConfig } from './project-fs'

/**
 * v1 → v2 配置迁移（多模型接入计划 §7 / A3）：标准 v1、自定义过阈值、
 * 带要素管理员覆盖、含残缺非法值四类样本 + 幂等。
 */

const v1Config = (overrides: Record<string, unknown> = {}) => ({
  version: 1,
  project: { name: '旧项目', createdAt: '', updatedAt: '' },
  llm: {
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-test',
    model: 'deepseek-flash',
    protocol: 'openai-responses',
    reasoningEffort: 'high',
  },
  settings: { conversationTokenLimit: 12000 },
  ...overrides,
})

describe('v1 → v2 迁移（A3）', () => {
  it('标准 v1 配置：协议+地址命中 DeepSeek 模板 → 模板供应商 + selection；档位 off→disabled 其余原值', async () => {
    // 目录的 DeepSeek 模板是 Anthropic 端点：协议与服务地址都一致的组合才命中模板（§7）
    const fs = createMemoryDirectory({ name: 'novel', files: {
      'novel.config.json': JSON.stringify(v1Config({
        llm: {
          baseUrl: 'https://api.deepseek.com/anthropic',
          apiKey: 'sk-test',
          model: 'deepseek-flash',
          protocol: 'anthropic',
          reasoningEffort: 'high',
        },
      })),
    } })

    const config = await readProjectConfig(fs)
    expect(config.version).toBe(2)
    expect(config.models.providers).toHaveLength(1)
    const provider = config.models.providers[0]!
    expect(provider.providerId).toBe('deepseek')
    expect(provider.templateId).toBe('deepseek')
    expect(provider.name).toBe('DeepSeek')
    expect(provider.api).toEqual({ type: 'anthropic', baseUrl: 'https://api.deepseek.com/anthropic' })
    expect(provider.apiKey).toBe('sk-test')
    expect(provider.models).toHaveLength(1)
    expect(provider.models[0]).toMatchObject({ modelId: 'deepseek-flash', enabled: true, useRecommendedConfig: true, config: {} })
    // 阈值为出厂默认 12000 → 不写窗口覆盖，跟随目录（U6/D18）
    expect(provider.models[0]!.config.contextWindow).toBeUndefined()
    // 档位：high 原值保留
    expect(config.models.selection).toEqual({ providerId: 'deepseek', modelId: 'deepseek-flash', reasoningLevel: 'high' })
    // 旧字段不再存在于归一化结果
    expect((config as unknown as { llm?: unknown }).llm).toBeUndefined()
    // 只迁移用户原来的那一个模型，不带入模板内置清单
    expect(provider.models.map((m) => m.modelId)).toEqual(['deepseek-flash'])
  })

  it('地址不匹配任何模板 → 自定义供应商；reasoningEffort off → disabled', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: {
      'novel.config.json': JSON.stringify(v1Config({
        llm: { baseUrl: 'https://relay.example.com/v1', apiKey: 'k', model: 'my-model', protocol: 'openai', reasoningEffort: 'off' },
      })),
    } })

    const config = await readProjectConfig(fs)
    const provider = config.models.providers[0]!
    expect(provider.providerId).toBe('custom-provider')
    expect(provider.templateId).toBeUndefined()
    expect(provider.name).toBe('自定义供应商')
    expect(config.models.selection).toEqual({ providerId: 'custom-provider', modelId: 'my-model', reasoningLevel: 'disabled' })
  })

  it('自定义过阈值（≠12000）→ 该模型手动窗口 = 旧阈值 + 34000（D18 手动窗口分支）', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: {
      'novel.config.json': JSON.stringify(v1Config({ settings: { conversationTokenLimit: 120000 } })),
    } })

    const config = await readProjectConfig(fs)
    expect(config.models.providers[0]!.models[0]!.config).toEqual({ contextWindow: 154000 })
    // 智能配置保持开启：窗口是稀疏覆盖，其余继续跟随目录
    expect(config.models.providers[0]!.models[0]!.useRecommendedConfig).toBe(true)
  })

  it('带要素管理员覆盖：协议+地址+Key 与主供应商一致 → 引用该供应商并补模型条目（§7）', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: {
      'novel.config.json': JSON.stringify(v1Config({
        llm: {
          baseUrl: 'https://api.deepseek.com/anthropic',
          apiKey: 'sk-test',
          model: 'deepseek-flash',
          protocol: 'anthropic',
          reasoningEffort: 'high',
        },
        elementManager: {
          llm: {
            baseUrl: 'https://api.deepseek.com/anthropic',
            apiKey: 'sk-test',
            model: 'deepseek-v4-pro',
            protocol: 'anthropic',
            reasoningEffort: 'max',
          },
          permissionPreset: 'material',
        },
      })),
    } })

    const config = await readProjectConfig(fs)
    expect(config.elementManager?.model).toEqual({
      providerId: 'deepseek', modelId: 'deepseek-v4-pro', reasoningLevel: 'max',
    })
    expect(config.elementManager?.permissionPreset).toBe('material')
    // 缺的模型条目补进该供应商
    expect(config.models.providers[0]!.models.map((m) => m.modelId)).toEqual(['deepseek-flash', 'deepseek-v4-pro'])
  })

  it('elementManager.llm 与主供应商不一致 → 新建自定义供应商再引用；permissionPreset 保留', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: {
      'novel.config.json': JSON.stringify(v1Config({
        elementManager: {
          llm: { baseUrl: 'https://em.example.com/v1', apiKey: 'em-key', model: 'em-model', protocol: 'openai' },
          permissionPreset: 'full',
        },
      })),
    } })

    const config = await readProjectConfig(fs)
    expect(config.elementManager?.model).toMatchObject({ providerId: 'custom-provider-element', modelId: 'em-model' })
    expect(config.elementManager?.permissionPreset).toBe('full')
    const second = config.models.providers.find((p) => p.providerId === 'custom-provider-element')
    expect(second?.api).toEqual({ type: 'openai', baseUrl: 'https://em.example.com/v1' })
    expect(second?.apiKey).toBe('em-key')
  })

  it('残缺非法值：空模型 ID / 非法协议 / 非法档位被剔除，selection 清空不炸', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: {
      'novel.config.json': JSON.stringify(v1Config({
        llm: { baseUrl: 'https://relay.example.com/v1', apiKey: 'k', model: '   ', protocol: 'grpc', reasoningEffort: 'always' },
      })),
    } })

    const config = await readProjectConfig(fs)
    expect(config.models.providers).toEqual([])
    expect(config.models.selection).toBeNull()
  })

  it('v2 归一化：非法条目剔除（空模型 ID、重复标识）、失效 selection 清空', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: {
      'novel.config.json': JSON.stringify({
        version: 2,
        models: {
          providers: [
            { providerId: 'p1', name: 'P1', enabled: true, api: { type: 'openai', baseUrl: 'https://a.example.com' }, apiKey: 'k', models: [
              { modelId: 'm1', enabled: true, useRecommendedConfig: true, config: {} },
              { modelId: '', enabled: true, useRecommendedConfig: true, config: {} },
              { modelId: 'm1', enabled: true, useRecommendedConfig: true, config: {} },
            ] },
            { providerId: 'p1', name: '重复', enabled: true, api: { type: 'openai', baseUrl: 'https://b.example.com' }, apiKey: 'k', models: [] },
            { providerId: 'p2', name: '坏协议', enabled: true, api: { type: 'grpc' as never, baseUrl: 'https://c.example.com' }, apiKey: 'k', models: [] },
          ],
          selection: { providerId: 'p2', modelId: 'x' },
        },
      }),
    } })

    const config = await readProjectConfig(fs)
    expect(config.models.providers).toHaveLength(1)
    expect(config.models.providers[0]!.models.map((m) => m.modelId)).toEqual(['m1'])
    expect(config.models.selection).toBeNull()
  })

  it('幂等：迁移结果重复读取一致，写盘后再次读取不再迁移', async () => {
    const fs = createMemoryDirectory({ name: 'novel', files: {
      'novel.config.json': JSON.stringify(v1Config({ settings: { conversationTokenLimit: 120000 } })),
    } })

    const first = await readProjectConfig(fs)
    const second = await readProjectConfig(fs)
    expect(second).toEqual(first)

    // 写盘（落盘为 v2，旧字段不再写回）后再读一致
    const saved = await writeProjectConfig(fs, first)
    expect(saved.version).toBe(2)
    expect((saved as unknown as { llm?: unknown }).llm).toBeUndefined()
    expect(saved.settings).not.toHaveProperty('conversationTokenLimit')
    const onDisk = JSON.parse(await fs.readText('novel.config.json'))
    expect(onDisk.version).toBe(2)
    expect(onDisk).toEqual(saved)
    const third = await readProjectConfig(fs)
    expect(third).toEqual(saved)
  })
})
