import { compileModelOptionMap } from './option-map'
import type {
  BuiltinModelConfigRulesData,
  CatalogFileData,
  CatalogIssue,
  ModelConfigData,
  ProviderTemplateRuleData,
} from './types'

/**
 * 目录校验（D4，手写、不引 zod）：顶层结构、五类规则字段类型、每条模式可编译为
 * 正则、每个映射表达式可编译、模板字段完整。返回全部问题；调用方（catalog.ts）
 * 在模块加载时校验一次，失败即抛错并指出首个问题。
 */
export function validateCatalogFile(raw: unknown, fileName: string): readonly CatalogIssue[] {
  const issues: CatalogIssue[] = []
  const root = asObject(raw)
  if (!root) {
    return [{ code: 'invalid-config', path: [fileName], message: '目录文件顶层必须是对象' }]
  }

  if (typeof root.schemaVersion !== 'number' || root.schemaVersion !== 1) {
    issues.push({
      code: 'invalid-config',
      path: [fileName, 'schemaVersion'],
      message: 'schemaVersion 必须是 1',
    })
  }
  if (typeof root.revision !== 'number' || !Number.isInteger(root.revision) || root.revision < 1) {
    issues.push({
      code: 'invalid-config',
      path: [fileName, 'revision'],
      message: 'revision 必须是正整数',
    })
  }

  const config = asObject(root.config)
  if (!config) {
    issues.push({
      code: 'invalid-config',
      path: [fileName, 'config'],
      message: '缺少 config 对象',
    })
    return issues
  }

  const templateRules = asObject(config.providerConfigRules)?.templateRules
  if (templateRules !== undefined) {
    validateTemplates(templateRules, fileName, issues)
  }

  const modelRules = asObject(config.modelConfigRules)
  if (!modelRules) {
    issues.push({
      code: 'invalid-config',
      path: [fileName, 'config', 'modelConfigRules'],
      message: '缺少 modelConfigRules 对象',
    })
    return issues
  }
  validateModelConfigRules(modelRules, fileName, issues)
  return issues
}

function validateTemplates(
  raw: unknown,
  fileName: string,
  issues: CatalogIssue[],
): void {
  if (!Array.isArray(raw)) {
    issues.push({
      code: 'invalid-config',
      path: [fileName, 'config', 'providerConfigRules', 'templateRules'],
      message: 'templateRules 必须是数组',
    })
    return
  }
  const seenTemplateIds = new Set<string>()
  raw.forEach((item, index) => {
    const path = [fileName, 'config', 'providerConfigRules', 'templateRules', String(index)]
    const rule = asObject(item) as ProviderTemplateRuleData | undefined
    if (!rule) {
      issues.push({ code: 'invalid-config', path, message: '模板规则必须是对象' })
      return
    }
    if (!isNonEmptyString(rule.templateId)) {
      issues.push(missing(path, 'templateId'))
    } else if (seenTemplateIds.has(rule.templateId)) {
      issues.push({
        code: 'invalid-config',
        path: [...path, 'templateId'],
        message: `重复 templateId: ${rule.templateId}`,
      })
    } else {
      seenTemplateIds.add(rule.templateId)
    }
    const nameMap = asObject(rule.templateNameMap)
    if (!nameMap || !isNonEmptyString(nameMap['zh-CN']) || !isNonEmptyString(nameMap['en-US'])) {
      issues.push({
        code: 'required-field-missing',
        path: [...path, 'templateNameMap'],
        message: '模板必须有 zh-CN 与 en-US 名称',
      })
    }
    const config = asObject(rule.config)
    if (!config) {
      issues.push(missing(path, 'config'))
      return
    }
    const api = asObject(config.api)
    if (!api || !isNonEmptyString(api.type)) {
      issues.push(missing([...path, 'config'], 'api.type'))
    } else if (!CATALOG_API_TYPES.has(api.type)) {
      issues.push({
        code: 'invalid-config',
        path: [...path, 'config', 'api', 'type'],
        message: `未知接口类型 ${api.type}`,
      })
    }
    if (!api || !isNonEmptyString(api.baseUrl)) {
      issues.push(missing([...path, 'config'], 'api.baseUrl'))
    } else if (!isHttpUrl(api.baseUrl)) {
      issues.push({
        code: 'invalid-url',
        path: [...path, 'config', 'api', 'baseUrl'],
        message: '模板服务地址必须是有效 URL',
      })
    }
    const access = asObject(config.access)
    if (access && access.apiKeyManagementUrl !== undefined && !isHttpUrl(String(access.apiKeyManagementUrl))) {
      issues.push({
        code: 'invalid-url',
        path: [...path, 'config', 'access', 'apiKeyManagementUrl'],
        message: '密钥管理页地址必须是有效 URL',
      })
    }
    if (config.builtinModelIds !== undefined) {
      if (!isStringArray(config.builtinModelIds)) {
        issues.push({
          code: 'invalid-config',
          path: [...path, 'config', 'builtinModelIds'],
          message: 'builtinModelIds 必须是非空字符串数组',
        })
      }
    }
  })
}

