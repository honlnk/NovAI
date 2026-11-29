import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryDirectory, createMemoryStorage } from '@novai/storage'

import { setStorage, type Directory, type ProjectEntry, type Storage } from '../core/fs/storage'
import { writeAgentLog } from '../core/logging/agent-log'
import { ProjectPermissionRequiredError } from '../types/project'
import type { ProjectLoadProgress, ProjectLoadReporter } from '../types/project'

import { evictProjectSessions } from './agent-service'
import {
  createProject,
  deleteRecentProject,
  openProject,
  restoreLastProject,
  restoreRecentProject,
} from './project-service'

vi.mock('../core/logging/agent-log', () => ({
  writeAgentLog: vi.fn(async () => undefined),
}))

vi.mock('../core/agent/spill', () => ({
  sweepExpiredSpillFiles: vi.fn(async () => undefined),
}))

vi.mock('./agent-service', () => ({
  evictProjectSessions: vi.fn(),
}))

vi.mock('./environment-service', () => ({
  inspectBrowserEnvironment: vi.fn(() => ({
    usable: true,
    blocker: null,
    blockerMessage: '',
    userAgent: 'test',
  })),
}))

/* ---------- 测试基建：内存目录 + 内存登记簿 ---------- */

const PROJECT_ID = 'test-project'
const LAST_KEY = 'last-opened'
const PROJECT_KEY = `project-${PROJECT_ID}`
const REMEMBERED_AT = '2026-11-23T00:00:00.000Z'

/** 可直接打开的最小项目：配置、清单、系统提示词，外加一章正文。 */
const PROJECT_FILES = {
  'novel.config.json': JSON.stringify({
    project: { name: '第一本小说', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  }),
  '.novel/manifest.json': JSON.stringify({
    projectId: PROJECT_ID,
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastOpenedAt: '2026-01-01T00:00:00.000Z',
  }),
  'prompts/system.md': '# System Prompt',
  'chapters/chapter-001.md': '# 第一章',
}

let storage: Storage
let home: Directory
let root: Directory
/** 目录选择器的替身：交出哪个目录由各测试决定。 */
const pick = vi.fn<() => Promise<Directory>>()
/** 写记录的原函数（测试基建用它登记，不经过记顺序日志的替身）。 */
let rememberDirect: Storage['rememberProject']

/** 进度事件与关键副作用的先后顺序日志。 */
let order: string[]

/** 往登记簿里记一条记住的项目（默认是「第一本小说」，记在最近项目那条上）。 */
async function remember(options: { key?: string; projectId?: string; directory?: Directory } = {}) {
  await rememberDirect({
    key: options.key ?? PROJECT_KEY,
    projectId: options.projectId ?? PROJECT_ID,
    fields: { name: '第一本小说', rootName: 'novel', lastOpenedAt: REMEMBERED_AT, chapterCount: 0, elementCount: 0 },
  }, options.directory ?? root)
}

/** 默认登记状态：last-opened 与 project-<id> 两条都指向 root。 */
async function rememberRoot() {
  await remember()
  await remember({ key: LAST_KEY })
}

/** 登记簿里指定的那条记录；没有返回 undefined。 */
async function record(key: string): Promise<ProjectEntry | undefined> {
  return (await storage.listProjects()).find((entry) => entry.key === key)
}

async function seedProject() {
  for (const [path, content] of Object.entries(PROJECT_FILES)) {
    await root.writeText(path, content)
  }
}

function label(event: ProjectLoadProgress) {
  const detail = event.current === undefined ? '' : `:${event.current}`
  return `${event.phase}${detail}`
}

/** 执行动作并收集进度事件，同时把关键副作用记进顺序日志。 */
async function collect<T>(run: (onProgress: ProjectLoadReporter) => Promise<T>) {
  const events: ProjectLoadProgress[] = []
  const result = await run((event) => {
    events.push(event)
    order.push(label(event))
  })
  return { events, result }
}

/** `[from, from + 1, …, to]`。 */
function countUp(from: number, to: number) {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index)
}

type FileNode = { kind: 'file' | 'directory'; children?: FileNode[] }

function countNodes(nodes: FileNode[]): number {
  return nodes.reduce((sum, node) => sum + 1 + (node.children ? countNodes(node.children) : 0), 0)
}

