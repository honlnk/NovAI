import {
  getStorage,
  isCancelledError,
  isNotFoundError,
  type Directory,
  type FileEntry,
} from '../core/fs/storage'
import { discoverSkills } from '../core/skills/discovery'
import {
  SKILLS_DIRECTORY,
  SKILL_FILE_NAME,
  SKILL_DESCRIPTION_MAX_LENGTH,
  type SkillDiagnostic,
} from '../core/skills/types'
import { requireRuntimeProject } from './project-runtime'
import type {
  BrokenSkillView,
  SkillImportCandidateView,
  SkillImportOutcomeView,
  SkillImportSourceView,
  SkillListView,
  SkillView,
} from './types'

/**
 * 技能服务（技能包 UI/UX 施工计划 §3.1）：服务层桥接——发现/诊断走领域层
 * `discoverSkills`，写操作走项目根目录对象的动作，不改领域层与 Agent 链路。
 *
 * 界面上的新建、导入、删除是作者本人操作（决策 9）：不走 AI 写入确认卡、
 * 不进变更账本；写操作后的项目文件刷新由调用方（UI store）按现有文件操作
 * 同一通道触发，技能列表随重算。改动由目录对象通知树缓存登记，这里不手工登记。
 */

/** 新建空白技能时目标文件夹已存在：不覆盖，调用方提示换个名字。 */
export class SkillFolderExistsError extends Error {
  readonly folderName: string

  constructor(folderName: string) {
    super(`已有同名技能 skills/${folderName}，请换个名字`)
    this.name = 'SkillFolderExistsError'
    this.folderName = folderName
  }
}

/** 导入扫描没有找到任何技能（所选文件夹及其一级子文件夹都没有 SKILL.md）。 */
export class SkillImportScanError extends Error {
  constructor() {
    super('所选文件夹里没有找到技能包（缺少 SKILL.md）')
    this.name = 'SkillImportScanError'
  }
}

/** 删除时技能文件夹不存在（可能已被 AI 或作者删除）。 */
export class SkillNotFoundError extends Error {
  readonly folderName: string

  constructor(folderName: string) {
    super(`技能 skills/${folderName} 不存在，可能已被删除，请刷新列表`)
    this.name = 'SkillNotFoundError'
    this.folderName = folderName
  }
}

/**
 * 导入来源已失效：编号不存在、已经释放，或者不是为这个项目准备的。
 * 界面拿到的只是一个编号，目录留在引擎里（《存储层抽离施工计划》§4.4）；让作者重新选一次文件夹。
 */
export class SkillImportSourceExpiredError extends Error {
  constructor() {
    super('导入来源已失效，请重新选择文件夹')
    this.name = 'SkillImportSourceExpiredError'
  }
}

/**
 * 技能列表（§3.1 listSkills）：合格技能 + 被跳过的 broken 技能。
 * warning 级诊断按 skillName 归到对应技能行；error 级（技能被跳过）按文件夹名归入 broken。
 */
export async function listSkills(projectId: string): Promise<SkillListView> {
  const project = requireRuntimeProject(projectId)
  const outcome = await discoverSkills(project)

  const skillViews = new Map<string, SkillView>(
    outcome.skills.map((skill) => [
      skill.name,
      {
        name: skill.name,
        ...(skill.displayName ? { displayName: skill.displayName } : {}),
        description: skill.description,
        ...(skill.whenToUse ? { whenToUse: skill.whenToUse } : {}),
        directory: skill.directory,
        skillFilePath: skill.skillFilePath,
        files: skill.files.map((file) => ({ ...file })),
        ...(skill.filesOmitted !== undefined ? { filesOmitted: skill.filesOmitted } : {}),
        warnings: [],
      },
    ]),
  )

  const broken: BrokenSkillView[] = []
  const brokenNames = new Set<string>()
  for (const diagnostic of outcome.diagnostics) {
    const skillName = diagnostic.skillName ?? ''
    if (diagnostic.severity === 'warning') {
      skillViews.get(skillName)?.warnings.push({ code: diagnostic.code, message: diagnostic.message })
      continue
    }
    // error 级：技能被跳过 → broken（一个文件夹只发一条 error，去重防御）
    if (!skillName || brokenNames.has(skillName)) {
      continue
    }
    brokenNames.add(skillName)
    broken.push({
      name: skillName,
      directory: `${SKILLS_DIRECTORY}/${skillName}`,
      reason: humanizeBrokenReason(diagnostic),
      code: diagnostic.code,
      ...(diagnostic.path ? { skillFilePath: diagnostic.path } : {}),
    })
  }

  return { skills: [...skillViews.values()], broken }
}

