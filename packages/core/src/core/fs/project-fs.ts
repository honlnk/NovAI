import { createDefaultConfig, createDefaultManifest, DEFAULT_CONFIG, DEFAULT_ELEMENT_SCHEMA, DEFAULT_OUTLINE_TEMPLATE, DEFAULT_SYSTEM_PROMPT, isElementManagerPermissionPreset, isForeshadowingStatusMode, isModelProtocol, isPermissionPreset, isReasoningEffort, isSearchProvider, MODEL_PROTOCOLS } from '../project/defaults'
import { modelCatalog } from '../model-catalog/catalog'
import { novaiApiTypeToCatalogType } from '../model-catalog/api-type'
import { normalizeBaseUrl } from '../ai/shared'
import type { ProviderConfig, ProviderModelEntry, ProviderModelManualConfig } from '../../types/project'
import { cloneTree, rescanProjectTree, scanProjectTree } from './project-tree-cache'
import { getStorage, isStorageError, type Directory, type StorageErrorCode } from './storage'

import type {
  ProjectInspection,
  ProjectLoadReporter,
  ProjectConfig,
  ProjectFileContent,
  ProjectManifest,
  ProjectSnapshot,
  RecentProject,
  TreeNode,
} from '../../types/project'

const TEXT_FILE_EXTENSIONS = ['.md', '.json', '.txt']
const REQUIRED_DIRECTORY_PATHS = [
  'chapters',
  'elements',
  'elements/characters',
  'elements/locations',
  'elements/entities',
  'elements/plots',
  'elements/worldbuilding',
  'prompts',
  'prompts/outlines',
  'plans',
  '.novel',
  '.novel/logs',
] as const

const OUTLINES_DIRECTORY = 'prompts/outlines'
const LEGACY_SCENES_DIRECTORY = 'prompts/scenes'

/** 列目录时遇到这几种错误码都按「目录不存在」处理（路径非法与指到文件上同样列不出东西） */
const MISSING_DIRECTORY_CODES = new Set<StorageErrorCode>(['not-found', 'type-mismatch', 'invalid-path'])

/**
 * 结构阶段各段的步数。服务层把多段拼成一个动作（如「打开项目」= 体检 + 修复 + 读取）时
 * 据此算总步数；各段的区间起点由调用方传入。
 */
const INSPECT_STEPS = 9
const REPAIR_DIRECTORY_STEPS = REQUIRED_DIRECTORY_PATHS.length
const REPAIR_FILE_STEPS = 5
const REPAIR_STEPS = REPAIR_DIRECTORY_STEPS + REPAIR_FILE_STEPS
const CREATE_FILE_STEPS = 6
const CREATE_STEPS = REPAIR_DIRECTORY_STEPS + CREATE_FILE_STEPS
const LOAD_STEPS = 3

export const STRUCTURE_STEP_COUNTS = {
  inspect: INSPECT_STEPS,
  repair: REPAIR_STEPS,
  create: CREATE_STEPS,
  load: LOAD_STEPS,
} as const

/** 本段在动作结构阶段中的位置：offset 为起点（已完成数从此起算），total 为动作的结构阶段总步数。 */
type StructureStepRange = { offset: number; total: number }

/**
 * 结构阶段的上报器：动作的第一段进入结构阶段时先报一次起点，之后每完成一步推进一次
 * ——步数反映真正做完的事。没有回调时全部是空操作。
 */
function createStructureReporter(onProgress: ProjectLoadReporter | undefined, range: StructureStepRange) {
  let current = range.offset

  const report = (currentPath?: string) => {
    onProgress?.({
      phase: 'structure',
      current,
      total: range.total,
      ...(currentPath === undefined ? {} : { currentPath }),
    })
  }

  if (range.offset === 0) {
    report()
  }

  return {
    step(currentPath: string) {
      current += 1
      report(currentPath)
    },
  }
}

/**
 * 创建一个新的小说项目目录，并写入最小可用的默认结构与配置文件。
 * 返回值会携带完整快照，调用方可以直接把它当作“当前项目”使用。
 */
export async function createProject(
  projectName: string,
  onProgress?: ProjectLoadReporter,
): Promise<ProjectSnapshot> {
  onProgress?.({ phase: 'permission' })
  const parent = await getStorage().pickDirectory({ mode: 'readwrite' })
  const total = CREATE_STEPS + LOAD_STEPS
  const structure = createStructureReporter(onProgress, { offset: 0, total })
  // 在选中的文件夹里建出 <项目名>/，以它为项目根
  const fs = await parent.ensureSubdirectory(projectName)
  const projectId = createProjectId()

  for (const directoryPath of REQUIRED_DIRECTORY_PATHS) {
    await fs.ensureDirectory(directoryPath)
    structure.step(directoryPath)
  }

  await writeJson(fs, 'novel.config.json', createDefaultConfig(projectName))
  structure.step('novel.config.json')
  await writeJson(fs, '.novel/manifest.json', createDefaultManifest(projectId))
  structure.step('.novel/manifest.json')
  await fs.writeText('prompts/system.md', DEFAULT_SYSTEM_PROMPT)
  structure.step('prompts/system.md')
  await fs.writeText('prompts/outlines/outline-001.md', DEFAULT_OUTLINE_TEMPLATE)
  structure.step('prompts/outlines/outline-001.md')
  // 项目记忆无默认模板（W2 起非空即注入为 user-role reminder）：新项目留空占位，
  // 内容交给 /生成项目记忆 或用户手写，避免「待补充」骨架每轮灌进上下文。
  await fs.writeText('prompts/NovAI.md', '')
  structure.step('prompts/NovAI.md')
  await fs.writeText('prompts/ELEMENT.md', DEFAULT_ELEMENT_SCHEMA)
  structure.step('prompts/ELEMENT.md')

  return loadProject(fs, onProgress, { offset: CREATE_STEPS, total })
}