/** 各段结构步骤上报的路径（与 `project-fs.test.ts` 的断言同源）。 */
const DIRECTORY_PATHS = [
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
]
const INSPECT_PATHS = [
  'novel.config.json',
  'novel.config.json',
  '.novel/manifest.json',
  '.novel/manifest.json',
  'prompts/system.md',
  'prompts/outlines',
  'chapters',
  'elements',
  '.novel',
]
const REPAIR_PATHS = [
  ...DIRECTORY_PATHS,
  'novel.config.json',
  '.novel/manifest.json',
  'prompts/system.md',
  'prompts/NovAI.md',
  'prompts/ELEMENT.md',
]
const CREATE_PATHS = [
  ...DIRECTORY_PATHS,
  'novel.config.json',
  '.novel/manifest.json',
  'prompts/system.md',
  'prompts/outlines/outline-001.md',
  'prompts/NovAI.md',
  'prompts/ELEMENT.md',
]
const LOAD_PATHS = ['prompts/scenes', 'novel.config.json', '.novel/manifest.json']

const ACTIVATE_EVENTS: ProjectLoadProgress[] = [
  { phase: 'activate', current: 1, total: 2 },
  { phase: 'activate', current: 2, total: 2, projectName: '第一本小说' },
]

beforeEach(async () => {
  vi.clearAllMocks()
  order = []
  storage = createMemoryStorage({ pick: () => pick() })
  setStorage(storage)
  home = createMemoryDirectory({ name: 'home' })
  root = await home.ensureSubdirectory('novel')
  pick.mockResolvedValue(root)

  vi.mocked(writeAgentLog).mockImplementation(async () => {
    order.push('writeAgentLog')
  })
  // 服务里的「保存记录」也记进顺序日志；测试基建登记走原函数，不进日志
  rememberDirect = storage.rememberProject.bind(storage)
  vi.spyOn(storage, 'rememberProject').mockImplementation(async (entry, directory) => {
    order.push(`remember:${entry.key}`)
    await rememberDirect(entry, directory)
  })
})

afterEach(() => {
  setStorage(undefined)
})

describe('openProject', () => {
  it('打开项目：等待授权 → 结构 0..29（体检 9 + 修复 17 + 读取 3）→ 扫描 → 即将完成两步', async () => {
    await seedProject()

    const { events, result } = await collect((onProgress) => openProject({ onProgress }))

    expect(pick).toHaveBeenCalledTimes(1)
    expect(events[0]).toEqual({ phase: 'permission' })
    const structure = events.filter((event) => event.phase === 'structure')
    expect(structure.map((event) => event.current)).toEqual(countUp(0, 29))
    expect(structure.every((event) => event.total === 29)).toBe(true)
    expect(structure.slice(1).map((event) => event.currentPath)).toEqual([
      ...INSPECT_PATHS,
      ...REPAIR_PATHS,
      ...LOAD_PATHS,
    ])

    // 结构阶段之后才是扫描（中间只隔一条开头的「等待授权」），扫描计数最终与文件树的节点数一致
    expect(events.findIndex((event) => event.phase === 'scan')).toBe(structure.length + 1)
    const lastScan = events.filter((event) => event.phase === 'scan').at(-1)
    expect((lastScan?.files ?? 0) + (lastScan?.directories ?? 0)).toBe(countNodes(result.files))

    expect(events.filter((event) => event.phase === 'activate')).toEqual(ACTIVATE_EVENTS)
    // 先后关系：保存两条记录 → 即将完成 1/2 → 写日志 → 即将完成 2/2
    expect(order.slice(-5)).toEqual([
      `remember:${LAST_KEY}`,
      `remember:${PROJECT_KEY}`,
      'activate:1',
      'writeAgentLog',
      'activate:2',
    ])
    // 记录带上项目名与章节数、要素数，打开时间换成现在
    for (const key of [LAST_KEY, PROJECT_KEY]) {
      expect(await record(key)).toMatchObject({
        projectId: PROJECT_ID,
        fields: { name: '第一本小说', rootName: 'novel', chapterCount: 1, elementCount: 0 },
      })
      expect((await record(key))?.fields.lastOpenedAt).not.toBe(REMEMBERED_AT)
    }
    expect(result.name).toBe('第一本小说')
  })

  it('不传回调时照常打开', async () => {
    await seedProject()

    await expect(openProject()).resolves.toMatchObject({ name: '第一本小说' })
  })
})