function validateModelConfigRules(
  raw: Record<string, unknown>,
  fileName: string,
  issues: CatalogIssue[],
): void {
  const groups: readonly (readonly [string, unknown])[] = [
    ['modelRules', raw.modelRules],
    ['modelApiRules', raw.modelApiRules],
    ['providerSiteRules', raw.providerSiteRules],
    ['templateModelRules', raw.templateModelRules],
    ['builtinProviderModelRules', raw.builtinProviderModelRules],
  ]
  for (const [group, value] of groups) {
    if (value === undefined) {
      issues.push({
        code: 'required-field-missing',
        path: [fileName, 'config', 'modelConfigRules', group],
        message: `缺少规则组 ${group}`,
      })
      continue
    }
    if (!Array.isArray(value)) {
      issues.push({
        code: 'invalid-config',
        path: [fileName, 'config', 'modelConfigRules', group],
        message: `${group} 必须是数组`,
      })
      continue
    }
    value.forEach((rule, index) => {
      validateRule(group, rule, [fileName, 'config', 'modelConfigRules', group, String(index)], issues)
    })
  }
}

function validateRule(
  group: string,
  raw: unknown,
  path: readonly string[],
  issues: CatalogIssue[],
): void {
  const rule = asObject(raw)
  if (!rule) {
    issues.push({ code: 'invalid-config', path, message: '规则必须是对象' })
    return
  }
  // 模式可编译为正则；模型名、接口类型、服务地址三类模式同规。
  for (const field of ['modelMatch', 'apiTypeMatch', 'baseUrlMatch']) {
    const pattern = rule[field]
    if (pattern === undefined) continue
    if (!isNonEmptyString(pattern)) {
      issues.push({ code: 'invalid-pattern', path: [...path, field], message: '匹配模式必须是非空字符串' })
      continue
    }
    try {
      new RegExp(`^(?:${pattern})$`)
    } catch {
      issues.push({
        code: 'invalid-pattern',
        path: [...path, field],
        message: `匹配模式无法编译为正则：${pattern}`,
      })
    }
  }
  // 模式类规则（按模型名 / 接口类型 / 服务地址）必须带 modelMatch；
  // 模板 × 模型与账号供应商 × 模型是精确身份规则，没有这一字段。
  if (group !== 'templateModelRules' && group !== 'builtinProviderModelRules') {
    if (!isNonEmptyString(rule.modelMatch)) {
      issues.push(missing(path, 'modelMatch'))
    }
  }
  if (group === 'modelApiRules' && !isNonEmptyString(rule.apiTypeMatch)) {
    issues.push(missing(path, 'apiTypeMatch'))
  }
  if (group === 'providerSiteRules' && !isNonEmptyString(rule.baseUrlMatch)) {
    issues.push(missing(path, 'baseUrlMatch'))
  }
  if ((group === 'templateModelRules' || group === 'builtinProviderModelRules')) {
    if (!isNonEmptyString(group === 'templateModelRules' ? rule.templateId : rule.providerId)) {
      issues.push(missing(path, group === 'templateModelRules' ? 'templateId' : 'providerId'))
    }
    if (!isNonEmptyString(rule.modelId)) {
      issues.push(missing(path, 'modelId'))
    }
  }
  validateModelConfig(rule.config, [...path, 'config'], issues)
}