/**
 * 检查一个目录是否满足 NovAI 最小项目结构。
 * 返回的 issues 会区分“文件缺失”和“文件存在但已损坏”两种情况，便于测试页决定是否提供修复入口。
 */
export async function inspectProject(
  fs: Directory,
  onProgress?: ProjectLoadReporter,
  stepRange: StructureStepRange = { offset: 0, total: INSPECT_STEPS },
): Promise<ProjectInspection> {
  const issues: ProjectInspection['issues'] = []
  const structure = createStructureReporter(onProgress, stepRange)

  // 配置和清单除了要存在，也要能成功解析，否则后续加载仍会失败。
  const hasConfig = await pathExists(fs, 'novel.config.json', 'file')
  structure.step('novel.config.json')

  if (!hasConfig) {
    issues.push('missing-config')
  } else if (!(await isJsonFileValid<ProjectConfig>(fs, 'novel.config.json'))) {
    issues.push('invalid-config')
  }
  structure.step('novel.config.json')

  const hasManifest = await pathExists(fs, '.novel/manifest.json', 'file')
  structure.step('.novel/manifest.json')

  if (!hasManifest) {
    issues.push('missing-manifest')
  } else if (!(await isJsonFileValid<ProjectManifest>(fs, '.novel/manifest.json'))) {
    issues.push('invalid-manifest')
  }
  structure.step('.novel/manifest.json')

  if (!(await pathExists(fs, 'prompts/system.md', 'file'))) {
    issues.push('missing-prompts-system')
  }
  structure.step('prompts/system.md')

  // 兼容旧目录：未迁移的旧项目仍是 prompts/scenes/（loadProject 会自动迁移），
  // 不能因此判损坏——两目录任一存在即通过。
  if (
    !(await pathExists(fs, OUTLINES_DIRECTORY, 'directory'))
    && !(await pathExists(fs, LEGACY_SCENES_DIRECTORY, 'directory'))
  ) {
    issues.push('missing-prompts-outlines')
  }
  structure.step(OUTLINES_DIRECTORY)

  if (!(await pathExists(fs, 'chapters', 'directory'))) {
    issues.push('missing-chapters')
  }
  structure.step('chapters')

  if (!(await hasRequiredElementDirectories(fs))) {
    issues.push('missing-elements')
  }
  structure.step('elements')

  if (!(await pathExists(fs, '.novel', 'directory'))) {
    issues.push('missing-internal-directory')
  }
  structure.step('.novel')

  return {
    rootName: fs.name,
    issues,
    canLoad: issues.length === 0,
  }
}

/**
 * 尝试把任意目录补齐为可加载的 NovAI 项目。
 * 它会创建缺失目录、补齐默认文件，并在配置/清单损坏时重建为可用内容。
 */
export async function repairProject(
  fs: Directory,
  onProgress?: ProjectLoadReporter,
  stepRange: StructureStepRange = { offset: 0, total: REPAIR_STEPS + LOAD_STEPS },
): Promise<ProjectSnapshot> {
  const structure = createStructureReporter(onProgress, stepRange)

  for (const directoryPath of REQUIRED_DIRECTORY_PATHS) {
    await fs.ensureDirectory(directoryPath)
    structure.step(directoryPath)
  }

  const hasConfig = await pathExists(fs, 'novel.config.json', 'file')
  const hasManifest = await pathExists(fs, '.novel/manifest.json', 'file')
  // 修复时优先保留已有项目名；只有缺失或为空时才回退到目录名。
  const repairedProjectName = await resolveProjectNameForRepair(fs)

  if (!hasConfig || !(await isJsonFileValid<ProjectConfig>(fs, 'novel.config.json'))) {
    await writeJson(fs, 'novel.config.json', createDefaultConfig(repairedProjectName))
  } else {
    const currentConfig = await readJson<ProjectConfig>(fs, 'novel.config.json')

    if (!currentConfig.project.name.trim()) {
      await writeJson(fs, 'novel.config.json', {
        ...currentConfig,
        project: {
          ...currentConfig.project,
          name: repairedProjectName,
          updatedAt: new Date().toISOString(),
        },
      })
    }
  }
  structure.step('novel.config.json')

  if (!hasManifest || !(await isJsonFileValid<ProjectManifest>(fs, '.novel/manifest.json'))) {
    await writeJson(fs, '.novel/manifest.json', createDefaultManifest(createProjectId()))
  }
  structure.step('.novel/manifest.json')

  if (!(await pathExists(fs, 'prompts/system.md', 'file'))) {
    await fs.writeText('prompts/system.md', DEFAULT_SYSTEM_PROMPT)
  }
  structure.step('prompts/system.md')

  // 项目总览 NovAI.md 缺失时补空占位（同新项目：无默认模板，非空即注入）。
  // 它是可选文件（缺失时读取返回空串，Agent 仍能正常工作），因此不纳入 inspectProject
  // 的强制检测项，只在这里温和补齐，避免给所有旧项目报“缺失”。
  if (!(await pathExists(fs, 'prompts/NovAI.md', 'file'))) {
    await fs.writeText('prompts/NovAI.md', '')
  }
  structure.step('prompts/NovAI.md')

  // 要素库规范 ELEMENT.md 缺失时补默认内容（要素管理员子代理的唯一注入文件，随要素园丁 Phase 1 引入）。
  // 与 NovAI.md 同策略：温和补齐、不覆盖用户已修改的版本、不纳入强制检测项。
  if (!(await pathExists(fs, 'prompts/ELEMENT.md', 'file'))) {
    await fs.writeText('prompts/ELEMENT.md', DEFAULT_ELEMENT_SCHEMA)
  }
  structure.step('prompts/ELEMENT.md')

  return loadProject(fs, onProgress, {
    offset: stepRange.offset + REPAIR_STEPS,
    total: stepRange.total,
  })
}