describe('restoreLastProject', () => {
  it('恢复上次项目：等待授权 → 结构 0..20（修复 17 + 读取 3）→ 扫描 → 即将完成两步', async () => {
    await seedProject()
    await rememberRoot()

    const { events, result } = await collect((onProgress) => restoreLastProject({ onProgress }))

    expect(events[0]).toEqual({ phase: 'permission' })
    const structure = events.filter((event) => event.phase === 'structure')
    expect(structure.map((event) => event.current)).toEqual(countUp(0, 20))
    expect(structure.every((event) => event.total === 20)).toBe(true)
    expect(structure.slice(1).map((event) => event.currentPath)).toEqual([...REPAIR_PATHS, ...LOAD_PATHS])
    expect(events.findIndex((event) => event.phase === 'scan')).toBe(structure.length + 1)
    expect(events.filter((event) => event.phase === 'activate')).toEqual(ACTIVATE_EVENTS)
    expect(result?.name).toBe('第一本小说')
    // 恢复时不用目录选择器，直接打开记住的目录
    expect(pick).not.toHaveBeenCalled()
  })

  it('没有记录：返回 null，不报进度、不碰目录', async () => {
    const openStored = vi.spyOn(storage, 'openProject')

    const { events, result } = await collect((onProgress) => restoreLastProject({ onProgress }))

    expect(result).toBeNull()
    expect(events).toEqual([])
    expect(openStored).not.toHaveBeenCalled()
  })

  it('未获授权（浏览器冷启动后的自动恢复）：抛类型化错误，不修复结构、不写记录', async () => {
    const locked = createMemoryDirectory({
      name: 'novel',
      access: false,
      files: { 'chapters/chapter-001.md': '# 第一章' },
    })
    await remember({ directory: locked })
    await remember({ key: LAST_KEY, directory: locked })

    const events: ProjectLoadProgress[] = []
    const attempt = restoreLastProject({ onProgress: (event) => events.push(event) })

    await expect(attempt).rejects.toBeInstanceOf(ProjectPermissionRequiredError)
    await expect(attempt).rejects.toMatchObject({ projectName: '第一本小说' })
    expect(events).toEqual([{ phase: 'permission' }])
    // 目录原样：缺失的必需目录没有被补建
    expect(await locked.list('')).toEqual([{ name: 'chapters', kind: 'directory' }])
    expect(storage.rememberProject).not.toHaveBeenCalled()
    expect(writeAgentLog).not.toHaveBeenCalled()
  })
})

describe('restoreRecentProject', () => {
  it('打开最近项目：等待授权 → 结构 0..20 → 扫描 → 即将完成两步', async () => {
    await seedProject()
    await remember()

    const { events, result } = await collect((onProgress) =>
      restoreRecentProject(PROJECT_ID, { onProgress }))

    expect(events[0]).toEqual({ phase: 'permission' })
    const structure = events.filter((event) => event.phase === 'structure')
    expect(structure.map((event) => event.current)).toEqual(countUp(0, 20))
    expect(structure.slice(1).map((event) => event.currentPath)).toEqual([...REPAIR_PATHS, ...LOAD_PATHS])
    expect(events.filter((event) => event.phase === 'activate')).toEqual(ACTIVATE_EVENTS)
    expect(result?.name).toBe('第一本小说')
  })

  it('没有记录：返回 null，不报进度', async () => {
    const { events, result } = await collect((onProgress) =>
      restoreRecentProject(PROJECT_ID, { onProgress }))

    expect(result).toBeNull()
    expect(events).toEqual([])
  })

  it('未获授权：抛带项目名的类型化错误，只报过等待授权', async () => {
    const locked = createMemoryDirectory({
      name: 'novel',
      access: false,
      files: { 'chapters/chapter-001.md': '# 第一章' },
    })
    await remember({ directory: locked })

    const events: ProjectLoadProgress[] = []
    const attempt = restoreRecentProject(PROJECT_ID, { onProgress: (event) => events.push(event) })

    await expect(attempt).rejects.toMatchObject({
      name: 'ProjectPermissionRequiredError',
      projectName: '第一本小说',
    })
    expect(events).toEqual([{ phase: 'permission' }])
    expect(await locked.list('')).toEqual([{ name: 'chapters', kind: 'directory' }])
  })
})

