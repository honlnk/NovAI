import { getStorage, type Directory, type ProjectEntry } from '../fs/storage'

/**
 * 最近项目（《存储层抽离施工计划》核心决策 5）：规则留在引擎，存取随存储层走。
 *
 * 这里管的是产品规则——「最后一个项目」与「最近项目列表」各记一条、最多留 8 个、按打开时间倒序、
 * 刷新计数不动打开时间。记到哪儿、怎么记（浏览器里存的是目录句柄）归存储包的登记簿。
 */

const LAST_PROJECT_KEY = 'last-opened'
const MAX_RECENT_PROJECTS = 8

/** 登记簿里随记录存取的字段。旧记录可能缺两个计数，读取时统一兜底为 0。 */
export type LastProjectFields = {
  name: string
  rootName: string
  lastOpenedAt: string
  chapterCount?: number
  elementCount?: number
}

/** 一条记住的项目记录：登记簿里的键、项目编号和字段。目录句柄留在登记簿里，不经过这里。 */
export type RememberedProject = {
  key: typeof LAST_PROJECT_KEY | `project-${string}`
  projectId: string
  fields: LastProjectFields & Record<string, unknown>
}

export type LastProjectSummary = {
  projectId: string
  name: string
  rootName: string
  lastOpenedAt: string
  chapterCount: number
  elementCount: number
}

function projectKey(projectId: string): `project-${string}` {
  return `project-${projectId}`
}

/** 登记簿的一条记录，按引擎的字段来读：键、项目编号与字段原样来自登记簿。 */
function asRemembered(entry: ProjectEntry): RememberedProject {
  return entry as RememberedProject
}

function openedAt(record: RememberedProject): number {
  return new Date(String(record.fields.lastOpenedAt)).getTime()
}

export async function saveLastProject(input: {
  projectId: string
  name: string
  rootName: string
  fs: Directory
  chapterCount: number
  elementCount: number
}): Promise<void> {
  const storage = getStorage()
  const fields: LastProjectFields = {
    name: input.name,
    rootName: input.rootName,
    lastOpenedAt: new Date().toISOString(),
    chapterCount: input.chapterCount,
    elementCount: input.elementCount,
  }

  // 保存为最后一个项目
  await storage.rememberProject({ key: LAST_PROJECT_KEY, projectId: input.projectId, fields }, input.fs)
  // 保存到最近项目列表
  await storage.rememberProject({ key: projectKey(input.projectId), projectId: input.projectId, fields }, input.fs)

  // 清理超过限制的旧记录
  const recent = (await storage.listProjects()).filter((entry) => entry.key !== LAST_PROJECT_KEY)
  const overflow = recent.sort((a, b) => openedAt(asRemembered(b)) - openedAt(asRemembered(a))).slice(MAX_RECENT_PROJECTS)
  for (const entry of overflow) {
    await storage.forgetProject(entry.key)
  }
}

export async function readLastProject(): Promise<RememberedProject | null> {
  const entries = await getStorage().listProjects()
  const entry = entries.find((candidate) => candidate.key === LAST_PROJECT_KEY)
  return entry ? asRemembered(entry) : null
}

export async function readRecentProjects(): Promise<LastProjectSummary[]> {
  const entries = await getStorage().listProjects()

  // 过滤出最近项目记录（排除 last-opened），按时间倒序
  return entries
    .filter((entry) => entry.key !== LAST_PROJECT_KEY)
    .sort((a, b) => openedAt(asRemembered(b)) - openedAt(asRemembered(a)))
    .slice(0, MAX_RECENT_PROJECTS)
    .map((entry) => toLastProjectSummary(asRemembered(entry)))
}

export async function readRecentProject(projectId: string): Promise<RememberedProject | null> {
  const key = projectKey(projectId)
  const entries = await getStorage().listProjects()
  const entry = entries.find((candidate) => candidate.key === key)
  return entry ? asRemembered(entry) : null
}

/**
 * 重新打开一个记住的项目，拿回它的目录对象。
 * `requestAccess` 为真时没有权限就向用户请求（需要一次用户点击）；为假时只查询。
 * 没有权限、或记录已经不在了，返回 `null`。
 */
export async function openRememberedProject(
  record: RememberedProject,
  options: { requestAccess: boolean },
): Promise<Directory | null> {
  return getStorage().openProject(record, options)
}

export async function forgetLastProject(): Promise<void> {
  await getStorage().forgetProject(LAST_PROJECT_KEY)
}

export async function forgetRecentProject(projectId: string): Promise<void> {
  await getStorage().forgetProject(projectKey(projectId))
}

/**
 * 静默刷新某个项目的章节数与要素数，回写到 last-opened 与 project-${id} 两条记录。
 *
 * 与 saveLastProject 的关键区别：只覆盖 chapterCount/elementCount，
 * lastOpenedAt / name / rootName 等字段原样保留，避免刷新把项目
 * 全部顶到列表最前（破坏时间排序）。用于首页加载时对已有权限的项目做后台计数刷新。
 */
export async function updateRecentProjectCounts(
  projectId: string,
  chapterCount: number,
  elementCount: number,
): Promise<void> {
  const storage = getStorage()

  for (const entry of await storage.listProjects()) {
    // 只更新匹配该项目的记录（last-opened 可能指向别的项目），其余不动。
    if (entry.projectId !== projectId) {
      continue
    }

    // 重新存一遍要带着目录：目录权限已经没有了的记录保留旧值
    const directory = await storage.openProject(entry, { requestAccess: false })
    if (!directory) {
      continue
    }
    await storage.rememberProject(
      { ...entry, fields: { ...entry.fields, chapterCount, elementCount } },
      directory,
    )
  }
}

export function toLastProjectSummary(record: RememberedProject): LastProjectSummary {
  return {
    projectId: record.projectId,
    name: String(record.fields.name),
    rootName: String(record.fields.rootName),
    lastOpenedAt: String(record.fields.lastOpenedAt),
    chapterCount: record.fields.chapterCount ?? 0,
    elementCount: record.fields.elementCount ?? 0,
  }
}
