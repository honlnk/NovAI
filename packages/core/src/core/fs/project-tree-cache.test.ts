import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryStorage } from '@novai/storage'

import { listFilesInDirectory, loadProject, rescanProject } from './project-fs'
import {
  readProjectTextFile,
  removeProjectFile,
  toTestDirectory,
  writeProjectTextFile,
} from './test-support'
import { getProjectContentStamp } from './project-tree-cache'
import { buildElementReferenceIndex } from '../elements/reference-index'
import { sweepExpiredSpillFiles } from '../agent/spill'
import { AGENT_LOG_PATH, writeAgentLog } from '../logging/agent-log'
import { deleteSkill, importSkills, prepareSkillImport } from '../../services/skill-service'
import { setStorage } from './storage'
import { setRuntimeProject } from '../../services/project-runtime'

import type { TreeNode } from '../../types/project'

/**
 * 项目目录缓存（移动端 UI 适配优化计划施工日志「v2.1.4 发布与正式站真机验证」新发现第 2 项的修复）：
 * 安卓上经系统「选择文件夹」选中的真实目录每次操作要 55–110 毫秒，关系图谱、时间轴每次打开都
 * 重扫全树并重读全部要素文件，实测约 40 秒。慢存储上留用打开项目时的树、句柄与要素解析结果，
 * 应用自己的改动只补扫受影响的目录；快存储上行为与原先一致，每次都读磁盘。
 * 慢存储用「每次读时钟都前进 50 毫秒」模拟——判定线是单次操作平均 20 毫秒。
 */

afterEach(() => {
  vi.restoreAllMocks()
  setStorage(undefined)
})

function makeEveryOperationLookSlow(stepMs = 50) {
  let clock = 0
  return vi.spyOn(performance, 'now').mockImplementation(() => {
    clock += stepMs
    return clock
  })
}

function pathsOf(nodes: TreeNode[]): string[] {
  return nodes.flatMap((node) => [node.path, ...(node.kind === 'directory' ? pathsOf(node.children ?? []) : [])])
}

function directoriesOf(nodes: TreeNode[]): number {
  return nodes.reduce(
    (count, node) => count + (node.kind === 'directory' ? 1 + directoriesOf(node.children ?? []) : 0),
    0,
  )
}

function listings(root: MemoryRoot) {
  return root.__ops.filter((op) => op.type === 'values')
}

const listingGates = new Map<MemoryRoot, Map<string, { promise: Promise<void>; release: () => void }>>()

/** 让某个目录的第一次列举停住，直到 releaseListing：用来卡出「扫描进行到一半」的时刻。 */
function blockFirstListing(root: MemoryRoot, path: string) {
  let release!: () => void
  const gate = { promise: new Promise<void>((resolve) => { release = resolve }), release }
  const gates = listingGates.get(root) ?? new Map()
  gates.set(path, gate)
  listingGates.set(root, gates)

  let first = true
  root.__hooks.set(path, async () => {
    if (first) {
      first = false
      await gate.promise
    }
  })
}

function releaseListing(root: MemoryRoot, path: string) {
  listingGates.get(root)?.get(path)?.release()
}

describe('快存储：行为与没有缓存时一致', () => {
  it('每次重扫都读磁盘，外部新增的文件立刻可见；读取照旧逐级查找目录', async () => {
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))

    expect(toTestDirectory(root).isSlow()).toBe(false)

    writeSync(root, 'chapters/外部新增.txt', '外部')
    const tree = await rescanProject(project)
    expect(pathsOf(tree)).toContain('chapters/外部新增.txt')

    root.__ops.length = 0
    await readProjectTextFile(toTestDirectory(root), 'elements/characters/林澜.md')
    expect(root.__ops.map((op) => op.type)).toEqual([
      'getDirectoryHandle',
      'getDirectoryHandle',
      'getFileHandle',
      'getFile',
    ])
  })

  it('并发重扫各自读磁盘：后发起的一定看到它之前完成的写入', async () => {
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))
    // 第一次扫描列到 plans 时停住（chapters 已经列完）
    blockFirstListing(root, 'plans')
    root.__ops.length = 0

    const earlier = rescanProject(project)
    await vi.waitFor(() => expect(root.__ops.some((op) => op.type === 'values' && op.path === 'plans')).toBe(true))

    writeSync(root, 'chapters/外部.txt', '外部')
    const later = await rescanProject(project)
    expect(pathsOf(later)).toContain('chapters/外部.txt')

    releaseListing(root, 'plans')
    expect(pathsOf(await earlier)).not.toContain('chapters/外部.txt')
  })
})