/** error 级诊断 → 人话原因 + 修复提示（决策 8：写作者要的是「怎么修」）。 */
function humanizeBrokenReason(diagnostic: SkillDiagnostic): string {
  switch (diagnostic.code) {
    case 'skill_missing_description':
      return '缺少描述，AI 看不到这个技能。打开 SKILL.md 补上 description 即可'
    case 'skill_description_too_long':
      return `描述超过 ${SKILL_DESCRIPTION_MAX_LENGTH} 字，AI 看不到这个技能。打开 SKILL.md 把 description 压缩到一句话`
    case 'skill_invalid_frontmatter':
      return 'SKILL.md 的 frontmatter 缺少闭合分隔线，AI 看不到这个技能。打开 SKILL.md 修正（--- 开头的元信息块需要再一行 --- 结束）'
    case 'skill_read_failed':
      return `SKILL.md 读取失败（${diagnostic.message}），AI 看不到这个技能`
    default:
      return diagnostic.message
  }
}

/**
 * 新建空白技能（§3.4 模板）：写 `skills/<folderName>/SKILL.md`。
 * 文件夹已存在报 SkillFolderExistsError，不覆盖。模板 description 是占位文字，
 * 不改也合格（作者自负其责，列表上能看到）。
 */
export async function createBlankSkill(projectId: string, folderName: string): Promise<void> {
  const project = requireRuntimeProject(projectId)
  const name = assertSkillFolderName(folderName)

  const fs = project.fs
  if (await directoryExists(fs, `${SKILLS_DIRECTORY}/${name}`)) {
    throw new SkillFolderExistsError(name)
  }

  await fs.writeText(`${SKILLS_DIRECTORY}/${name}/${SKILL_FILE_NAME}`, blankSkillTemplate(name))
}

function blankSkillTemplate(name: string): string {
  return `---
name: ${name}
description: 一句话说明这个技能做什么、什么时候该用（AI 靠这句话决定是否加载）
---

# ${name}

## 适用场景

## 方法步骤

1.

## 注意事项
`
}

/* ---------- 导入（决策 12：令牌） ---------- */

/**
 * 待导入的来源登记表（《存储层抽离施工计划》§4.4）：编号 → 它是为哪个项目准备的、来源目录。
 * 同一个项目只保留一个没释放的来源：新的准备动作顶掉上一个。
 */
const importSources = new Map<string, { projectId: string; source: Directory }>()
const latestSourceOfProject = new Map<string, string>()

/**
 * 准备一次导入：弹出目录选择器（只读）、扫描来源、登记来源。
 * 返回来源编号与扫描结果，界面只拿编号；用户取消返回 `null`。没有技能包抛 SkillImportScanError。
 */
export async function prepareSkillImport(projectId: string): Promise<SkillImportSourceView | null> {
  requireRuntimeProject(projectId)

  let source: Directory
  try {
    source = await getStorage().pickDirectory({ mode: 'read' })
  } catch (error) {
    if (isCancelledError(error)) {
      return null
    }
    throw error
  }

  const scan = await scanSource(projectId, source)
  return { sourceId: registerImportSource(projectId, source), sourceName: source.name, ...scan }
}

/**
 * 导入（§3.1 importSkills）：按来源编号把选中的候选逐个整体复制为 `skills/<文件夹名>/`。
 * 只复制、不解析、不执行；脚本文件原样复制（清单里标已忽略是发现层的事）。
 * 目标已存在跳过并标 exists（本期不做覆盖/合并）；文件数超清单上限照样复制。
 */
export async function importSkills(
  projectId: string,
  sourceId: string,
  folderNames: string[],
): Promise<SkillImportOutcomeView> {
  const project = requireRuntimeProject(projectId)
  if (folderNames.length === 0) {
    return { imported: [], skipped: [] }
  }

  const registered = importSources.get(sourceId)
  if (!registered || registered.projectId !== projectId) {
    throw new SkillImportSourceExpiredError()
  }

  const source = registered.source
  const fs = project.fs
  const rootIsSkill = hasSkillFile(await source.list(''))
  await fs.ensureDirectory(SKILLS_DIRECTORY)

  const outcome: SkillImportOutcomeView = { imported: [], skipped: [] }
  for (const folderName of folderNames) {
    // 单技能模式源是根本身（folderName 即根名）；合集模式源是一级子文件夹
    const from = rootIsSkill ? '' : assertSkillFolderName(folderName)
    const to = `${SKILLS_DIRECTORY}/${folderName}`

    if (await directoryExists(fs, to)) {
      outcome.skipped.push({ folderName, reason: 'exists' })
      continue
    }
    await fs.copyFrom(source, from, to, { skip: (_, entry) => entry.name.startsWith('.') })
    outcome.imported.push(folderName)
  }
  return outcome
}