function validateModelConfig(raw: unknown, path: readonly string[], issues: CatalogIssue[]): void {
  const config = asObject(raw) as ModelConfigData | undefined
  if (!config) {
    issues.push(missing(path, 'config'))
    return
  }
  if (config.enabled !== undefined && typeof config.enabled !== 'boolean') {
    issues.push({ code: 'invalid-config', path: [...path, 'enabled'], message: 'enabled 必须是布尔值' })
  }
  const properties = config.properties === null ? undefined : asObject(config.properties)
  if (config.properties !== undefined && config.properties !== null && !properties) {
    issues.push({ code: 'invalid-config', path: [...path, 'properties'], message: 'properties 必须是对象或 null' })
  }
  if (properties) {
    if (
      properties.contextWindow !== undefined &&
      (typeof properties.contextWindow !== 'number' ||
        !Number.isInteger(properties.contextWindow) ||
        properties.contextWindow < 1)
    ) {
      issues.push({
        code: 'invalid-config',
        path: [...path, 'properties', 'contextWindow'],
        message: 'contextWindow 必须是正整数',
      })
    }
    for (const field of [
      'requiresMfjsToolSchema',
      'supportsToolCall',
      'supportsJsonSchemaOutput',
      'supportsNativeWebSearch',
      'supportsMidConversationSystem',
    ]) {
      const value = properties[field]
      if (value !== undefined && typeof value !== 'boolean') {
        issues.push({ code: 'invalid-config', path: [...path, 'properties', field], message: `${field} 必须是布尔值` })
      }
    }
    const inputFormat =
      properties.inputFormat === null ? undefined : asObject(properties.inputFormat)
    if (properties.inputFormat !== undefined && properties.inputFormat !== null && !inputFormat) {
      issues.push({
        code: 'invalid-config',
        path: [...path, 'properties', 'inputFormat'],
        message: 'inputFormat 必须是对象或 null',
      })
    }
    if (inputFormat) {
      for (const field of ['supportsText', 'supportsImage', 'supportsVideo', 'supportsAudio', 'supportsPdf']) {
        const value = inputFormat[field]
        if (value !== undefined && typeof value !== 'boolean') {
          issues.push({
            code: 'invalid-config',
            path: [...path, 'properties', 'inputFormat', field],
            message: `${field} 必须是布尔值`,
          })
        }
      }
    }
    const outputFormat =
      properties.outputFormat === null ? undefined : asObject(properties.outputFormat)
    if (properties.outputFormat !== undefined && properties.outputFormat !== null && !outputFormat) {
      issues.push({
        code: 'invalid-config',
        path: [...path, 'properties', 'outputFormat'],
        message: 'outputFormat 必须是对象或 null',
      })
    }
    if (outputFormat && outputFormat.supportsText !== undefined && typeof outputFormat.supportsText !== 'boolean') {
      issues.push({
        code: 'invalid-config',
        path: [...path, 'properties', 'outputFormat', 'supportsText'],
        message: 'supportsText 必须是布尔值',
      })
    }
  }
  const optionSpecs = config.optionSpecs === null ? undefined : asObject(config.optionSpecs)
  if (config.optionSpecs !== undefined && config.optionSpecs !== null && !optionSpecs) {
    issues.push({ code: 'invalid-config', path: [...path, 'optionSpecs'], message: 'optionSpecs 必须是对象或 null' })
  }
  if (optionSpecs) {
    const reasoning = optionSpecs.reasoningLevel === null ? undefined : asObject(optionSpecs.reasoningLevel)
    if (optionSpecs.reasoningLevel !== undefined && optionSpecs.reasoningLevel !== null && !reasoning) {
      issues.push({
        code: 'invalid-option-spec',
        path: [...path, 'optionSpecs', 'reasoningLevel'],
        message: 'reasoningLevel 必须是对象或 null',
      })
    }
    if (reasoning) {
      if (reasoning.values !== undefined) {
        if (
          !isStringArray(reasoning.values) ||
          new Set(reasoning.values).size !== reasoning.values.length
        ) {
          issues.push({
            code: 'invalid-option-spec',
            path: [...path, 'optionSpecs', 'reasoningLevel', 'values'],
            message: 'reasoningLevel.values 必须是非空、不重复的字符串数组',
          })
        }
      }
      if (reasoning.map !== undefined) {
        validateOptionMapExpression(reasoning.map, 'reasoningLevel', [...path, 'optionSpecs', 'reasoningLevel', 'map'], issues)
      }
    }
    const maxOutput = optionSpecs.maxOutputTokens === null ? undefined : asObject(optionSpecs.maxOutputTokens)
    if (optionSpecs.maxOutputTokens !== undefined && optionSpecs.maxOutputTokens !== null && !maxOutput) {
      issues.push({
        code: 'invalid-option-spec',
        path: [...path, 'optionSpecs', 'maxOutputTokens'],
        message: 'maxOutputTokens 必须是对象或 null',
      })
    }
    if (maxOutput) {
      if (
        maxOutput.max !== undefined &&
        (typeof maxOutput.max !== 'number' || !Number.isInteger(maxOutput.max) || maxOutput.max < 1)
      ) {
        issues.push({
          code: 'invalid-option-spec',
          path: [...path, 'optionSpecs', 'maxOutputTokens', 'max'],
          message: 'maxOutputTokens.max 必须是正整数',
        })
      }
      if (maxOutput.map !== undefined) {
        validateOptionMapExpression(maxOutput.map, 'maxOutputTokens', [...path, 'optionSpecs', 'maxOutputTokens', 'map'], issues)
      }
    }
  }
}

function validateOptionMapExpression(
  source: unknown,
  variableName: 'reasoningLevel' | 'maxOutputTokens',
  path: readonly string[],
  issues: CatalogIssue[],
): void {
  if (!isNonEmptyString(source)) {
    issues.push({ code: 'invalid-expression', path, message: '映射表达式必须是非空字符串' })
    return
  }
  try {
    compileModelOptionMap(source, variableName)
  } catch (error) {
    issues.push({
      code: 'invalid-expression',
      path,
      message: `映射表达式无法编译：${error instanceof Error ? error.message : String(error)}`,
    })
  }
}

function missing(path: readonly string[], field: string): CatalogIssue {
  return {
    code: 'required-field-missing',
    path: [...path, field],
    message: `缺少必填字段 ${[...path, field].join('.')}`,
  }
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.length > 0)
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/** ZCode 目录现存的接口类型；NovAI 补充文件新增 gemini（D2/D6）。 */
const CATALOG_API_TYPES = new Set([
  'anthropic-messages',
  'openai-chat-completions',
  'openai-responses',
  'gemini',
])

/** 校验完整规则组形状时的便捷收口（类型收窄用，无运行时行为）。 */
export type ValidatedBuiltinModelConfigRules = BuiltinModelConfigRulesData