describe('createProject', () => {
  it('新建项目：等待授权 → 结构 0..21（创建 18 + 读取 3）→ 扫描 → 即将完成两步', async () => {
    const books = createMemoryDirectory({ name: 'books' })
    pick.mockResolvedValue(books)
    await remember({ key: LAST_KEY, projectId: 'old-project' })

    const { events, result } = await collect((onProgress) => createProject('我的小说', { onProgress }))

    expect(events[0]).toEqual({ phase: 'permission' })
    const structure = events.filter((event) => event.phase === 'structure')
    expect(structure.map((event) => event.current)).toEqual(countUp(0, 21))
    expect(structure.every((event) => event.total === 21)).toBe(true)
    expect(structure.slice(1, 19).map((event) => event.currentPath)).toEqual(CREATE_PATHS)
    expect(structure.slice(19).map((event) => event.currentPath)).toEqual(LOAD_PATHS)
    expect(events.findIndex((event) => event.phase === 'scan')).toBe(structure.length + 1)
    expect(events.filter((event) => event.phase === 'activate').at(-1)).toMatchObject({
      projectName: '我的小说',
    })
    expect(result.name).toBe('我的小说')
    expect(await books.list('')).toEqual([{ name: '我的小说', kind: 'directory' }])
    // 新项目成为「最后一个项目」
    const last = await record(LAST_KEY)
    expect(last?.projectId).not.toBe('old-project')
    expect(last?.fields.name).toBe('我的小说')
  })
})

describe('deleteRecentProject（同步删除本地目录）', () => {
  it('未获授权：取消删除，目录与记录都原样保留', async () => {
    const locked = createMemoryDirectory({ name: 'novel', access: false, files: PROJECT_FILES })
    await remember({ directory: locked })
    await remember({ key: LAST_KEY, directory: locked })

    await expect(deleteRecentProject(PROJECT_ID, { deleteDirectory: true }))
      .rejects.toThrow('没有获得项目目录读写权限')

    expect(await locked.stat('chapters/chapter-001.md')).not.toBeNull()
    expect(await record(PROJECT_KEY)).toBeDefined()
    expect(await record(LAST_KEY)).toBeDefined()
  })

  it('删除：删掉整个目录，再忘记记录（两条记录都清）', async () => {
    await seedProject()
    await rememberRoot()
    const removeSelf = vi.spyOn(root, 'removeSelf')

    await deleteRecentProject(PROJECT_ID, { deleteDirectory: true })

    expect(removeSelf).toHaveBeenCalledTimes(1)
    expect(await home.list('')).toEqual([])
    expect(await storage.listProjects()).toEqual([])
    expect(evictProjectSessions).toHaveBeenCalledWith(PROJECT_ID)
  })

  it('目录没有上一级、删不掉自身：报既有提示，不动任何文件、不忘记记录', async () => {
    const orphan = createMemoryDirectory({ name: 'novel', files: PROJECT_FILES })
    await remember({ directory: orphan })
    await remember({ key: LAST_KEY, directory: orphan })

    await expect(deleteRecentProject(PROJECT_ID, { deleteDirectory: true }))
      .rejects.toThrow('当前浏览器不支持直接删除已记住的项目目录')

    expect(await orphan.stat('chapters/chapter-001.md')).not.toBeNull()
    expect(await record(PROJECT_KEY)).toBeDefined()
    expect(await record(LAST_KEY)).toBeDefined()
  })

  it('只忘记记录（不删目录）：不碰目录、不请求权限', async () => {
    const locked = createMemoryDirectory({ name: 'novel', access: false, files: PROJECT_FILES })
    await remember({ directory: locked })
    const openStored = vi.spyOn(storage, 'openProject')

    await deleteRecentProject(PROJECT_ID)

    expect(openStored).not.toHaveBeenCalled()
    expect(await record(PROJECT_KEY)).toBeUndefined()
    expect(await locked.stat('chapters/chapter-001.md')).not.toBeNull()
  })

  it('删的不是「最后一个项目」：那条记录留着', async () => {
    await rememberRoot()
    await remember({ key: LAST_KEY, projectId: 'other-project' })

    await deleteRecentProject(PROJECT_ID)

    expect(await record(PROJECT_KEY)).toBeUndefined()
    expect((await record(LAST_KEY))?.projectId).toBe('other-project')
  })

  it('没有记录：不报错', async () => {
    await expect(deleteRecentProject('unknown-project')).resolves.toBeUndefined()
  })
})