describe('慢存储：目录树留用', () => {
  it('打开项目时判定为慢存储；没有改动时重扫不访问磁盘，返回的树是副本', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))

    expect(toTestDirectory(root).isSlow()).toBe(true)
    const scannedPaths = pathsOf(project.tree)

    root.__ops.length = 0
    const tree = await rescanProject(project)
    expect(root.__ops).toEqual([])
    expect(pathsOf(tree)).toEqual(scannedPaths)

    // 改动交出去的树不影响缓存里的树
    tree[0].name = '被调用方改坏'
    expect(pathsOf(await rescanProject(project))).toEqual(scannedPaths)
  })

  it('写入新文件后只重新列它所在的目录', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))

    root.__ops.length = 0
    await writeProjectTextFile(toTestDirectory(root), 'chapters/第002章-后续.txt', '正文')
    const tree = await rescanProject(project)

    expect(root.__ops.filter((op) => op.type === 'values')).toEqual([{ type: 'values', path: 'chapters' }])
    expect(pathsOf(tree)).toContain('chapters/第002章-后续.txt')
    expect(pathsOf(tree)).not.toContain('prompts/没有这一项')
  })

  it('写入时新建的多级目录：从树里已有的最近一级开始补，新目录整棵扫出来', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))

    root.__ops.length = 0
    await writeProjectTextFile(toTestDirectory(root), 'plans/卷二/支线/伏笔A.md', '正文')
    const tree = await rescanProject(project)

    expect(root.__ops.filter((op) => op.type === 'values').map((op) => op.path)).toEqual(['plans', 'plans/卷二', 'plans/卷二/支线'])
    expect(pathsOf(tree)).toEqual(expect.arrayContaining(['plans/卷二', 'plans/卷二/支线', 'plans/卷二/支线/伏笔A.md']))
  })

  it('改写已有的文件不改变目录列表：重扫不访问磁盘', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))

    root.__ops.length = 0
    await writeProjectTextFile(toTestDirectory(root), 'chapters/第001章-开端.txt', '改写后的正文')
    await rescanProject(project)

    expect(root.__ops.filter((op) => op.type === 'values')).toEqual([])
  })

  it('删除文件、移动文件：只重新列受影响的目录，消失的条目连同句柄一起丢弃', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))

    await toTestDirectory(root).move('plans/主线.md', 'plans/主线（改）.md')
    await removeProjectFile(toTestDirectory(root), 'chapters/第001章-开端.txt')
    await removeProjectFile(toTestDirectory(root), 'elements/characters/林澜.md')
    root.__ops.length = 0
    const tree = await rescanProject(project)

    expect(pathsOf(tree)).toEqual(expect.arrayContaining(['plans/主线（改）.md']))
    expect(pathsOf(tree)).not.toContain('plans/主线.md')
    expect(pathsOf(tree)).not.toContain('chapters/第001章-开端.txt')
    // plans 列一次（移动的新文件），chapters 列一次，elements/characters 列一次
    expect(root.__ops.filter((op) => op.type === 'values').map((op) => op.path).sort()).toEqual([
      'chapters',
      'elements/characters',
      'plans',
    ])
  })

  it('外部改动：默认看不到，要求磁盘真相时重新全量扫描', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))

    writeSync(root, 'chapters/外部新增.txt', '外部')
    expect(pathsOf(await rescanProject(project))).not.toContain('chapters/外部新增.txt')

    root.__ops.length = 0
    const fresh = await rescanProject(project, { fresh: true })
    expect(pathsOf(fresh)).toContain('chapters/外部新增.txt')
    // 根目录加每个目录各列一次
    expect(root.__ops.filter((op) => op.type === 'values')).toHaveLength(directoriesOf(fresh) + 1)

    // 全量扫描重新量了耗时，仍是慢存储；此后继续留用
    expect(toTestDirectory(root).isSlow()).toBe(true)
    root.__ops.length = 0
    await rescanProject(project)
    expect(root.__ops).toEqual([])
  })

  it('并发的两次重扫合用同一次补扫', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))

    await writeProjectTextFile(toTestDirectory(root), 'chapters/第002章-后续.txt', '正文')
    root.__ops.length = 0
    const [first, second] = await Promise.all([rescanProject(project), rescanProject(project)])

    expect(pathsOf(second)).toEqual(pathsOf(first))
    expect(root.__ops.filter((op) => op.type === 'values')).toHaveLength(1)
  })

  it('全量扫描期间发生的改动不会丢：下一次重扫补上', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))

    // chapters 排在最前面先被列完；列到 elements 时应用写了一个新章节
    root.__hooks.set('elements', async () => {
      root.__hooks.delete('elements')
      await writeProjectTextFile(toTestDirectory(root), 'chapters/扫描期间.txt', '正文')
    })
    const fresh = await rescanProject(project, { fresh: true })
    expect(pathsOf(fresh)).not.toContain('chapters/扫描期间.txt')

    expect(pathsOf(await rescanProject(project))).toContain('chapters/扫描期间.txt')
  })

  it('按路径读取直接用留用的句柄，不再逐级查找目录', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    await loadProject(toTestDirectory(root))

    root.__ops.length = 0
    await expect(readProjectTextFile(toTestDirectory(root), 'elements/characters/林澜.md')).resolves.toContain('林澜')
    expect(root.__ops).toEqual([{ type: 'getFile', path: 'elements/characters/林澜.md' }])
  })

  it('留用的句柄读不到文件时（外部删除后重建）改回逐级查找', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    await loadProject(toTestDirectory(root))

    removeSync(root, 'elements/characters/林澜.md')
    writeSync(root, 'elements/characters/林澜.md', '外部重建的内容')

    root.__ops.length = 0
    await expect(readProjectTextFile(toTestDirectory(root), 'elements/characters/林澜.md')).resolves.toBe('外部重建的内容')
    expect(root.__ops.map((op) => op.type)).toEqual([
      'getFile',
      'getDirectoryHandle',
      'getDirectoryHandle',
      'getFileHandle',
      'getFile',
    ])
  })

  it('补扫进行中时又写入：补扫接着补到没有待补目录为止，后发起的重扫不必再访问磁盘', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))
    blockFirstListing(root, 'chapters')

    await writeProjectTextFile(toTestDirectory(root), 'chapters/第002章-后续.txt', '正文')
    root.__ops.length = 0
    const earlier = rescanProject(project)
    await vi.waitFor(() => expect(listings(root)).toHaveLength(1))

    await writeProjectTextFile(toTestDirectory(root), 'chapters/第003章-再续.txt', '正文')
    const later = rescanProject(project)
    releaseListing(root, 'chapters')
    const [firstTree, secondTree] = await Promise.all([earlier, later])

    // 第一轮补扫没赶上第二条；同一轮里接着再列一次，两次调用都不漏
    const written = ['chapters/第002章-后续.txt', 'chapters/第003章-再续.txt']
    expect(pathsOf(firstTree)).toEqual(expect.arrayContaining(written))
    expect(pathsOf(secondTree)).toEqual(expect.arrayContaining(written))
    expect(listings(root).map((op) => op.path)).toEqual(['chapters', 'chapters'])
  })

  it('默认重扫不等进行中的全量扫描，照常补上自己的改动', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))
    blockFirstListing(root, 'plans')
    root.__ops.length = 0

    let freshDone = false
    const fresh = rescanProject(project, { fresh: true }).then((tree) => {
      freshDone = true
      return tree
    })
    await vi.waitFor(() => expect(root.__ops.some((op) => op.type === 'values' && op.path === 'plans')).toBe(true))

    await writeProjectTextFile(toTestDirectory(root), 'chapters/第002章-后续.txt', '正文')
    const tree = await rescanProject(project)
    expect(pathsOf(tree)).toContain('chapters/第002章-后续.txt')
    // 全量扫描还停在 plans 上，默认重扫没有等它
    expect(freshDone).toBe(false)
    expect(root.__ops.filter((op) => op.type === 'values').map((op) => op.path)).toEqual(['', '.novel', '.novel/sessions', 'prompts', 'chapters', 'elements', 'elements/characters', 'elements/locations', 'plans', 'chapters'])

    releaseListing(root, 'plans')
    await fresh
    expect(toTestDirectory(root).isSlow()).toBe(true)
  })

  it('写入直接用留用的父目录句柄', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    await loadProject(toTestDirectory(root))

    root.__ops.length = 0
    await writeProjectTextFile(toTestDirectory(root), 'elements/characters/林澜.md', '改写后的正文')
    expect(root.__ops.map((op) => op.type)).toEqual(['getFileHandle', 'createWritable', 'close'])
  })

  it('目录被外部删除后应用又写进去：目录重新出现，旧内容不再留在树里', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))

    removeSync(root, 'plans')
    await writeProjectTextFile(toTestDirectory(root), 'plans/支线.md', '正文')
    root.__ops.length = 0
    const tree = await rescanProject(project)

    expect(pathsOf(tree)).toEqual(expect.arrayContaining(['plans', 'plans/支线.md']))
    expect(pathsOf(tree)).not.toContain('plans/主线.md')
    // 写入时发现留用的 plans 句柄已失效，当场换成新目录的句柄：补扫只列 plans 一次
    expect(root.__ops.filter((op) => op.type === 'values').map((op) => op.path)).toEqual(['plans'])
  })

  it('补扫时留用的目录句柄已失效（外部删除后重建）：改列上一级，目录整棵重扫', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))

    await writeProjectTextFile(toTestDirectory(root), 'chapters/第002章-后续.txt', '正文')
    await writeProjectTextFile(toTestDirectory(root), 'plans/支线.md', '正文')
    // chapters 排在前面先补扫；轮到 plans 之前它被外部删掉重建
    root.__hooks.set('chapters', async () => {
      root.__hooks.delete('chapters')
      removeSync(root, 'plans')
      writeSync(root, 'plans/外部重建.md', '正文')
    })
    root.__ops.length = 0
    const tree = await rescanProject(project)

    expect(pathsOf(tree)).toEqual(expect.arrayContaining(['chapters/第002章-后续.txt', 'plans', 'plans/外部重建.md']))
    expect(pathsOf(tree)).not.toContain('plans/主线.md')
    expect(pathsOf(tree)).not.toContain('plans/支线.md')
    expect(root.__ops.filter((op) => op.type === 'values').map((op) => op.path)).toEqual(['chapters', 'plans', '', 'plans'])
  })

  it('列目录时留用的目录句柄已失效：这一次按不存在处理，下一次重新查找', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    await loadProject(toTestDirectory(root))

    removeSync(root, 'plans')
    root.__ops.length = 0
    await expect(listFilesInDirectory(toTestDirectory(root), 'plans')).resolves.toEqual([])
    expect(root.__ops.map((op) => op.type)).toEqual(['values'])

    writeSync(root, 'plans/外部重建.md', '正文')
    root.__ops.length = 0
    await expect(listFilesInDirectory(toTestDirectory(root), 'plans')).resolves.toEqual(['plans/外部重建.md'])
    expect(root.__ops.map((op) => op.type)).toEqual(['getDirectoryHandle', 'values'])
  })
})

