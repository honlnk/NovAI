import { describe, expect, it } from 'vitest'
import { modelCatalog } from './catalog'
import { resolveRecommendedConfig, matchesRule, normalizeBaseUrlForRuleMatch } from './model-config-rules'
import { overlayModelConfigData } from './config-overlay'
import { compileModelOptionMap } from './option-map'

/**
 * 规则合成样本（A2）。期望值按目录规则链逐层推导并核对过命中的规则：
 * ① 模型 → ② 模型 × 接口类型 → ③ 模型 × 接口类型 × 服务地址 → ④ 模板 × 模型
 * → ⑤ NovAI 补充规则。后层写了的字段覆盖，没写的保留。
 */
const DEEPSEEK_ANTHROPIC_BASE = 'https://api.deepseek.com/anthropic'

describe('规则合成样本（A2）', () => {
  it('deepseek-flash × DeepSeek 模板（Anthropic 接口）', () => {
    const config = resolveRecommendedConfig(modelCatalog.rules, {
      templateId: 'deepseek',
      modelId: 'deepseek-flash',
      apiType: 'anthropic-messages',
      baseUrl: DEEPSEEK_ANTHROPIC_BASE,
    })
    // ① .*deepseek-flash.*：档位、最大输出上限、图片输入；兜底规则：窗口 100 万
    expect(config.properties?.contextWindow).toBe(1000000)
    expect(config.properties?.inputFormat?.supportsImage).toBe(true)
    expect(config.enabled).toBe(true)
    // ④ 模板规则 deepseek × deepseek-flash：默认启用
    // ② 深度求索专用 Anthropic 映射覆盖通用规则
    expect(config.optionSpecs?.reasoningLevel?.values).toEqual(['disabled', 'low', 'high', 'max'])
    expect(config.optionSpecs?.maxOutputTokens?.max).toBe(384000)
    const patch = compileModelOptionMap(config.optionSpecs!.reasoningLevel!.map!, 'reasoningLevel').evaluate('disabled')
    expect(patch).toEqual({ thinking: { type: 'disabled' } })
    // ② 深度求索专用规则：thinking enabled + output_config.effort（通用规则的 adaptive 被覆盖）
    const highPatch = compileModelOptionMap(config.optionSpecs!.reasoningLevel!.map!, 'reasoningLevel').evaluate('high')
    expect(highPatch).toEqual({ thinking: { type: 'enabled' }, output_config: { effort: 'high' } })
    // ② 通用 Anthropic 规则带来的最大输出映射保留
    expect(config.optionSpecs?.maxOutputTokens?.map).toContain('max_tokens')
  })

  it('gpt-5.4 × OpenAI 模板（Responses 接口）', () => {
    const config = resolveRecommendedConfig(modelCatalog.rules, {
      templateId: 'openai',
      modelId: 'gpt-5.4',
      apiType: 'openai-responses',
      baseUrl: 'https://api.openai.com/v1',
    })
    expect(config.properties?.contextWindow).toBe(1050000)
    expect(config.optionSpecs?.reasoningLevel?.values).toEqual(['none', 'low', 'medium', 'high', 'xhigh'])
    // ④ 模板规则 openai × gpt-5.4：目录默认停用
    expect(config.enabled).toBe(false)
    // ② 通用 Responses 映射
    const patch = compileModelOptionMap(config.optionSpecs!.reasoningLevel!.map!, 'reasoningLevel').evaluate('low')
    expect(patch).toEqual({ reasoning: { effort: 'low' } })
    expect(config.optionSpecs?.maxOutputTokens?.map).toContain('max_output_tokens')
  })

  it('未知模型 → 兜底规则', () => {
    const config = resolveRecommendedConfig(modelCatalog.rules, {
      modelId: 'totally-unknown-model',
      apiType: 'openai-chat-completions',
      baseUrl: 'https://relay.example.com/v1',
    })
    expect(config.enabled).toBe(true)
    expect(config.properties?.contextWindow).toBe(1000000)
    expect(config.optionSpecs?.reasoningLevel?.values).toEqual(['disabled', 'enabled'])
    // ① 兜底的空映射被 ② 通用 OpenAI 兼容映射覆盖（§11 风险表里「偏激进」的那条）
    expect(config.optionSpecs?.reasoningLevel?.map).toContain('enable_thinking')
    expect(config.optionSpecs?.maxOutputTokens?.max).toBe(128000)
    // ② 通用 OpenAI 兼容映射保证最大输出字段存在
    const patch = compileModelOptionMap(config.optionSpecs!.maxOutputTokens!.map!, 'maxOutputTokens').evaluate(4096)
    expect(patch).toEqual({ max_completion_tokens: 4096 })
  })

  it('Gemini 模型 → 补充规则四档（A2）', () => {
    const config = resolveRecommendedConfig(modelCatalog.rules, {
      modelId: 'gemini-5-pro',
      apiType: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    })
    expect(config.optionSpecs?.reasoningLevel?.values).toEqual(['disabled', 'low', 'high', 'max'])
    const evaluate = (level: string) =>
      compileModelOptionMap(config.optionSpecs!.reasoningLevel!.map!, 'reasoningLevel').evaluate(level)
    expect(evaluate('disabled')).toEqual({ generationConfig: { thinkingConfig: { thinkingBudget: 0 } } })
    expect(evaluate('low')).toEqual({ generationConfig: { thinkingConfig: { thinkingBudget: 2048 } } })
    expect(evaluate('high')).toEqual({ generationConfig: { thinkingConfig: { thinkingBudget: 8192 } } })
    expect(evaluate('max')).toEqual({ generationConfig: { thinkingConfig: { thinkingBudget: 32768 } } })
    // 现有 Gemini 适配器的最大输出字段
    const maxPatch = compileModelOptionMap(config.optionSpecs!.maxOutputTokens!.map!, 'maxOutputTokens').evaluate(8192)
    expect(maxPatch).toEqual({ generationConfig: { maxOutputTokens: 8192 } })
  })
})