/**
 * 从一个已知合法的项目目录读取配置、清单和文件树，并组装成项目快照。
 * 这是测试页后续所有项目级操作的基础输入。
 *
 * W3 起打开旧项目时先做 scenes→outlines 迁移（幂等），config 的大纲路径前缀与
 * 旧字段名随迁移/归一化自动映射，用户文件只改名不动内容。
 */
export async function loadProject(
  fs: Directory,
  onProgress?: ProjectLoadReporter,
  stepRange: StructureStepRange = { offset: 0, total: LOAD_STEPS },
): Promise<ProjectSnapshot> {
  const structure = createStructureReporter(onProgress, stepRange)
  const migrated = await migrateScenesToOutlines(fs)
  structure.step(LEGACY_SCENES_DIRECTORY)
  const rawConfig = await readJson<ProjectConfig>(fs, 'novel.config.json')
  // 旧字段只要存在（哪怕值为 null）就触发写回——null 是合法的「未选大纲」，
  // 按真值判断会让已迁移项目的死字段永远留在盘上。
  const hasLegacyOutlineReference =
    (rawConfig.settings as { activeScenePromptPath?: unknown } | undefined)?.activeScenePromptPath !== undefined
  const config = normalizeProjectConfig(rawConfig)
  // 迁移过或 config 还带旧字段：把归一化结果写回盘（路径前缀已替换、旧字段名被丢弃）
  if (migrated || hasLegacyOutlineReference) {
    await writeJson(fs, 'novel.config.json', config)
  }
  structure.step('novel.config.json')
  const manifest = await readJson<ProjectManifest>(fs, '.novel/manifest.json')
  structure.step('.novel/manifest.json')
  const tree = cloneTree(await scanProjectTree(fs, onProgress))

  return {
    id: manifest.projectId,
    name: config.project.name || fs.name,
    rootName: fs.name,
    fs,
    config,
    manifest,
    tree,
    metadata: summarizeProject(tree, config, manifest),
  }
}

/**
 * 旧项目迁移（W3，幂等）：`prompts/scenes/` → `prompts/outlines/`。
 * 文件逐个搬移（内容不动）；目标同名冲突的文件留在原处不覆盖；scenes 目录搬空后删除，
 * 仍有残留（同名冲突）则保留。返回是否发生了搬移。
 */
async function migrateScenesToOutlines(fs: Directory): Promise<boolean> {
  if (!(await pathExists(fs, LEGACY_SCENES_DIRECTORY, 'directory'))) {
    return false
  }

  await fs.ensureDirectory(OUTLINES_DIRECTORY)
  const legacyFiles = await listFilesInDirectory(fs, LEGACY_SCENES_DIRECTORY)
  let movedAny = false
  for (const filePath of legacyFiles) {
    const targetPath = `${OUTLINES_DIRECTORY}/${filePath.slice(LEGACY_SCENES_DIRECTORY.length + 1)}`
    if (await pathExists(fs, targetPath, 'file')) {
      continue
    }
    await fs.move(filePath, targetPath)
    movedAny = true
  }

  // 搬空才删目录；仍有文件（同名冲突未搬）则保留，等用户处理
  const remaining = await listFilesInDirectory(fs, LEGACY_SCENES_DIRECTORY)
  if (remaining.length === 0) {
    await fs.remove(LEGACY_SCENES_DIRECTORY)
  }
  return movedAny
}

/**
 * 读取项目中的单个文本文件，并补充格式与更新时间信息，方便页面直接预览。
 */
export async function readProjectFile(snapshot: ProjectSnapshot, path: string): Promise<ProjectFileContent> {
  const file = await snapshot.fs.readTextWithStat(path)

  return {
    path,
    name: file.name,
    content: file.text,
    format: inferFormat(file.name),
    updatedAt: new Date(file.lastModified).toISOString(),
  }
}

/**
 * 重新扫描当前项目目录，返回最新文件树。
 * 适合在保存章节、修复目录后刷新测试页列表。
 *
 * 快存储上每次都读磁盘。慢存储（如安卓上经系统「选择文件夹」选中的真实目录）上留用打开
 * 项目时的树，应用自己的改动只补扫受影响的目录；要确认外部改动时传 `fresh`。
 */
export async function rescanProject(
  snapshot: ProjectSnapshot,
  options: { fresh?: boolean } = {},
): Promise<TreeNode[]> {
  return rescanProjectTree(snapshot.fs, options)
}