/** 释放来源：单技能导入完成后、合集对话框关闭时调用。释放后编号作废。 */
export function releaseSkillImport(sourceId: string): void {
  const registered = importSources.get(sourceId)
  if (!registered) {
    return
  }
  importSources.delete(sourceId)
  if (latestSourceOfProject.get(registered.projectId) === sourceId) {
    latestSourceOfProject.delete(registered.projectId)
  }
}

function registerImportSource(projectId: string, source: Directory): string {
  // 新的准备动作顶掉该项目上一个没释放的来源
  const previous = latestSourceOfProject.get(projectId)
  if (previous !== undefined) {
    importSources.delete(previous)
  }

  const random = Math.random().toString(36).slice(2, 10)
  const sourceId = `skill-import-${Date.now()}-${random}`
  importSources.set(sourceId, { projectId, source })
  latestSourceOfProject.set(projectId, sourceId)
  return sourceId
}

/** 导入来源扫描：根下有 SKILL.md → 单技能；否则扫描一级子文件夹，含 SKILL.md 的为候选。两者都不是抛 SkillImportScanError。 */
async function scanSource(
  projectId: string,
  source: Directory,
): Promise<Pick<SkillImportSourceView, 'mode' | 'candidates'>> {
  requireRuntimeProject(projectId)
  const rootEntries = await source.list('')

  if (hasSkillFile(rootEntries)) {
    return {
      mode: 'single',
      candidates: [await toCandidate(projectId, source.name)],
    }
  }

  const candidates: SkillImportCandidateView[] = []
  for (const entry of rootEntries) {
    if (entry.kind !== 'directory' || entry.name.startsWith('.')) {
      continue
    }
    if (await hasSkillFileIn(source, entry.name)) {
      candidates.push(await toCandidate(projectId, entry.name))
    }
  }

  if (candidates.length === 0) {
    throw new SkillImportScanError()
  }
  return { mode: 'collection', candidates }
}

async function toCandidate(projectId: string, folderName: string): Promise<SkillImportCandidateView> {
  const project = requireRuntimeProject(projectId)
  return { folderName, hasConflict: await directoryExists(project.fs, `${SKILLS_DIRECTORY}/${folderName}`) }
}

/** 删除技能：整夹删除 `skills/<name>/`，不可撤销、不进回收站（决策 9，二次确认由 UI 承担）。 */
export async function deleteSkill(projectId: string, name: string): Promise<void> {
  const project = requireRuntimeProject(projectId)
  const folderName = assertSkillFolderName(name)

  try {
    await project.fs.remove(`${SKILLS_DIRECTORY}/${folderName}`, { recursive: true })
  } catch (error) {
    if (isNotFoundError(error)) {
      throw new SkillNotFoundError(folderName)
    }
    throw error
  }
}

/* ---------- 内部工具 ---------- */

/** 技能文件夹名单段校验：非空、单段（无 /）、不以点开头。 */
function assertSkillFolderName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.startsWith('.')) {
    throw new Error(`技能名不合法：${name}（需要是单个文件夹名，不能以点开头）`)
  }
  return trimmed
}

/** 目录列表里是否有大小写精确的 SKILL.md（与发现层口径一致）。 */
function hasSkillFile(entries: FileEntry[]): boolean {
  return entries.some((entry) => entry.kind === 'file' && entry.name === SKILL_FILE_NAME)
}

/** 列一个文件夹看里面有没有 SKILL.md；读不到（没有权限等）按没有处理。 */
async function hasSkillFileIn(source: Directory, path: string): Promise<boolean> {
  try {
    return hasSkillFile(await source.list(path))
  } catch {
    return false
  }
}

/** 路径是否是一个存在的目录。 */
async function directoryExists(fs: Directory, path: string): Promise<boolean> {
  return (await fs.stat(path))?.kind === 'directory'
}