describe('慢存储：不经写入接口的改动同样登记', () => {
  it('技能导入自建目录、删除技能整夹移除：树跟着变', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))
    setRuntimeProject(project)
    const source = createMemoryDirectory('技能包')
    writeSync(source, '写作助手/SKILL.md', '---\nname: 写作助手\n---\n')
    writeSync(source, '写作助手/scripts/check.py', 'print(1)')
    // 导入来源只认编号：先经存储对象「选」到它，再凭编号导入
    setStorage(createMemoryStorage({ pick: () => toTestDirectory(source) }))
    const preparation = await prepareSkillImport(project.id)

    await importSkills(project.id, preparation!.sourceId, ['写作助手'])
    const imported = await rescanProject(project)
    expect(pathsOf(imported)).toEqual(expect.arrayContaining([
      'skills',
      'skills/写作助手',
      'skills/写作助手/SKILL.md',
      'skills/写作助手/scripts',
      'skills/写作助手/scripts/check.py',
    ]))

    await deleteSkill(project.id, '写作助手')
    const deleted = await rescanProject(project)
    expect(pathsOf(deleted)).not.toContain('skills/写作助手')
    expect(pathsOf(deleted)).toContain('skills')
  })

  it('运行日志追加：新日志文件进树', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))

    await writeAgentLog(project, { level: 'info', event: 'test', message: '一条日志' })
    expect(pathsOf(await rescanProject(project))).toContain(AGENT_LOG_PATH)
  })

  it('启动清理删掉过期的溢写文件：树里随之消失', async () => {
    makeEveryOperationLookSlow()
    const root = seedProject()
    writeSync(root, '.novel/spill/过期.txt', '旧内容', 0)
    writeSync(root, '.novel/spill/保留.txt', '新内容')
    const project = await loadProject(toTestDirectory(root))
    expect(pathsOf(project.tree)).toContain('.novel/spill/过期.txt')

    expect(await sweepExpiredSpillFiles(project, Date.now())).toBe(1)
    const tree = await rescanProject(project)
    expect(pathsOf(tree)).not.toContain('.novel/spill/过期.txt')
    expect(pathsOf(tree)).toContain('.novel/spill/保留.txt')
  })
})

