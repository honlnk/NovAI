import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryDirectory, createMemoryStorage, StorageError } from '@novai/storage'

import type { Directory } from './storage'
import { listFilesInDirectory, loadProject, rescanProject } from './project-fs'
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
 * 重扫全树并重读全部要素文件，实测约 40 秒。慢存储上留用打开项目时的树与要素解析结果，
 * 应用自己的改动只补扫受影响的目录；快存储上行为与原先一致，每次都读磁盘。
 *
 * 磁盘是存储包的内存实现，慢存储用它的 `slow` 开关造。有没有访问磁盘、列了哪些目录，
 * 看目录对象上读类动作的调用记录。留用句柄、按句柄读写是浏览器后端的事，由存储包自己的测试盯着。
 */

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  setStorage(undefined)
})

function pathsOf(nodes: TreeNode[]): string[] {
  return nodes.flatMap((node) => [node.path, ...(node.kind === 'directory' ? pathsOf(node.children ?? []) : [])])
}

function directoriesOf(nodes: TreeNode[]): number {
  return nodes.reduce(
    (count, node) => count + (node.kind === 'directory' ? 1 + directoriesOf(node.children ?? []) : 0),
    0,
  )
}

/**
 * 盯住目录对象的读类动作，记下每一次调用。列目录这一步可以插入钩子：列举取的是调用那一刻的快照，
 * 快照之后才写进来的条目不在这一次的结果里——与真实文件系统一致。
 */
function watchDisk(fs: Directory) {
  const listed: string[] = []
  /** 列某个目录之后执行一次的钩子（键为目录路径），用来模拟扫描期间的改动 */
  const hooks = new Map<string, () => Promise<void>>()
  /** 列举时要停住的目录：只停第一次 */
  const gates = new Map<string, { promise: Promise<void>; release: () => void }>()
  /** 下一次列举时要报「不存在」的目录 */
  const missing = new Set<string>()

  const list = fs.list.bind(fs)
  vi.spyOn(fs, 'list').mockImplementation(async (path = '') => {
    listed.push(path)
    if (missing.delete(path)) {
      throw new StorageError('not-found', `文件或目录不存在：${path}`)
    }
    const snapshot = await list(path)
    const gate = gates.get(path)
    if (gate) {
      gates.delete(path)
      await gate.promise
    }
    const hook = hooks.get(path)
    hooks.delete(path)
    await hook?.()
    return snapshot
  })

  const readers = (['walk', 'stat', 'readText', 'readBytes', 'readTextWithStat'] as const)
    .map((type) => ({ type, spy: vi.spyOn(fs, type) }))

  return {
    /** 读类动作有没有发生过（列目录、读文件都算；存储实现内部的调用也算） */
    touched: () => listed.length > 0 || readers.some(({ spy }) => spy.mock.calls.length > 0),
    /** 列过的目录，按先后 */
    listings: () => [...listed],
    /** 应用按路径读文本的调用 */
    fileReads: () => readers
      .filter(({ type }) => type === 'readText' || type === 'readTextWithStat')
      .flatMap(({ spy }) => spy.mock.calls.map(([path]) => String(path))),
    clear: () => {
      listed.length = 0
      readers.forEach(({ spy }) => spy.mockClear())
    },
    afterNextListing: (path: string, hook: () => Promise<void>) => hooks.set(path, hook),
    /** 让某个目录的第一次列举停住，直到调用返回的放行函数：用来卡出「扫描进行到一半」的时刻。 */
    blockFirstListing(path: string) {
      let release!: () => void
      gates.set(path, { promise: new Promise<void>((resolve) => { release = resolve }), release })
      return release
    },
    failNextListing: (path: string) => missing.add(path),
  }
}

/**
 * 模拟外部改动（用户在应用之外改文件）。内存实现里改文件只有目录对象这一个入口，而改动通知只发给
 * 做出改动的那个目录对象的订阅者：所以借同一片存储上的另一个目录对象（文件所在的子目录）来改，
 * 项目根的订阅者（树缓存）收不到通知——与真实的外部改动一样。
 */
async function externalWrite(fs: Directory, path: string, content: string) {
  const slash = path.lastIndexOf('/')
  await (await fs.ensureSubdirectory(path.slice(0, slash))).writeText(path.slice(slash + 1), content)
}

/** 模拟外部删除文件。 */
async function externalRemoveFile(fs: Directory, path: string) {
  const slash = path.lastIndexOf('/')
  await (await fs.ensureSubdirectory(path.slice(0, slash))).remove(path.slice(slash + 1))
}