/**
 * 列出项目内某子目录下所有文件的相对路径（不递归子目录）。
 * 目录不存在时返回空数组，不抛错——调用方按「该目录无内容」处理即可。
 *
 * 相比 rescanProject 的全树扫描，这里只打开单个目标目录遍历，适合「只需要某个子目录文件清单」的场景
 * （如 .novel/sessions/ 下的会话列表），避免无关目录的开销。
 */
export async function listFilesInDirectory(
  fs: Directory,
  dirPath: string,
): Promise<string[]> {
  const prefix = dirPath.endsWith('/') ? dirPath : `${dirPath}/`

  try {
    const entries = await fs.list(dirPath)
    return entries.filter((entry) => entry.kind === 'file').map((entry) => `${prefix}${entry.name}`)
  } catch (error) {
    // 目录不存在（或路径非法、留用的句柄已随外部删除失效）视为空；其余错误（如没有权限）照旧上抛
    if (isStorageError(error) && MISSING_DIRECTORY_CODES.has(error.code)) {
      return []
    }
    throw error
  }
}

/**
 * 读取 `novel.config.json` 并返回当前项目配置。
 */
export async function readProjectConfig(fs: Directory): Promise<ProjectConfig> {
  return normalizeProjectConfig(await readJson<ProjectConfig>(fs, 'novel.config.json'))
}

/**
 * 写回 `novel.config.json`，并自动更新项目名兜底值与 `updatedAt` 时间。
 * 调用方只需要传入想保存的配置对象，不需要自己处理这些元信息。
 */
export async function writeProjectConfig(
  fs: Directory,
  config: ProjectConfig,
): Promise<ProjectConfig> {
  const normalizedConfig = normalizeProjectConfig(config)
  const nextConfig: ProjectConfig = {
    ...normalizedConfig,
    project: {
      ...normalizedConfig.project,
      name: normalizedConfig.project.name || fs.name,
      updatedAt: new Date().toISOString(),
    },
  }

  await writeJson(fs, 'novel.config.json', nextConfig)
  return nextConfig
}

/**
 * 配置归一化 + v1→v2 迁移（多模型接入计划 §7）。
 *
 * 迁移在读取时于内存完成，下次保存落盘为 version: 2，旧字段（`llm`、
 * `settings.conversationTokenLimit`）不再写回；重复读取结果一致（幂等）。
 */
function normalizeProjectConfig(config: ProjectConfig): ProjectConfig {
  // 旧字段 activeScenePromptPath（W3 前身）读入后即被新字段取代，写回时不再保留。
  const legacySettings = (config.settings ?? {}) as ProjectConfig['settings'] & {
    activeScenePromptPath?: unknown
    conversationTokenLimit?: unknown
  }
  const { activeScenePromptPath: legacyScenePromptPath, conversationTokenLimit: _legacyTokenLimit, ...settingsRest } = legacySettings
  void _legacyTokenLimit
  // v1 的 llm 段随迁移转为 models，写回不再保留（§7）
  const { llm: _legacyLlm, ...configRest } = config as typeof config & { llm?: unknown }
  void _legacyLlm

  const migratedModels = migrateLegacyModels(config)
  const models = migratedModels ?? normalizeModelsSection((config as { models?: ProjectConfig['models'] }).models)
  const elementManager = migratedModels
    ? migrateLegacyElementManager(config, models)
    : normalizeElementManagerConfig((config as { elementManager?: ProjectConfig['elementManager'] }).elementManager)
  return {
    ...DEFAULT_CONFIG,
    ...configRest,
    version: 2,
    project: {
      ...DEFAULT_CONFIG.project,
      ...config.project,
    },
    models,
    embedding: {
      ...DEFAULT_CONFIG.embedding,
      ...config.embedding,
    },
    rerank: {
      ...DEFAULT_CONFIG.rerank,
      ...config.rerank,
      topN: clampInt(config.rerank?.topN, 1, 50, DEFAULT_CONFIG.rerank.topN),
    },
    completion: {
      ...DEFAULT_CONFIG.completion,
      ...config.completion,
      debounceMs: clampInt(config.completion?.debounceMs, 200, 3000, DEFAULT_CONFIG.completion.debounceMs),
      maxTokens: clampInt(config.completion?.maxTokens, 16, 256, DEFAULT_CONFIG.completion.maxTokens),
    },
    search: {
      ...DEFAULT_CONFIG.search,
      ...config.search,
      // 非法档位值回退默认托管档（旧配置无此段时同样落到默认）
      provider: isSearchProvider(config.search?.provider)
        ? config.search.provider
        : DEFAULT_CONFIG.search.provider,
    },
    // 要素管理员覆盖块（D14 改引用模型）：块缺省 → undefined（全继承，零迁移）；
    // 引用指向缺失的供应商/模型时剔除该覆盖项回退继承，permissionPreset 非三档值剔除。
    elementManager,
    // 要素整理提醒块（入口重构 W3）：空模板/非法时间戳剔除；全空删块（回退默认模板）。
    elementReminder: normalizeElementReminderConfig(config.elementReminder),
    settings: {
      ...DEFAULT_CONFIG.settings,
      ...settingsRest,
      // conversationTokenLimit（v1 阈值）退役：不再归一化、不再写回
      ragCandidateLimit: clampInt(config.settings?.ragCandidateLimit, 1, 100, DEFAULT_CONFIG.settings.ragCandidateLimit),
      ragContextMaxItems: clampInt(config.settings?.ragContextMaxItems, 1, 50, DEFAULT_CONFIG.settings.ragContextMaxItems),
      compressionKeepRecentTurns: clampInt(config.settings?.compressionKeepRecentTurns, 1, 20, DEFAULT_CONFIG.settings.compressionKeepRecentTurns),
      // 权限档位：旧配置无此字段回填默认档；非法值同回退
      permissionPreset: isPermissionPreset(config.settings?.permissionPreset)
        ? config.settings.permissionPreset
        : DEFAULT_CONFIG.settings.permissionPreset,
      // 伏笔看板列模式（创作心智模块 §七）：旧配置无此字段回填默认 4 列；非法值同回退
      foreshadowingStatusMode: isForeshadowingStatusMode(config.settings?.foreshadowingStatusMode)
        ? config.settings.foreshadowingStatusMode
        : DEFAULT_CONFIG.settings.foreshadowingStatusMode,
      // 节奏卡偏差阈值（创作心智模块 §四）：旧配置无此字段回填 3；越界值夹回 1~10
      rhythmDeviationThreshold: clampInt(config.settings?.rhythmDeviationThreshold, 1, 10, DEFAULT_CONFIG.settings.rhythmDeviationThreshold),
      // agentMaxTurns：0=不限（现行默认）。恰为 8 是旧版出厂默认，视为需要迁移的旧值按 0 处理
      // （用户显式选过其他值如 5 的尊重保留）；缺字段/非法值回退 0。下次保存设置自然落盘为 0。
      agentMaxTurns: normalizeAgentMaxTurns(config.settings?.agentMaxTurns),
      // 大纲路径（W3 改名）：新字段优先，旧字段 activeScenePromptPath 读入映射；
      // prompts/scenes/ 前缀随归一化替换为 outlines/（幂等，旧值随读随映射不丢用户选择）
      activeOutlinePath: remapOutlinePath(
        settingsRest.activeOutlinePath
          ?? legacyScenePromptPath,
      ),
    },
  }
}