describe('慢存储：要素引用索引按文件留用', () => {
  async function openSlowProject() {
    makeEveryOperationLookSlow()
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))
    root.__ops.length = 0
    return { root, project, snapshot: { ...project, tree: await rescanProject(project) } }
  }

  function fileReads(root: MemoryRoot) {
    return root.__ops.filter((op) => op.type === 'getFile').map((op) => op.path)
  }

  it('再次构建不读文件；改过的那一个文件重读，其余留用', async () => {
    const { root, project, snapshot } = await openSlowProject()

    const first = await buildElementReferenceIndex(snapshot)
    expect(fileReads(root)).toHaveLength(2)
    expect(first.entries.map((entry) => entry.name)).toEqual(['林澜', '北境'])

    root.__ops.length = 0
    await buildElementReferenceIndex(snapshot)
    expect(fileReads(root)).toEqual([])

    await writeProjectTextFile(toTestDirectory(root), 'elements/characters/林澜.md', elementFile({ id: 'ELM-linlan0000', name: '林澜（改名）' }))
    root.__ops.length = 0
    const afterWrite = await buildElementReferenceIndex(snapshot)
    expect(fileReads(root)).toEqual(['elements/characters/林澜.md'])
    expect(afterWrite.entries.map((entry) => entry.name)).toEqual(['林澜（改名）', '北境'])
  })

  it('外部改动的要素文件要等磁盘真相：全量扫描后全部重读', async () => {
    const { root, project, snapshot } = await openSlowProject()
    await buildElementReferenceIndex(snapshot)

    writeSync(root, 'elements/locations/北境.md', elementFile({ type: 'location', name: '北境（外部改）' }))
    const stale = await buildElementReferenceIndex(snapshot)
    expect(stale.entries.map((entry) => entry.name)).toEqual(['林澜', '北境'])

    const stampBefore = getProjectContentStamp(toTestDirectory(root), 'elements/characters/林澜.md')
    const fresh = { ...project, tree: await rescanProject(project, { fresh: true }) }
    expect(getProjectContentStamp(toTestDirectory(root), 'elements/characters/林澜.md')).toBeGreaterThan(stampBefore)

    root.__ops.length = 0
    const refreshed = await buildElementReferenceIndex(fresh)
    expect(fileReads(root)).toHaveLength(2)
    expect(refreshed.entries.map((entry) => entry.name)).toEqual(['林澜', '北境（外部改）'])
  })

  it('读取失败的文件不留在缓存里，下次还会再试', async () => {
    const { root, snapshot } = await openSlowProject()

    removeSync(root, 'elements/locations/北境.md')
    const first = await buildElementReferenceIndex(snapshot)
    expect(first.issues).toEqual([expect.objectContaining({ kind: 'unreadable-file', sourcePath: 'elements/locations/北境.md' })])

    writeSync(root, 'elements/locations/北境.md', elementFile({ type: 'location', name: '北境' }))
    root.__ops.length = 0
    const second = await buildElementReferenceIndex(snapshot)
    expect(fileReads(root)).toEqual(['elements/locations/北境.md'])
    expect(second.issues).toEqual([])
  })
})