/** 模拟外部删除整个目录：子目录对象删掉自身时不发通知。 */
async function externalRemoveDirectory(fs: Directory, path: string) {
  await (await fs.ensureSubdirectory(path)).removeSelf()
}

function seedProject(options: { slow?: boolean } = {}) {
  const fs = createMemoryDirectory({
    name: 'novel',
    slow: options.slow,
    files: {
      'novel.config.json': JSON.stringify({
        project: { name: '测试小说', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      }),
      '.novel/manifest.json': JSON.stringify({
        projectId: 'test-project',
        version: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        lastOpenedAt: '2026-01-01T00:00:00.000Z',
      }),
      'prompts/system.md': '# System Prompt',
      'chapters/第001章-开端.txt': '第一章正文',
      'elements/characters/林澜.md': elementFile({ id: 'ELM-linlan0000', name: '林澜', summary: '主角' }),
      'elements/locations/北境.md': elementFile({ type: 'location', id: 'ELM-beijing000', name: '北境' }),
      'plans/主线.md': '# 主线',
      '.novel/sessions/s1.json': '{}',
    },
  })
  return { fs, disk: watchDisk(fs) }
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

describe('快存储：行为与没有缓存时一致', () => {
  it('每次重扫都读磁盘，外部新增的文件立刻可见', async () => {
    const { fs, disk } = seedProject()
    const project = await loadProject(fs)

    expect(fs.isSlow()).toBe(false)

    await externalWrite(fs, 'chapters/外部新增.txt', '外部')
    disk.clear()
    const tree = await rescanProject(project)
    expect(pathsOf(tree)).toContain('chapters/外部新增.txt')
    // 每次重扫都是全量扫描：根目录加每个目录各列一次
    expect(disk.listings()).toHaveLength(directoriesOf(tree) + 1)
  })

  it('并发重扫各自读磁盘：后发起的一定看到它之前完成的写入', async () => {
    const { fs, disk } = seedProject()
    const project = await loadProject(fs)
    // 第一次扫描列到 plans 时停住（chapters 已经列完）
    const release = disk.blockFirstListing('plans')
    disk.clear()

    const earlier = rescanProject(project)
    await vi.waitFor(() => expect(disk.listings()).toContain('plans'))

    await externalWrite(fs, 'chapters/外部.txt', '外部')
    const later = await rescanProject(project)
    expect(pathsOf(later)).toContain('chapters/外部.txt')

    release()
    expect(pathsOf(await earlier)).not.toContain('chapters/外部.txt')
  })
})

describe('慢存储：目录树留用', () => {
  it('打开项目时判定为慢存储；没有改动时重扫不访问磁盘，返回的树是副本', async () => {
    const { fs, disk } = seedProject({ slow: true })
    const project = await loadProject(fs)

    expect(fs.isSlow()).toBe(true)
    const scannedPaths = pathsOf(project.tree)

    disk.clear()
    const tree = await rescanProject(project)
    expect(disk.touched()).toBe(false)
    expect(pathsOf(tree)).toEqual(scannedPaths)

    // 改动交出去的树不影响缓存里的树
    tree[0].name = '被调用方改坏'
    expect(pathsOf(await rescanProject(project))).toEqual(scannedPaths)
  })

  it('写入新文件后只重新列它所在的目录', async () => {
    const { fs, disk } = seedProject({ slow: true })
    const project = await loadProject(fs)

    disk.clear()
    await fs.writeText('chapters/第002章-后续.txt', '正文')
    const tree = await rescanProject(project)

    expect(disk.listings()).toEqual(['chapters'])
    expect(pathsOf(tree)).toContain('chapters/第002章-后续.txt')
    expect(pathsOf(tree)).not.toContain('prompts/没有这一项')
  })

  it('写入时新建的多级目录：从树里已有的最近一级开始补，新目录整棵扫出来', async () => {
    const { fs, disk } = seedProject({ slow: true })
    const project = await loadProject(fs)

    disk.clear()
    await fs.writeText('plans/卷二/支线/伏笔A.md', '正文')
    const tree = await rescanProject(project)

    expect(disk.listings()).toEqual(['plans', 'plans/卷二', 'plans/卷二/支线'])
    expect(pathsOf(tree)).toEqual(expect.arrayContaining(['plans/卷二', 'plans/卷二/支线', 'plans/卷二/支线/伏笔A.md']))
  })

  it('改写已有的文件不改变目录列表：重扫不访问磁盘', async () => {
    const { fs, disk } = seedProject({ slow: true })
    const project = await loadProject(fs)

    disk.clear()
    await fs.writeText('chapters/第001章-开端.txt', '改写后的正文')
    await rescanProject(project)

    expect(disk.touched()).toBe(false)
  })

  it('删除文件、移动文件：只重新列受影响的目录，消失的条目从树里丢弃', async () => {
    const { fs, disk } = seedProject({ slow: true })
    const project = await loadProject(fs)

    await fs.move('plans/主线.md', 'plans/主线（改）.md')
    await fs.remove('chapters/第001章-开端.txt')
    await fs.remove('elements/characters/林澜.md')
    disk.clear()
    const tree = await rescanProject(project)

    expect(pathsOf(tree)).toEqual(expect.arrayContaining(['plans/主线（改）.md']))
    expect(pathsOf(tree)).not.toContain('plans/主线.md')
    expect(pathsOf(tree)).not.toContain('chapters/第001章-开端.txt')
    // plans 列一次（移动的新文件），chapters 列一次，elements/characters 列一次
    expect(disk.listings()).toEqual(['chapters', 'elements/characters', 'plans'])
  })

  it('外部改动：默认看不到，要求磁盘真相时重新全量扫描', async () => {
    const { fs, disk } = seedProject({ slow: true })
    const project = await loadProject(fs)

    await externalWrite(fs, 'chapters/外部新增.txt', '外部')
    expect(pathsOf(await rescanProject(project))).not.toContain('chapters/外部新增.txt')

    disk.clear()
    const fresh = await rescanProject(project, { fresh: true })
    expect(pathsOf(fresh)).toContain('chapters/外部新增.txt')
    // 根目录加每个目录各列一次
    expect(disk.listings()).toHaveLength(directoriesOf(fresh) + 1)

    // 全量扫描后仍是慢存储（快慢由存储包判定）；此后继续留用
    expect(fs.isSlow()).toBe(true)
    disk.clear()
    await rescanProject(project)
    expect(disk.touched()).toBe(false)
  })

  it('并发的两次重扫合用同一次补扫', async () => {
    const { fs, disk } = seedProject({ slow: true })
    const project = await loadProject(fs)

    await fs.writeText('chapters/第002章-后续.txt', '正文')
    disk.clear()
    const [first, second] = await Promise.all([rescanProject(project), rescanProject(project)])

    expect(pathsOf(second)).toEqual(pathsOf(first))
    expect(disk.listings()).toHaveLength(1)
  })

  it('全量扫描期间发生的改动不会丢：下一次重扫补上', async () => {
    const { fs, disk } = seedProject({ slow: true })
    const project = await loadProject(fs)

    // chapters 排在最前面先被列完；列到 elements 时应用写了一个新章节
    disk.afterNextListing('elements', () => fs.writeText('chapters/扫描期间.txt', '正文'))
    const fresh = await rescanProject(project, { fresh: true })
    expect(pathsOf(fresh)).not.toContain('chapters/扫描期间.txt')

    expect(pathsOf(await rescanProject(project))).toContain('chapters/扫描期间.txt')
  })

  it('补扫进行中时又写入：补扫接着补到没有待补目录为止，后发起的重扫不必再访问磁盘', async () => {
    const { fs, disk } = seedProject({ slow: true })
    const project = await loadProject(fs)
    const release = disk.blockFirstListing('chapters')

    await fs.writeText('chapters/第002章-后续.txt', '正文')
    disk.clear()
    const earlier = rescanProject(project)
    await vi.waitFor(() => expect(disk.listings()).toHaveLength(1))

    await fs.writeText('chapters/第003章-再续.txt', '正文')
    const later = rescanProject(project)
    release()
    const [firstTree, secondTree] = await Promise.all([earlier, later])

    // 第一轮补扫没赶上第二条；同一轮里接着再列一次，两次调用都不漏
    const written = ['chapters/第002章-后续.txt', 'chapters/第003章-再续.txt']
    expect(pathsOf(firstTree)).toEqual(expect.arrayContaining(written))
    expect(pathsOf(secondTree)).toEqual(expect.arrayContaining(written))
    expect(disk.listings()).toEqual(['chapters', 'chapters'])
  })

  it('默认重扫不等进行中的全量扫描，照常补上自己的改动', async () => {
    const { fs, disk } = seedProject({ slow: true })
    const project = await loadProject(fs)
    const release = disk.blockFirstListing('plans')
    disk.clear()

    let freshDone = false
    const fresh = rescanProject(project, { fresh: true }).then((tree) => {
      freshDone = true
      return tree
    })
    await vi.waitFor(() => expect(disk.listings()).toContain('plans'))

    await fs.writeText('chapters/第002章-后续.txt', '正文')
    const tree = await rescanProject(project)
    expect(pathsOf(tree)).toContain('chapters/第002章-后续.txt')
    // 全量扫描还停在 plans 上，默认重扫没有等它
    expect(freshDone).toBe(false)
    expect(disk.listings()).toEqual(['', '.novel', '.novel/sessions', 'prompts', 'chapters', 'elements', 'elements/characters', 'elements/locations', 'plans', 'chapters'])

    release()
    await fresh
    expect(fs.isSlow()).toBe(true)
  })

  it('目录被外部删除后应用又写进去：目录重新出现，旧内容不再留在树里', async () => {
    const { fs, disk } = seedProject({ slow: true })
    const project = await loadProject(fs)

    await externalRemoveDirectory(fs, 'plans')
    await fs.writeText('plans/支线.md', '正文')
    disk.clear()
    const tree = await rescanProject(project)

    expect(pathsOf(tree)).toEqual(expect.arrayContaining(['plans', 'plans/支线.md']))
    expect(pathsOf(tree)).not.toContain('plans/主线.md')
    // 新文件所在的目录标为待补：补扫只列 plans 一次
    expect(disk.listings()).toEqual(['plans'])
  })

  it('补扫时目录读不到（外部删除后重建）：改列上一级，目录整棵重扫', async () => {
    const { fs, disk } = seedProject({ slow: true })
    const project = await loadProject(fs)

    await fs.writeText('chapters/第002章-后续.txt', '正文')
    await fs.writeText('plans/支线.md', '正文')
    // chapters 排在前面先补扫；轮到 plans 之前它被外部删掉重建
    disk.afterNextListing('chapters', async () => {
      await externalRemoveDirectory(fs, 'plans')
      await externalWrite(fs, 'plans/外部重建.md', '正文')
    })
    // 内存实现不留用句柄，列一个刚重建的目录不会读不到：让这一次列 plans 报不存在，
    // 相当于留用的引用随外部删除失效的后端
    disk.failNextListing('plans')
    disk.clear()
    const tree = await rescanProject(project)

    expect(pathsOf(tree)).toEqual(expect.arrayContaining(['chapters/第002章-后续.txt', 'plans', 'plans/外部重建.md']))
    expect(pathsOf(tree)).not.toContain('plans/主线.md')
    expect(pathsOf(tree)).not.toContain('plans/支线.md')
    expect(disk.listings()).toEqual(['chapters', 'plans', '', 'plans'])
  })

  it('列目录时目录已被外部删除：按不存在处理；目录重新出现后能列到', async () => {
    const { fs, disk } = seedProject({ slow: true })
    await loadProject(fs)

    await externalRemoveDirectory(fs, 'plans')
    disk.clear()
    await expect(listFilesInDirectory(fs, 'plans')).resolves.toEqual([])
    expect(disk.listings()).toEqual(['plans'])

    await externalWrite(fs, 'plans/外部重建.md', '正文')
    disk.clear()
    await expect(listFilesInDirectory(fs, 'plans')).resolves.toEqual(['plans/外部重建.md'])
    expect(disk.listings()).toEqual(['plans'])
  })
})

describe('慢存储：不经写入接口的改动同样登记', () => {
  it('技能导入自建目录、删除技能整夹移除：树跟着变', async () => {
    const { fs } = seedProject({ slow: true })
    const project = await loadProject(fs)
    setRuntimeProject(project)
    const source = createMemoryDirectory({
      name: '技能包',
      files: {
        '写作助手/SKILL.md': '---\nname: 写作助手\n---\n',
        '写作助手/scripts/check.py': 'print(1)',
      },
    })
    // 导入来源只认编号：先经存储对象「选」到它，再凭编号导入
    setStorage(createMemoryStorage({ pick: () => source }))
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
    const { fs } = seedProject({ slow: true })
    const project = await loadProject(fs)

    await writeAgentLog(project, { level: 'info', event: 'test', message: '一条日志' })
    expect(pathsOf(await rescanProject(project))).toContain(AGENT_LOG_PATH)
  })

  it('启动清理删掉过期的溢写文件：树里随之消失', async () => {
    const { fs } = seedProject()
    // 文件的修改时间取写入时的系统时间：过期的那份写在八天前（保留期七天）
    vi.useFakeTimers()
    const now = Date.now()
    vi.setSystemTime(now - 8 * 24 * 60 * 60 * 1000)
    await fs.writeText('.novel/spill/过期.txt', '旧内容')
    vi.setSystemTime(now)
    await fs.writeText('.novel/spill/保留.txt', '新内容')
    const project = await loadProject(fs)
    expect(pathsOf(project.tree)).toContain('.novel/spill/过期.txt')

    expect(await sweepExpiredSpillFiles(project, Date.now())).toBe(1)
    const tree = await rescanProject(project)
    expect(pathsOf(tree)).not.toContain('.novel/spill/过期.txt')
    expect(pathsOf(tree)).toContain('.novel/spill/保留.txt')
  })
})

describe('慢存储：要素引用索引按文件留用', () => {
  async function openSlowProject() {
    const { fs, disk } = seedProject({ slow: true })
    const project = await loadProject(fs)
    disk.clear()
    return { fs, disk, project, snapshot: { ...project, tree: await rescanProject(project) } }
  }

  it('再次构建不读文件；改过的那一个文件重读，其余留用', async () => {
    const { fs, disk, snapshot } = await openSlowProject()

    const first = await buildElementReferenceIndex(snapshot)
    expect(disk.fileReads()).toHaveLength(2)
    expect(first.entries.map((entry) => entry.name)).toEqual(['林澜', '北境'])

    disk.clear()
    await buildElementReferenceIndex(snapshot)
    expect(disk.fileReads()).toEqual([])

    await fs.writeText('elements/characters/林澜.md', elementFile({ id: 'ELM-linlan0000', name: '林澜（改名）' }))
    disk.clear()
    const afterWrite = await buildElementReferenceIndex(snapshot)
    expect(disk.fileReads()).toEqual(['elements/characters/林澜.md'])
    expect(afterWrite.entries.map((entry) => entry.name)).toEqual(['林澜（改名）', '北境'])
  })

  it('外部改动的要素文件要等磁盘真相：全量扫描后全部重读', async () => {
    const { fs, disk, project, snapshot } = await openSlowProject()
    await buildElementReferenceIndex(snapshot)

    await externalWrite(fs, 'elements/locations/北境.md', elementFile({ type: 'location', name: '北境（外部改）' }))
    const stale = await buildElementReferenceIndex(snapshot)
    expect(stale.entries.map((entry) => entry.name)).toEqual(['林澜', '北境'])

    const stampBefore = getProjectContentStamp(fs, 'elements/characters/林澜.md')
    const fresh = { ...project, tree: await rescanProject(project, { fresh: true }) }
    expect(getProjectContentStamp(fs, 'elements/characters/林澜.md')).toBeGreaterThan(stampBefore)

    disk.clear()
    const refreshed = await buildElementReferenceIndex(fresh)
    expect(disk.fileReads()).toHaveLength(2)
    expect(refreshed.entries.map((entry) => entry.name)).toEqual(['林澜', '北境（外部改）'])
  })

  it('读取失败的文件不留在缓存里，下次还会再试', async () => {
    const { fs, disk, snapshot } = await openSlowProject()

    await externalRemoveFile(fs, 'elements/locations/北境.md')
    const first = await buildElementReferenceIndex(snapshot)
    expect(first.issues).toEqual([expect.objectContaining({ kind: 'unreadable-file', sourcePath: 'elements/locations/北境.md' })])

    await externalWrite(fs, 'elements/locations/北境.md', elementFile({ type: 'location', name: '北境' }))
    disk.clear()
    const second = await buildElementReferenceIndex(snapshot)
    expect(disk.fileReads()).toEqual(['elements/locations/北境.md'])
    expect(second.issues).toEqual([])
  })
})

describe('快存储：要素引用索引每次都读文件', () => {
  it('外部改动的要素文件在下次构建时就能看到', async () => {
    const { fs } = seedProject()
    const project = await loadProject(fs)
    const snapshot = { ...project, tree: await rescanProject(project) }

    await buildElementReferenceIndex(snapshot)
    await externalWrite(fs, 'elements/locations/北境.md', elementFile({ type: 'location', name: '北境（外部改）' }))
    const index = await buildElementReferenceIndex(snapshot)

    expect(index.entries.map((entry) => entry.name)).toEqual(['林澜', '北境（外部改）'])
  })
})