// ---------- models 段：v1 迁移与 v2 归一化 ----------

/** v1 配置特征：无 models 段但有 llm 段（新项目出厂即 v2，models 恒存在）。 */
function migrateLegacyModels(config: ProjectConfig): ProjectConfig['models'] | null {
  const raw = config as unknown as {
    models?: { providers?: unknown; selection?: unknown }
    llm?: { baseUrl?: unknown; apiKey?: unknown; model?: unknown; protocol?: unknown; reasoningEffort?: unknown }
    settings?: { conversationTokenLimit?: unknown }
  }
  if (raw.models?.providers !== undefined && raw.models.selection !== undefined) {
    return null
  }
  const llm = raw.llm
  if (!llm || typeof llm !== 'object') {
    return { providers: [], selection: null }
  }
  const baseUrl = typeof llm.baseUrl === 'string' ? llm.baseUrl.trim() : ''
  const apiKey = typeof llm.apiKey === 'string' ? llm.apiKey : ''
  const modelId = typeof llm.model === 'string' ? llm.model.trim() : ''
  const protocol = isModelProtocol(llm.protocol) ? llm.protocol : 'openai'

  const providers: ProviderConfig[] = []
  let selection: ProjectConfig['models']['selection'] = null
  if (baseUrl && modelId) {
    // 协议与服务地址同某个模板完全一致 → 取该模板（带模板 ID 与模板名）；否则建自定义供应商
    const catalogType = novaiApiTypeToCatalogType(protocol)
    const template = modelCatalog.templates.find(
      (candidate) => candidate.apiType === catalogType && normalizeBaseUrl(candidate.baseUrl) === normalizeBaseUrl(baseUrl),
    )
    const provider: ProviderConfig = template
      ? {
          providerId: template.templateId,
          templateId: template.templateId,
          name: template.nameZhCN,
          enabled: true,
          api: { type: protocol, baseUrl },
          apiKey,
          models: [buildMigratedModelEntry(modelId, raw.settings?.conversationTokenLimit)],
        }
      : {
          providerId: 'custom-provider',
          name: '自定义供应商',
          enabled: true,
          api: { type: protocol, baseUrl },
          apiKey,
          models: [buildMigratedModelEntry(modelId, raw.settings?.conversationTokenLimit)],
        }
    providers.push(provider)
    // reasoningEffort：off → disabled，其余原值；非法值丢弃（落到第一档）
    const reasoningLevel = isReasoningEffort(llm.reasoningEffort)
      ? legacyEffortToReasoningLevel(llm.reasoningEffort)
      : undefined
    selection = {
      providerId: provider.providerId,
      modelId,
      ...(reasoningLevel ? { reasoningLevel } : {}),
    }
  }
  return normalizeModelsSection({ providers, selection })
}

/** 迁移单个模型条目；旧阈值不等于出厂默认 12000 时写手动窗口 = 旧阈值 + 34000（D18）。 */
function buildMigratedModelEntry(modelId: string, legacyTokenLimit: unknown): ProviderModelEntry {
  const entry: ProviderModelEntry = {
    modelId,
    enabled: true,
    useRecommendedConfig: true,
    config: {},
  }
  const limit = typeof legacyTokenLimit === 'number' && Number.isFinite(legacyTokenLimit)
    ? Math.round(legacyTokenLimit)
    : undefined
  if (limit !== undefined && limit !== 12000) {
    entry.config = { contextWindow: limit + 34000 }
  }
  return entry
}

/**
 * elementManager.llm → elementManager.model（§7）：协议、地址、Key 与已有供应商一致
 * → 引用该供应商，缺这个模型就补一条；否则新建自定义供应商再引用。
 */