describe('快存储：要素引用索引每次都读文件', () => {
  it('外部改动的要素文件在下次构建时就能看到', async () => {
    const root = seedProject()
    const project = await loadProject(toTestDirectory(root))
    const snapshot = { ...project, tree: await rescanProject(project) }

    await buildElementReferenceIndex(snapshot)
    writeSync(root, 'elements/locations/北境.md', elementFile({ type: 'location', name: '北境（外部改）' }))
    const index = await buildElementReferenceIndex(snapshot)

    expect(index.entries.map((entry) => entry.name)).toEqual(['林澜', '北境（外部改）'])
  })
})

/* ---------- 内存文件系统（与 project-fs.test.ts 同款内联实现，另记操作日志） ---------- */

type Op = {
  type: 'values' | 'getDirectoryHandle' | 'getFileHandle' | 'getFile' | 'removeEntry' | 'createWritable' | 'close'
  path: string
}

type MemoryFileEntry = { kind: 'file'; name: string; content: string; lastModified: number; removed?: boolean }
type MemoryDirectoryEntry = { kind: 'directory'; name: string; entries: Map<string, MemoryEntry>; removed?: boolean }
type MemoryEntry = MemoryFileEntry | MemoryDirectoryEntry

type MemoryRoot = FileSystemDirectoryHandle & {
  __entry: MemoryDirectoryEntry
  __ops: Op[]
  /** 列某个目录之前执行的钩子（键为目录路径），用来模拟扫描期间的改动 */
  __hooks: Map<string, () => Promise<void>>
}

