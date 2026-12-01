import { describe, expect, it } from 'vitest'
import {
  listProviderTemplates,
  resolveModelConfig,
  isRecommendedFromCatalog,
  isNovaiApiType,
} from './model-catalog-service'
import { validateModelOptionMap } from './settings-service'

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

describe('isRecommendedFromCatalog（弹窗「已匹配到智能配置」判定）', () => {
  it('目录有专属规则的模型身份判定为已匹配', () => {
    expect(
      isRecommendedFromCatalog({
        templateId: 'deepseek',
        modelId: 'deepseek-flash',
        apiType: 'anthropic',
        baseUrl: 'https://api.deepseek.com/anthropic',
      }),
    ).toBe(true)
  })

  it('只落兜底规则的未知模型判定为未匹配（同地址同接口类型的基线对照）', () => {
    expect(
      isRecommendedFromCatalog({
        templateId: 'deepseek',
        modelId: 'totally-unknown-model',
        apiType: 'anthropic',
        baseUrl: 'https://api.deepseek.com/anthropic',
      }),
    ).toBe(false)
  })

  it('自定义供应商（无模板）的知名模型名按模型名规则命中', () => {
    // 目录里有 .*gpt-5\.4.* 的专属模型规则（窗口 1,050,000、五档），区别于兜底基线
    expect(
      isRecommendedFromCatalog({
        templateId: null,
        modelId: 'gpt-5.4',
        apiType: 'openai',
        baseUrl: 'https://api.some-relay.example/v1',
      }),
    ).toBe(true)
  })

  it('中转站上的 deepseek 模型名（无站点、无模板规则命中）不误报', () => {
    // 目录对 openai-chat-completions 只有通配规则，deepseek 的专属配置都挂在
    // deepseek.com 站点规则与模板 × 模型规则上——普通中转站 + deepseek-chat 只落兜底
    expect(
      isRecommendedFromCatalog({
        templateId: null,
        modelId: 'deepseek-chat',
        apiType: 'openai',
        baseUrl: 'https://api.some-relay.example/v1',
      }),
    ).toBe(false)
  })

  it('完全无身份的未知组合不匹配', () => {
    expect(
      isRecommendedFromCatalog({
        templateId: null,
        modelId: 'totally-unknown-model',
        apiType: 'openai',
        baseUrl: 'https://nowhere.example/v1',
      }),
    ).toBe(false)
  })
})

describe('validateModelOptionMap（弹窗「推理参数映射无效」校验）', () => {
  it('合法映射表达式通过', () => {
    const result = validateModelOptionMap(
      'reasoningLevel == "disabled" ? {"thinking":{"type":"disabled"}} : {"thinking":{"type":"enabled"},"reasoning_effort":reasoningLevel}',
      'reasoningLevel',
    )
    expect(result).toEqual({ ok: true })
  })

  it('语法错误返回失败并带编译器原因', () => {
    const result = validateModelOptionMap('reasoningLevel ===', 'reasoningLevel')
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message.length).toBeGreaterThan(0)
    }
  })

  it('结果不是对象的映射判为无效', () => {
    expect(validateModelOptionMap('reasoningLevel', 'reasoningLevel').ok).toBe(false)
    expect(validateModelOptionMap('maxOutputTokens < 100 ? 1 : 2', 'maxOutputTokens').ok).toBe(false)
  })
})
