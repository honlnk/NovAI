/**
 * NovAI 协议名 → ZCode 目录接口类型（多模型接入计划 D6）。
 * 目录规则匹配始终用目录接口类型；协议名只出现在项目配置与界面上。
 */
const NOVAI_PROTOCOL_TO_CATALOG_TYPE = {
  openai: 'openai-chat-completions',
  'openai-responses': 'openai-responses',
  anthropic: 'anthropic-messages',
  gemini: 'gemini',
} as const

export type NovaiApiType = keyof typeof NOVAI_PROTOCOL_TO_CATALOG_TYPE

export function novaiApiTypeToCatalogType(apiType: NovaiApiType): string {
  return NOVAI_PROTOCOL_TO_CATALOG_TYPE[apiType]
}

export function isNovaiApiType(value: string): value is NovaiApiType {
  return value in NOVAI_PROTOCOL_TO_CATALOG_TYPE
}

/** 目录接口类型 → NovAI 协议名；未知类型保守归到 openai 兼容。 */
export function catalogTypeToNovaiApiType(catalogType: string): NovaiApiType {
  for (const [novaiType, catalog] of Object.entries(NOVAI_PROTOCOL_TO_CATALOG_TYPE)) {
    if (catalog === catalogType) return novaiType as NovaiApiType
  }
  return 'openai'
}