function createMemoryDirectory(name: string): MemoryRoot {
  const root = {
    kind: 'directory',
    name,
    __ops: [],
    __hooks: new Map<string, () => Promise<void>>(),
  } as unknown as MemoryRoot
  root.__entry = { kind: 'directory', name, entries: new Map() }
  return Object.assign(createDirectoryHandle(root.__entry, '', root), root)
}

function createDirectoryHandle(entry: MemoryDirectoryEntry, path: string, root: MemoryRoot): FileSystemDirectoryHandle {
  return {
    kind: 'directory',
    name: entry.name,
    async getDirectoryHandle(name: string, options?: FileSystemGetDirectoryOptions) {
      root.__ops.push({ type: 'getDirectoryHandle', path: join(path, name) })
      assertNotRemoved(entry)
      const current = entry.entries.get(name)

      if (current?.kind === 'directory') {
        return createDirectoryHandle(current, join(path, name), root)
      }
      if (current) {
        throw new DOMException(`Not a directory: ${name}`, 'TypeMismatchError')
      }
      if (!options?.create) {
        throw new DOMException(`Not found: ${name}`, 'NotFoundError')
      }

      const next: MemoryDirectoryEntry = { kind: 'directory', name, entries: new Map() }
      entry.entries.set(name, next)
      return createDirectoryHandle(next, join(path, name), root)
    },
    async getFileHandle(name: string, options?: FileSystemGetFileOptions) {
      root.__ops.push({ type: 'getFileHandle', path: join(path, name) })
      assertNotRemoved(entry)
      const current = entry.entries.get(name)

      if (current?.kind === 'file') {
        return createFileHandle(current, join(path, name), root)
      }
      if (current) {
        throw new DOMException(`Not a file: ${name}`, 'TypeMismatchError')
      }
      if (!options?.create) {
        throw new DOMException(`Not found: ${name}`, 'NotFoundError')
      }

      const next: MemoryFileEntry = { kind: 'file', name, content: '', lastModified: Date.now() }
      entry.entries.set(name, next)
      return createFileHandle(next, join(path, name), root)
    },
    async removeEntry(name: string) {
      root.__ops.push({ type: 'removeEntry', path: join(path, name) })
      assertNotRemoved(entry)
      const removed = entry.entries.get(name)
      if (!removed || !entry.entries.delete(name)) {
        throw new DOMException(`Not found: ${name}`, 'NotFoundError')
      }
      markRemoved(removed)
    },
    async *values() {
      root.__ops.push({ type: 'values', path })
      if (entry.removed) {
        throw new DOMException(`Not found: ${entry.name}`, 'NotFoundError')
      }
      // 列举取的是调用那一刻的快照：之后才写进来的条目不在这一次的结果里
      const snapshot = [...entry.entries.values()]
      await root.__hooks.get(path)?.()
      for (const child of snapshot) {
        yield child.kind === 'directory'
          ? createDirectoryHandle(child, join(path, child.name), root)
          : createFileHandle(child, join(path, child.name), root)
      }
    },
  } as unknown as FileSystemDirectoryHandle
}

