import { describe, expect, it } from 'vitest'
import {
  listProviderTemplates,
  resolveModelConfig,
  isNovaiApiType,
} from './model-catalog-service'

describe('listProviderTemplates', () => {
  it('列出目录里的全部模板并给出 NovAI 协议映射', () => {
    const templates = listProviderTemplates()
    expect(templates.length).toBe(34)
    const deepseek = templates.find((template) => template.templateId === 'deepseek')!
    expect(deepseek.nameZhCN).toBe('DeepSeek')
    expect(deepseek.novaiApiType).toBe('anthropic')
    expect(deepseek.baseUrl).toBe('https://api.deepseek.com/anthropic')
    expect(deepseek.builtinModelIds).toContain('deepseek-flash')
    const openai = templates.find((template) => template.templateId === 'openai')!
    expect(openai.novaiApiType).toBe('openai-responses')
  })
})

describe('resolveModelConfig', () => {
  it('按 NovAI 协议名解析并返回完整、无问题的生效配置', () => {
    const { recommended, effective, issues } = resolveModelConfig({
      templateId: 'deepseek',
      modelId: 'deepseek-flash',
      apiType: 'anthropic',
      baseUrl: 'https://api.deepseek.com/anthropic',
    })
    expect(recommended).toEqual(effective)
    expect(effective.properties?.contextWindow).toBe(1000000)
    expect(effective.optionSpecs?.reasoningLevel?.values).toEqual(['disabled', 'low', 'high', 'max'])
    expect(issues).toEqual([])
  })

  it('手动配置作为稀疏覆盖叠加在推荐配置之上', () => {
    const { recommended, effective } = resolveModelConfig({
      templateId: 'deepseek',
      modelId: 'deepseek-flash',
      apiType: 'anthropic',
      baseUrl: 'https://api.deepseek.com/anthropic',
      personalConfig: { properties: { contextWindow: 64000 } },
    })
    expect(recommended.properties?.contextWindow).toBe(1000000)
    expect(effective.properties?.contextWindow).toBe(64000)
    // 未覆盖的字段继续跟随目录
    expect(effective.optionSpecs?.maxOutputTokens?.max).toBe(384000)
  })

  it('协议名守卫', () => {
    expect(isNovaiApiType('openai')).toBe(true)
    expect(isNovaiApiType('gemini')).toBe(true)
    expect(isNovaiApiType('anthropic-messages')).toBe(false)
  })
})