function migrateLegacyElementManager(config: ProjectConfig, models: ProjectConfig['models']): ProjectConfig['elementManager'] {
  const raw = config as unknown as {
    elementManager?: {
      llm?: { baseUrl?: unknown; apiKey?: unknown; model?: unknown; protocol?: unknown; reasoningEffort?: unknown }
      permissionPreset?: unknown
    }
  }
  const block = raw.elementManager
  const permissionPreset = isElementManagerPermissionPreset(block?.permissionPreset)
    ? block.permissionPreset
    : undefined
  const llm = block?.llm
  if (!llm || typeof llm !== 'object') {
    return permissionPreset ? { permissionPreset } : undefined
  }
  const baseUrl = typeof llm.baseUrl === 'string' ? llm.baseUrl.trim() : ''
  const apiKey = typeof llm.apiKey === 'string' ? llm.apiKey : ''
  const modelId = typeof llm.model === 'string' ? llm.model.trim() : ''
  if (!baseUrl || !modelId || !isModelProtocol(llm.protocol)) {
    return permissionPreset ? { permissionPreset } : undefined
  }

  const matched = models.providers.find(
    (candidate) =>
      candidate.api.type === llm.protocol
      && normalizeBaseUrl(candidate.api.baseUrl) === normalizeBaseUrl(baseUrl)
      && candidate.apiKey === apiKey,
  )
  let providerId: string
  if (matched) {
    providerId = matched.providerId
    if (!matched.models.some((entry) => entry.modelId === modelId)) {
      matched.models.push(buildMigratedModelEntry(modelId, undefined))
    }
  } else {
    const second: ProviderConfig = {
      providerId: 'custom-provider-element',
      name: models.providers.some((candidate) => candidate.name === '自定义供应商') ? '自定义供应商 2' : '自定义供应商',
      enabled: true,
      api: { type: llm.protocol, baseUrl },
      apiKey,
      models: [buildMigratedModelEntry(modelId, undefined)],
    }
    models.providers.push(second)
    providerId = second.providerId
  }
  const reasoningLevel = isReasoningEffort(llm.reasoningEffort)
    ? legacyEffortToReasoningLevel(llm.reasoningEffort)
    : undefined
  return {
    model: {
      providerId,
      modelId,
      ...(reasoningLevel ? { reasoningLevel } : {}),
    },
    ...(permissionPreset ? { permissionPreset } : {}),
  }
}

/** v2 models 段归一化：剔除非法条目（空模型 ID、非法接口类型、重复标识）、selection 指向缺失时清空。 */
function normalizeModelsSection(models: ProjectConfig['models'] | undefined): ProjectConfig['models'] {
  const providers: ProviderConfig[] = []
  const seenProviderIds = new Set<string>()
  for (const candidate of models?.providers ?? []) {
    if (!candidate || typeof candidate !== 'object') continue
    if (!isModelProtocol(candidate.api?.type)) continue
    if (typeof candidate.api?.baseUrl !== 'string' || !candidate.api.baseUrl.trim()) continue
    const providerId = typeof candidate.providerId === 'string' && candidate.providerId.trim()
      ? candidate.providerId
      : createProviderId(candidate.templateId)
    if (seenProviderIds.has(providerId)) continue
    seenProviderIds.add(providerId)
    const seenModelIds = new Set<string>()
    const entries: ProviderModelEntry[] = []
    for (const model of candidate.models ?? []) {
      if (!model || typeof model !== 'object') continue
      const modelId = typeof model.modelId === 'string' ? model.modelId.trim() : ''
      if (!modelId || seenModelIds.has(modelId)) continue
      seenModelIds.add(modelId)
      entries.push({
        modelId,
        enabled: model.enabled !== false,
        useRecommendedConfig: model.useRecommendedConfig !== false,
        config: normalizeModelManualConfig(model.config),
      })
    }
    providers.push({
      providerId,
      ...(typeof candidate.templateId === 'string' && candidate.templateId.trim() ? { templateId: candidate.templateId } : {}),
      name: typeof candidate.name === 'string' && candidate.name.trim() ? candidate.name : providerId,
      enabled: candidate.enabled !== false,
      api: { type: candidate.api.type, baseUrl: candidate.api.baseUrl },
      apiKey: typeof candidate.apiKey === 'string' ? candidate.apiKey : '',
      models: entries,
    })
  }

  const selection = models?.selection ?? null
  const selectionValid =
    selection
    && typeof selection.providerId === 'string'
    && typeof selection.modelId === 'string'
    && providers.some((candidate) => candidate.providerId === selection!.providerId
      && candidate.models.some((entry) => entry.modelId === selection!.modelId))
  return {
    providers,
    selection: selectionValid
      ? {
          providerId: selection!.providerId,
          modelId: selection!.modelId,
          ...(typeof selection!.reasoningLevel === 'string' && selection!.reasoningLevel ? { reasoningLevel: selection!.reasoningLevel } : {}),
        }
      : null,
  }
}