function createFileHandle(entry: MemoryFileEntry, path: string, root: MemoryRoot): FileSystemFileHandle {
  return {
    kind: 'file',
    name: entry.name,
    async getFile() {
      root.__ops.push({ type: 'getFile', path })
      if (entry.removed) {
        throw new DOMException(`Not found: ${entry.name}`, 'NotFoundError')
      }
      return new File([entry.content], entry.name, { type: 'text/plain', lastModified: entry.lastModified })
    },
    async createWritable(options?: { keepExistingData?: boolean }) {
      root.__ops.push({ type: 'createWritable', path })
      let nextContent = options?.keepExistingData ? entry.content : ''
      let position: number | undefined
      return {
        async write(data: FileSystemWriteChunkType) {
          const text = typeof data === 'string' ? data : await new Blob([data]).text()
          if (position === undefined) {
            nextContent = text
            return
          }
          nextContent = nextContent.slice(0, position) + text + nextContent.slice(position + text.length)
          position += text.length
        },
        async seek(offset: number) {
          position = offset
        },
        async close() {
          root.__ops.push({ type: 'close', path })
          entry.content = nextContent
          entry.lastModified = Date.now()
        },
      } as FileSystemWritableFileStream
    },
  } as unknown as FileSystemFileHandle
}

function join(path: string, name: string) {
  return path === '' ? name : `${path}/${name}`
}

/** 已被删除的目录：应用手里的旧句柄此后一律读不到，与真实文件系统一致。 */
function assertNotRemoved(entry: MemoryDirectoryEntry) {
  if (entry.removed) {
    throw new DOMException(`Not found: ${entry.name}`, 'NotFoundError')
  }
}

function seedProject() {
  const root = createMemoryDirectory('novel')
  writeSync(root, 'novel.config.json', JSON.stringify({
    project: { name: '测试小说', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  }))
  writeSync(root, '.novel/manifest.json', JSON.stringify({
    projectId: 'test-project',
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastOpenedAt: '2026-01-01T00:00:00.000Z',
  }))
  writeSync(root, 'prompts/system.md', '# System Prompt')
  writeSync(root, 'chapters/第001章-开端.txt', '第一章正文')
  writeSync(root, 'elements/characters/林澜.md', elementFile({ id: 'ELM-linlan0000', name: '林澜', summary: '主角' }))
  writeSync(root, 'elements/locations/北境.md', elementFile({ type: 'location', id: 'ELM-beijing000', name: '北境' }))
  writeSync(root, 'plans/主线.md', '# 主线')
  writeSync(root, '.novel/sessions/s1.json', '{}')
  return root
}

/** 绕过应用接口直接改内存文件系统，模拟外部改动。 */
function writeSync(root: MemoryRoot, path: string, content: string, lastModified = Date.now()) {
  const segments = path.split('/').filter(Boolean)
  const fileName = segments.pop()
  if (!fileName) throw new Error(`Invalid file path: ${path}`)

  let current = root.__entry
  for (const segment of segments) {
    const existing = current.entries.get(segment)
    if (existing?.kind === 'file') throw new Error(`Not a directory: ${segment}`)
    if (existing) {
      current = existing
      continue
    }
    const next: MemoryDirectoryEntry = { kind: 'directory', name: segment, entries: new Map() }
    current.entries.set(segment, next)
    current = next
  }
  // 真实文件系统按路径认句柄：原样覆盖后，此前发给应用的句柄读到的也是新内容
  const existing = current.entries.get(fileName)
  if (existing?.kind === 'file') {
    Object.assign(existing, { content, lastModified })
    return
  }
  current.entries.set(fileName, { kind: 'file', name: fileName, content, lastModified })
}

/** 标记条目已被删除：此前发给应用的句柄此后读不到内容，与真实文件系统一致。 */
function markRemoved(entry: MemoryEntry) {
  entry.removed = true
  if (entry.kind === 'directory') {
    for (const child of entry.entries.values()) {
      markRemoved(child)
    }
  }
}

function removeSync(root: MemoryRoot, path: string) {
  const segments = path.split('/').filter(Boolean)
  const fileName = segments.pop()
  if (!fileName) throw new Error(`Invalid file path: ${path}`)

  let current = root.__entry
  for (const segment of segments) {
    const existing = current.entries.get(segment)
    if (existing?.kind !== 'directory') throw new Error(`Not a directory: ${segment}`)
    current = existing
  }
  const removed = current.entries.get(fileName)
  current.entries.delete(fileName)
  if (removed) {
    markRemoved(removed)
  }
}

function elementFile(options: { id?: string; type?: string; name: string; summary?: string }): string {
  return [
    '---',
    `id: ${options.id ?? ''}`,
    `type: ${options.type ?? 'character'}`,
    `name: ${options.name}`,
    `summary: ${options.summary ?? ''}`,
    '---',
    '',
    `# ${options.name}`,
  ].join('\n')
}
