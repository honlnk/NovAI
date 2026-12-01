import builtinRaw from './zcode-builtin.json?raw'
import supplementRaw from './novai-supplement.json?raw'
import { validateCatalogFile } from './validate'
import type {
  CatalogFileData,
  CatalogRule,
  ModelCatalogSnapshot,
  ProviderTemplateData,
  ProviderTemplateRuleData,
} from './types'

/**
 * 内置模型目录的加载与冻结快照（计划 §5.5）。
 *
 * 两个 JSON 以 ?raw 引入（模块加载时 JSON.parse 一次、手写校验一次，失败即抛错并
 * 指出首个问题——D4），快照在模块加载时构建并深度冻结。解析规则顺序：ZCode 四类
 * 规则在前，NovAI 补充规则（D2）追加在后；「账号供应商 × 模型」规则校验入库但
 * 不参与解析（计划 W0）。
 */

function parseCatalogFile(raw: string, fileName: string): CatalogFileData {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`模型目录 ${fileName} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  const issues = validateCatalogFile(parsed, fileName)
  if (issues.length > 0) {
    const first = issues[0]!
    throw new Error(
      `模型目录 ${fileName} 校验失败（共 ${issues.length} 个问题，首个：${first.message}，位置 ${first.path.join('.')}）`,
    )
  }
  return parsed as CatalogFileData
}

function buildRules(builtin: CatalogFileData, supplement: CatalogFileData): CatalogRule[] {
  const rules: CatalogRule[] = []
  const appendRules = (file: CatalogFileData, fileName: string): void => {
    const groups = file.config.modelConfigRules!
    for (const rule of groups.modelRules) {
      rules.push(Object.freeze({ layer: 'model', modelMatch: rule.modelMatch, config: rule.config }))
    }
    for (const rule of groups.modelApiRules) {
      rules.push(
        Object.freeze({
          layer: 'model-api',
          modelMatch: rule.modelMatch,
          apiTypeMatch: rule.apiTypeMatch,
          config: rule.config,
        }),
      )
    }
    for (const rule of groups.providerSiteRules) {
      rules.push(
        Object.freeze({
          layer: 'provider-site',
          modelMatch: rule.modelMatch,
          ...(rule.apiTypeMatch !== undefined ? { apiTypeMatch: rule.apiTypeMatch } : {}),
          baseUrlMatch: rule.baseUrlMatch,
          config: rule.config,
        }),
      )
    }
    for (const rule of groups.templateModelRules) {
      rules.push(
        Object.freeze({
          layer: 'template-model',
          templateId: rule.templateId,
          modelId: rule.modelId,
          config: rule.config,
        }),
      )
    }
    // 账号供应商 × 模型（builtinProviderModelRules）不参与解析；上面只校验过字段。
    void fileName
  }
  appendRules(builtin, 'zcode-builtin.json')
  appendRules(supplement, 'novai-supplement.json')
  return rules
}

function buildTemplates(builtin: CatalogFileData): ProviderTemplateData[] {
  const templateRules = builtin.config.providerConfigRules?.templateRules ?? []
  return templateRules.map((rule: ProviderTemplateRuleData) => {
    const access = rule.config.access ?? undefined
    return Object.freeze({
      templateId: rule.templateId,
      nameZhCN: rule.templateNameMap['zh-CN'],
      nameEnUS: rule.templateNameMap['en-US'],
      apiType: rule.config.api.type,
      baseUrl: rule.config.api.baseUrl,
      ...(access?.apiKeyManagementUrl ? { apiKeyManagementUrl: access.apiKeyManagementUrl } : {}),
      builtinModelIds: Object.freeze([...(rule.config.builtinModelIds ?? [])]),
    })
  })
}

function deepFreeze<T>(value: T): T {
  if (Array.isArray(value)) {
    value.forEach(deepFreeze)
    return Object.freeze(value)
  }
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze)
    return Object.freeze(value)
  }
  return value
}

function loadModelCatalog(): ModelCatalogSnapshot {
  const builtin = parseCatalogFile(builtinRaw, 'zcode-builtin.json')
  const supplement = parseCatalogFile(supplementRaw, 'novai-supplement.json')
  return deepFreeze({
    revision: builtin.revision,
    rules: buildRules(builtin, supplement),
    templates: buildTemplates(builtin),
  })
}

/** 冻结的目录快照：模块加载时校验并构建一次。 */
export const modelCatalog: ModelCatalogSnapshot = loadModelCatalog()