/** 手动配置归一化：只保留计划 §5.1 允许的字段；非法值剔除。 */
function normalizeModelManualConfig(config: ProviderModelManualConfig | undefined): ProviderModelManualConfig {
  if (!config || typeof config !== 'object') {
    return {}
  }
  const result: ProviderModelManualConfig = {}
  if (typeof config.contextWindow === 'number' && Number.isInteger(config.contextWindow) && config.contextWindow > 0) {
    result.contextWindow = config.contextWindow
  }
  if (config.maxOutputTokens && typeof config.maxOutputTokens === 'object') {
    const max = config.maxOutputTokens.max
    const map = config.maxOutputTokens.map
    if (typeof max === 'number' && Number.isInteger(max) && max > 0) {
      result.maxOutputTokens = { max, ...(typeof map === 'string' && map.trim() ? { map } : {}) }
    }
  }
  if (config.reasoningLevel && typeof config.reasoningLevel === 'object') {
    const values = config.reasoningLevel.values
    const map = config.reasoningLevel.map
    if (Array.isArray(values) && values.every((value) => typeof value === 'string' && value.trim())) {
      result.reasoningLevel = {
        values: [...values],
        ...(typeof map === 'string' && map.trim() ? { map } : {}),
      }
    } else if (typeof map === 'string' && map.trim()) {
      result.reasoningLevel = { map }
    }
  }
  if (config.inputFormat && typeof config.inputFormat === 'object') {
    const inputFormat: NonNullable<ProviderModelManualConfig['inputFormat']> = {}
    for (const field of ['supportsImage', 'supportsVideo', 'supportsPdf'] as const) {
      const value = config.inputFormat[field]
      if (typeof value === 'boolean') inputFormat[field] = value
    }
    if (Object.keys(inputFormat).length > 0) result.inputFormat = inputFormat
  }
  if (typeof config.enabled === 'boolean') {
    result.enabled = config.enabled
  }
  return result
}

function createProviderId(templateId?: string): string {
  const random = Math.random().toString(36).slice(2, 8)
  return templateId ? `${templateId}-${random}` : `provider-${Date.now()}-${random}`
}

/** v1 思考档位 → v2 目录档位（off → disabled，其余原值）。 */
function legacyEffortToReasoningLevel(effort: 'off' | 'low' | 'high' | 'max'): string {
  return effort === 'off' ? 'disabled' : effort
}

void MODEL_PROTOCOLS

/** prompts/scenes/ 路径前缀 → prompts/outlines/；空/非法值归一为 null。 */
function remapOutlinePath(path: unknown): string | null {
  if (typeof path !== 'string' || !path.trim()) {
    return null
  }
  return path.startsWith(LEGACY_SCENES_DIRECTORY)
    ? `${OUTLINES_DIRECTORY}${path.slice(LEGACY_SCENES_DIRECTORY.length)}`
    : path
}

/** agentMaxTurns 迁移 + 钳制：非有限数 → 0（默认）；8（旧版出厂默认）→ 0；其余钳到 0-50。 */
function normalizeAgentMaxTurns(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0
  }
  const rounded = Math.round(value)
  if (rounded === 8) {
    return 0
  }
  return Math.min(50, Math.max(0, rounded))
}

/**
 * 要素管理员覆盖块归一化（v2，D14）：块缺省/两覆盖项全被剔除 → undefined（全继承主 Agent）；
 * model 引用残缺（缺 providerId/modelId）剔除回退继承；permissionPreset 非三档值剔除。
 * 不主动写入默认值（零迁移）。
 */
function normalizeElementManagerConfig(elementManager: ProjectConfig['elementManager']): ProjectConfig['elementManager'] {
  if (!elementManager || typeof elementManager !== 'object') {
    return undefined
  }
  const model = normalizeElementManagerModel(elementManager.model)
  const permissionPreset = isElementManagerPermissionPreset(elementManager.permissionPreset)
    ? elementManager.permissionPreset
    : undefined
  if (!model && !permissionPreset) {
    return undefined
  }
  return {
    ...(model ? { model } : {}),
    ...(permissionPreset ? { permissionPreset } : {}),
  }
}

/**
 * 要素管理员模型引用校验：providerId/modelId 必须是非空字符串，reasoningLevel 非法剔除
 * （undefined = 跟随主 Agent 当前档位）。
 */
function normalizeElementManagerModel(
  model: NonNullable<ProjectConfig['elementManager']>['model'],
): NonNullable<ProjectConfig['elementManager']>['model'] {
  if (!model || typeof model !== 'object') {
    return undefined
  }
  const providerId = typeof model.providerId === 'string' ? model.providerId.trim() : ''
  const modelId = typeof model.modelId === 'string' ? model.modelId.trim() : ''
  if (!providerId || !modelId) {
    return undefined
  }
  return {
    providerId,
    modelId,
    ...(typeof model.reasoningLevel === 'string' && model.reasoningLevel.trim()
      ? { reasoningLevel: model.reasoningLevel }
      : {}),
  }
}

/**
 * 要素整理提醒块校验（入口重构 W3）：template 空白串剔除（回退默认模板）、
 * lastRemindedAt 非有限数剔除；两字段皆无 → 删块。
 */
function normalizeElementReminderConfig(
  elementReminder: ProjectConfig['elementReminder'],
): ProjectConfig['elementReminder'] {
  if (!elementReminder || typeof elementReminder !== 'object') {
    return undefined
  }
  const template = typeof elementReminder.template === 'string' && elementReminder.template.trim()
    ? elementReminder.template
    : undefined
  const lastRemindedAt = typeof elementReminder.lastRemindedAt === 'number' && Number.isFinite(elementReminder.lastRemindedAt)
    ? elementReminder.lastRemindedAt
    : undefined
  if (!template && lastRemindedAt === undefined) {
    return undefined
  }
  return {
    ...(template ? { template } : {}),
    ...(lastRemindedAt !== undefined ? { lastRemindedAt } : {}),
  }
}