describe('服务地址归一化', () => {
  it('尾部斜杠与默认端口不影响命中', () => {
    expect(normalizeBaseUrlForRuleMatch('https://api.deepseek.com/anthropic/')).toBe(
      'https://api.deepseek.com/anthropic',
    )
    expect(normalizeBaseUrlForRuleMatch('https://api.deepseek.com:443/anthropic')).toBe(
      'https://api.deepseek.com/anthropic',
    )
    // 带 query/hash 时保留在尾部，不剥斜杠误伤
    expect(normalizeBaseUrlForRuleMatch('https://relay.example.com/v1/?api=1')).toBe(
      'https://relay.example.com/v1?api=1',
    )
    expect(normalizeBaseUrlForRuleMatch('not a url')).toBeUndefined()
  })

  it('归一化后命中 DeepSeek Anthropic 站点规则', () => {
    const base = (url: string) =>
      resolveRecommendedConfig(modelCatalog.rules, {
        modelId: 'deepseek-flash',
        apiType: 'anthropic-messages',
        baseUrl: url,
      })
    // ③ 站点规则给出联网与对话中系统消息能力位
    for (const url of [DEEPSEEK_ANTHROPIC_BASE, `${DEEPSEEK_ANTHROPIC_BASE}/`, 'https://api.deepseek.com:443/anthropic']) {
      expect(base(url).properties?.supportsNativeWebSearch).toBe(true)
      expect(base(url).properties?.supportsMidConversationSystem).toBe(true)
    }
    // 其他站点不命中站点规则：能力位保持兜底规则的 false（上面 DeepSeek 站点为 true）
    expect(base('https://mirror.example.com/anthropic').properties?.supportsNativeWebSearch).toBe(false)
  })

  it('模式匹配语义：整体匹配、模型名不分大小写、接口类型区分大小写', () => {
    expect(matchesRule('deepseek-flash', 'DeepSeek-Flash', true)).toBe(true)
    expect(matchesRule('deepseek-flash', 'deepseek-flash-v2', true)).toBe(false)
    expect(matchesRule('https://api\\.deepseek\\.com/anthropic', 'https://api.deepseek.com/Anthropic')).toBe(false)
  })
})

describe('叠加语义（§2.2）', () => {
  it('情形一：后层写了的覆盖，没写的保留', () => {
    const result = overlayModelConfigData(
      { enabled: true, properties: { contextWindow: 1000, supportsToolCall: true } },
      { properties: { contextWindow: 2000 } },
    )
    expect(result).toEqual({ enabled: true, properties: { contextWindow: 2000, supportsToolCall: true } })
  })

  it('情形二：null 清空子块', () => {
    const result = overlayModelConfigData(
      { properties: { contextWindow: 1000, inputFormat: { supportsText: true } } },
      { properties: { inputFormat: null } },
    )
    expect(result).toEqual({ properties: { contextWindow: 1000, inputFormat: null } })
  })

  it('情形三：对象递归叠加，数组整体替换', () => {
    const result = overlayModelConfigData(
      {
        properties: { inputFormat: { supportsText: true, supportsImage: false, supportsPdf: true } },
        optionSpecs: { reasoningLevel: { values: ['a', 'b'], map: '{}' } },
      },
      {
        properties: { inputFormat: { supportsImage: true } },
        optionSpecs: { reasoningLevel: { values: ['x'] } },
      },
    )
    expect(result.properties?.inputFormat).toEqual({ supportsText: true, supportsImage: true, supportsPdf: true })
    expect(result.optionSpecs?.reasoningLevel?.values).toEqual(['x'])
    expect(result.optionSpecs?.reasoningLevel?.map).toBe('{}')
  })
})
