import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { modelCatalog } from './catalog'
import { compileModelOptionMap } from './option-map'
import builtinRaw from './zcode-builtin.json?raw'
import supplementRaw from './novai-supplement.json?raw'

/**
 * 摘要守卫（A1）：照搬文件必须与登记在 README / THIRD_PARTY_NOTICES 里的
 * ZCode 修订号 44 快照逐字节一致；手改即红，更新只有整文件替换一种方式。
 */
const EXPECTED_SHA256 = '2af7b0cac658e9507413f5b1f5f9754e17c18fd29745522592d8b6ae699030ab'
const EXPECTED_SIZE = 253163

describe('内置目录快照', () => {
  it('照搬文件摘要与守卫值一致（A1）', () => {
    const bytes = readFileSync(new URL('./zcode-builtin.json', import.meta.url))
    expect(bytes.byteLength).toBe(EXPECTED_SIZE)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(EXPECTED_SHA256)
  })

  it('五类规则 561 条、模板 34 个、映射表达式 255 个（A1）', () => {
    const data = JSON.parse(builtinRaw) as {
      revision: number
      config: { modelConfigRules: Record<string, Array<Record<string, unknown>>> }
    }
    const groups = data.config.modelConfigRules
    expect(data.revision).toBe(44)
    expect(groups.modelRules).toHaveLength(83)
    expect(groups.modelApiRules).toHaveLength(73)
    expect(groups.providerSiteRules).toHaveLength(58)
    expect(groups.templateModelRules).toHaveLength(317)
    expect(groups.builtinProviderModelRules).toHaveLength(30)

    let reasoningMaps = 0
    let maxMaps = 0
    for (const rules of Object.values(groups)) {
      for (const rule of rules) {
        const specs = (rule.config as Record<string, unknown>).optionSpecs as
          | Record<string, Record<string, unknown>>
          | undefined
        if (!specs) continue
        if (specs.reasoningLevel && typeof specs.reasoningLevel.map === 'string') reasoningMaps += 1
        if (specs.maxOutputTokens && typeof specs.maxOutputTokens.map === 'string') maxMaps += 1
      }
    }
    expect(reasoningMaps).toBe(168)
    expect(maxMaps).toBe(87)
    expect(modelCatalog.templates).toHaveLength(34)
  })

  it('快照里的全部映射表达式可编译（A1）', () => {
    let compiled = 0
    for (const rule of modelCatalog.rules) {
      const specs = rule.config.optionSpecs
      if (!specs) continue
      if (specs.reasoningLevel?.map) {
        expect(() => compileModelOptionMap(specs.reasoningLevel!.map!, 'reasoningLevel')).not.toThrow()
        compiled += 1
      }
      if (specs.maxOutputTokens?.map) {
        expect(() => compileModelOptionMap(specs.maxOutputTokens!.map!, 'maxOutputTokens')).not.toThrow()
        compiled += 1
      }
    }
    // ZCode 快照内 168 + 87（账号规则不携带映射），补充文件 4 个：gemini 两个映射、
    // openai 官方站点一个映射、DeepSeek 官方站点一个映射（A10 探测结论）
    expect(compiled).toBe(259)
  })

  it('解析规则只含四类、补充规则追加在 ZCode 之后、账号规则不参与解析', () => {
    const zcodeCount = 83 + 73 + 58 + 317
    expect(modelCatalog.rules).toHaveLength(zcodeCount + 3)
    expect(modelCatalog.rules[0]!.layer).toBe('model')
    // ZCode 四类内部保持文件顺序
    const layers = modelCatalog.rules.map((rule) => rule.layer)
    const lastZcodeTemplate = layers.lastIndexOf('template-model', zcodeCount - 1)
    expect(layers.slice(0, zcodeCount)).toEqual([
      ...Array(83).fill('model'),
      ...Array(73).fill('model-api'),
      ...Array(58).fill('provider-site'),
      ...Array(317).fill('template-model'),
    ])
    expect(lastZcodeTemplate).toBe(zcodeCount - 1)
    // 补充规则（gemini 基础规则 + openai 官方站点规则）排在最后
    expect(modelCatalog.rules[zcodeCount]!.layer).toBe('model-api')
    expect(modelCatalog.rules[zcodeCount]!.config.optionSpecs?.reasoningLevel?.values).toEqual([
      'disabled',
      'low',
      'high',
      'max',
    ])
    expect(modelCatalog.rules[zcodeCount + 1]!.layer).toBe('provider-site')
    expect(modelCatalog.rules[zcodeCount + 2]!.layer).toBe('provider-site')
    // 任何一条解析规则都不携带账号供应商身份
    for (const rule of modelCatalog.rules) {
      expect(rule).not.toHaveProperty('providerId')
    }
  })

  it('补充文件结构与目录同构', () => {
    const supplement = JSON.parse(supplementRaw) as {
      schemaVersion: number
      revision: number
      config: { modelConfigRules: Record<string, unknown[]> }
    }
    expect(supplement.schemaVersion).toBe(1)
    expect(Object.keys(supplement.config.modelConfigRules).sort()).toEqual([
      'builtinProviderModelRules',
      'modelApiRules',
      'modelRules',
      'providerSiteRules',
      'templateModelRules',
    ])
  })
})