/**
 * 数值配置钳制：UI 的 min/max 属性只影响步进按钮，手输/手改 JSON 可越界，且 v-model.number
 * 空值会产生 NaN。读写配置的收口处统一钳到合法区间；非有限数回退默认值。边界与设置面板一致。
 */
function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.min(max, Math.max(min, Math.round(value)))
}

async function hasRequiredElementDirectories(fs: Directory) {
  const elementDirectories = REQUIRED_DIRECTORY_PATHS.filter((path) => path === 'elements' || path.startsWith('elements/'))

  for (const directoryPath of elementDirectories) {
    if (!(await pathExists(fs, directoryPath, 'directory'))) {
      return false
    }
  }

  return true
}

/**
 * 读取项目中的 `prompts/system.md`。
 */
export async function readSystemPrompt(fs: Directory) {
  return fs.readText('prompts/system.md')
}

/**
 * 读取当前激活的写作大纲（`prompts/outlines/` 下文件）。
 * path 为空、不是 outlines/ 下文件或文件缺失时，返回空字符串，不抛错。
 */
export async function readOutlinePrompt(
  fs: Directory,
  path?: string | null,
): Promise<string> {
  const outlinePath = path?.trim()

  if (!outlinePath || !outlinePath.startsWith(`${OUTLINES_DIRECTORY}/`)) {
    return ''
  }

  try {
    return await fs.readText(outlinePath)
  } catch {
    return ''
  }
}

/**
 * 读取项目总览 `prompts/NovAI.md`。
 *
 * 该文件是项目级创作记忆，作用类似 Claude Code 的 CLAUDE.md：
 * 每轮 Agent 运行时注入到 system prompt，让模型知道“写到哪了、有哪些人物、哪些伏笔待回收”。
 * 文件缺失时返回空字符串，不抛错（旧项目或被删除的项目）。
 */
export async function readNovAiOverview(fs: Directory): Promise<string> {
  try {
    return await fs.readText('prompts/NovAI.md')
  } catch {
    return ''
  }
}

/**
 * 读取要素库规范 `prompts/ELEMENT.md`（要素管理员子代理的唯一注入文件）。
 *
 * 只注入要素管理员、不注入主 Agent（《要素园丁子代理设计》§7.4）；
 * 文件缺失时返回空字符串，不抛错——要素管理员 prompt 组装层会附「规范缺失」兜底提示。
 */
export async function readElementSchema(fs: Directory): Promise<string> {
  try {
    return await fs.readText('prompts/ELEMENT.md')
  } catch {
    return ''
  }
}

/**
 * 从文件树中找到第一个可直接预览的文本文件路径。
 * 适合项目激活时给测试页提供一个默认打开目标。
 */
export function findFirstReadableFile(tree: TreeNode[]): string | null {
  const stack = [...tree]

  while (stack.length > 0) {
    const current = stack.shift()

    if (!current) {
      continue
    }

    if (current.kind === 'file' && TEXT_FILE_EXTENSIONS.some((extension) => current.name.endsWith(extension))) {
      return current.path
    }

    if (current.children?.length) {
      stack.unshift(...current.children)
    }
  }

  return null
}

function inferFormat(name: string): ProjectFileContent['format'] {
  if (name.endsWith('.md')) {
    return 'markdown'
  }

  if (name.endsWith('.json')) {
    return 'json'
  }

  return 'text'
}

async function writeJson(fs: Directory, path: string, value: unknown) {
  await fs.writeText(path, JSON.stringify(value, null, 2))
}

async function readJson<T>(fs: Directory, path: string): Promise<T> {
  return JSON.parse(await fs.readText(path)) as T
}

async function pathExists(
  fs: Directory,
  path: string,
  kind: 'file' | 'directory',
) {
  try {
    const info = await fs.stat(path)
    return info?.kind === kind
  } catch {
    return false
  }
}

async function isJsonFileValid<T>(fs: Directory, path: string) {
  try {
    await readJson<T>(fs, path)
    return true
  } catch {
    return false
  }
}

async function resolveProjectNameForRepair(fs: Directory) {
  try {
    const config = await readJson<ProjectConfig>(fs, 'novel.config.json')
    const configName = config.project.name.trim()

    if (configName) {
      return configName
    }
  } catch {
    // Fall back to the directory name when config is missing or invalid.
  }

  return fs.name
}

function summarizeProject(
  tree: TreeNode[],
  config: ProjectConfig,
  manifest: ProjectManifest,
): RecentProject {
  const chapterDirectory = tree.find((node) => node.path === 'chapters')
  const elementDirectory = tree.find((node) => node.path === 'elements')
  const updatedAt = config.project.updatedAt || manifest.lastOpenedAt || new Date().toISOString()

  return {
    id: manifest.projectId,
    name: config.project.name,
    updatedAt,
    chapterCount: countFiles(chapterDirectory),
    elementCount: countFiles(elementDirectory),
    wordCount: 0,
  }
}

function countFiles(node?: TreeNode): number {
  if (!node) {
    return 0
  }

  if (node.kind === 'file') {
    return 1
  }

  return (node.children ?? []).reduce((total, child) => total + countFiles(child), 0)
}

function createProjectId() {
  const random = Math.random().toString(36).slice(2, 8)
  return `novel-${Date.now()}-${random}`
}
