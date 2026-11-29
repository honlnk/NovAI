import { describe, expect, it, vi } from 'vitest'

import { StorageError, type StorageErrorCode } from './errors'
import type {
  Directory,
  DirectoryChange,
  FileEntry,
  Storage,
  WalkEntry,
} from './types'

/**
 * 契约测试套件（《存储层抽离施工计划》§4.1、§4.5、§4.2）。
 *
 * 用例只依赖接口，不依赖某一种后端：每个后端提供一份「造目录对象」的工厂，
 * 同一套用例在它上面各跑一遍。
 */

/** 造一个目录对象，可以带种子文件。 */
export type DirectoryFactory = (seed?: Record<string, string>) => Directory | Promise<Directory>

/** 环境级契约用的材料。 */
export type StorageFixture = {
  storage: Storage
  makeDirectory: () => Promise<Directory>
  /** 选择器一律视为用户取消的环境级对象。 */
  cancelled: Storage
}

export async function rejectionCode(action: PromiseLike<unknown>): Promise<StorageErrorCode> {
  let caught: unknown
  try {
    await action
  } catch (error) {
    caught = error
  }
  expect(caught, '应当失败，却成功了').toBeInstanceOf(StorageError)
  return (caught as StorageError).code
}

/** 条目的「类型:名字」，排序后比较（列举顺序不保证）。 */
function tags(entries: FileEntry[]): string[] {
  return entries.map((entry) => `${entry.kind}:${entry.name}`).sort()
}

async function collect(iterable: AsyncIterable<WalkEntry>): Promise<WalkEntry[]> {
  const entries: WalkEntry[] = []
  for await (const entry of iterable) {
    entries.push(entry)
  }
  return entries
}

async function walkedPaths(iterable: AsyncIterable<WalkEntry>): Promise<string[]> {
  return (await collect(iterable)).map((entry) => entry.path).sort()
}

export function describeDirectoryContract(label: string, make: DirectoryFactory): void {
  describe(`${label}：目录对象契约`, () => {
    it('读写文本与字节；父目录自动创建；再写覆盖', async () => {
      const fs = await make()

      await fs.writeText('a/b/c.txt', '你好')
      expect(await fs.readText('a/b/c.txt')).toBe('你好')
      expect(await fs.stat('a/b/c.txt')).toMatchObject({ name: 'c.txt', kind: 'file', size: 6 })

      await fs.writeText('a/b/c.txt', '第二版')
      expect(await fs.readText('a/b/c.txt')).toBe('第二版')

      await fs.writeBytes('a/b/bin.dat', new Uint8Array([0, 255, 128]))
      expect([...(await fs.readBytes('a/b/bin.dat'))]).toEqual([0, 255, 128])
      expect(await fs.stat('a/b/bin.dat')).toMatchObject({ name: 'bin.dat', kind: 'file', size: 3 })

      expect(tags(await fs.list())).toEqual(['directory:a'])
      expect(tags(await fs.list('a'))).toEqual(['directory:b'])
      expect(tags(await fs.list('a/b'))).toEqual(['file:bin.dat', 'file:c.txt'])
    })

    it('列目录不递归；目录不存在报 not-found；路径是文件报 type-mismatch', async () => {
      const fs = await make({ 'a.txt': 'x', 'dir/b.txt': 'y', 'dir/sub/c.txt': 'z' })

      expect(tags(await fs.list())).toEqual(['directory:dir', 'file:a.txt'])
      expect(tags(await fs.list('dir'))).toEqual(['directory:sub', 'file:b.txt'])
      expect(tags(await fs.list('dir/'))).toEqual(['directory:sub', 'file:b.txt'])
      expect(await rejectionCode(fs.list('nope'))).toBe('not-found')
      expect(await rejectionCode(fs.list('dir/b.txt'))).toBe('type-mismatch')
    })

    it('路径状态：文件、目录、不存在；name 是磁盘上的真实文件名', async () => {
      const fs = await make({ 'skill.md': '# s', 'dir/b.txt': 'y' })
      await fs.ensureDirectory('empty')

      const file = await fs.stat('skill.md')
      expect(file).toMatchObject({ name: 'skill.md', kind: 'file', size: 3 })
      expect(file?.lastModified).toEqual(expect.any(Number))
      expect(await fs.stat('dir')).toEqual({ name: 'dir', kind: 'directory' })
      expect(await fs.stat('empty')).toEqual({ name: 'empty', kind: 'directory' })
      expect(await fs.stat('nope')).toBeNull()
      expect(await fs.stat('dir/nope')).toBeNull()
      expect(await fs.stat('skill.md/nope')).toBeNull()

      // 大小写不敏感的文件系统上也能查到，但拿回来的仍是磁盘上的真实名字
      const upper = await fs.stat('SKILL.md')
      expect(upper?.name ?? 'skill.md').toBe('skill.md')

      expect(await fs.stat('')).toMatchObject({ kind: 'directory' })
    })

    it('读错类型：把目录当文件读报 type-mismatch；读不到报 not-found', async () => {
      const fs = await make({ 'a.txt': 'x', 'dir/b.txt': 'y' })

      expect(await rejectionCode(fs.readText('dir'))).toBe('type-mismatch')
      expect(await rejectionCode(fs.readBytes('dir'))).toBe('type-mismatch')
      expect(await rejectionCode(fs.readText('nope.txt'))).toBe('not-found')
      expect(await rejectionCode(fs.readText('dir/b.txt/deeper'))).toBe('type-mismatch')
    })

    it('遍历：全量、从子目录起、剪枝、带信息、惰性', async () => {
      const fs = await make({
        'a.txt': 'aa',
        'lib/x.txt': 'xxx',
        'lib/skip/y.txt': 'yyyy',
        'lib/skip/deep/z.txt': 'z',
        'lib/keep/k.txt': 'k',
      })

      expect(await walkedPaths(fs.walk())).toEqual([
        'a.txt',
        'lib',
        'lib/keep',
        'lib/keep/k.txt',
        'lib/skip',
        'lib/skip/deep',
        'lib/skip/deep/z.txt',
        'lib/skip/y.txt',
        'lib/x.txt',
      ])
      expect(await walkedPaths(fs.walk('lib'))).toEqual([
        'lib/keep',
        'lib/keep/k.txt',
        'lib/skip',
        'lib/skip/deep',
        'lib/skip/deep/z.txt',
        'lib/skip/y.txt',
        'lib/x.txt',
      ])

      const pruned: string[] = []
      const visited: string[] = []
      for await (const entry of fs.walk('lib', {
        prune: (path) => {
          visited.push(path)
          return path.endsWith('/skip')
        },
      })) {
        pruned.push(entry.path)
      }
      expect(pruned.sort()).toEqual(['lib/keep', 'lib/keep/k.txt', 'lib/x.txt'])
      expect(visited.sort()).toEqual(['lib/keep', 'lib/skip'])

      const stats = new Map((await collect(fs.walk('lib', { withStats: true }))).map((e) => [e.path, e]))
      expect(stats.get('lib/x.txt')).toMatchObject({ kind: 'file', size: 3, lastModified: expect.any(Number) })
      expect(stats.get('lib/keep')?.size).toBeUndefined()
      const plain = await collect(fs.walk())
      expect(plain.every((entry) => entry.size === undefined && entry.lastModified === undefined)).toBe(true)

      // 惰性：开始迭代才报起点不存在
      expect(await rejectionCode(collect(fs.walk('nope')))).toBe('not-found')
    })

    it('读文本并带回状态：内容与状态一起给回', async () => {
      const fs = await make({ 'a/b.md': '正文', 'dir/c.md': 'c' })

      const file = await fs.readTextWithStat('a/b.md')
      expect(file).toMatchObject({ name: 'b.md', kind: 'file', size: 6, text: '正文' })
      expect(file.lastModified).toEqual(expect.any(Number))

      expect(await rejectionCode(fs.readTextWithStat('dir'))).toBe('type-mismatch')
      expect(await rejectionCode(fs.readTextWithStat('nope.md'))).toBe('not-found')
      expect(await rejectionCode(fs.readTextWithStat('a//b/./c.md'))).toBe('not-found')
    })

    it('追加：文件不存在则创建（含父目录）；已有内容接在后面', async () => {
      const fs = await make()

      await fs.appendText('logs/a.log', '第一行\n')
      await fs.appendText('logs/a.log', '第二行\n')
      expect(await fs.readText('logs/a.log')).toBe('第一行\n第二行\n')

      await fs.writeText('tail.txt', '没有换行')
      await fs.appendText('tail.txt', '，直接接上')
      expect(await fs.readText('tail.txt')).toBe('没有换行，直接接上')

      await fs.ensureDirectory('dir')
      expect(await rejectionCode(fs.appendText('dir', 'x'))).toBe('type-mismatch')
    })

    it('移动文件：内容过去、来源消失、目标已存在则覆盖、父目录自动创建', async () => {
      const fs = await make({ 'chapters/旧.md': '正文', 'chapters/新.md': '占位', 'other.md': 'x' })

      await fs.move('chapters/旧.md', 'chapters/改名后.md')
      expect(await fs.readText('chapters/改名后.md')).toBe('正文')
      expect(await fs.stat('chapters/旧.md')).toBeNull()

      await fs.move('chapters/改名后.md', 'other.md')
      expect(await fs.readText('other.md')).toBe('正文')
      expect(await fs.stat('chapters/改名后.md')).toBeNull()

      await fs.move('other.md', 'new/dir/moved.md')
      expect(await fs.readText('new/dir/moved.md')).toBe('正文')

      expect(await rejectionCode(fs.move('nope.md', 'x.md'))).toBe('not-found')
    })

    it('移动目录：整棵过去；移到自己里面报 invalid-path 且不动原处', async () => {
      const fs = await make({ 'a/b.txt': 'b', 'a/sub/c.txt': 'c' })

      await fs.move('a', 'd/e')
      expect(await fs.readText('d/e/b.txt')).toBe('b')
      expect(await fs.readText('d/e/sub/c.txt')).toBe('c')
      expect(await fs.stat('a')).toBeNull()

      expect(await rejectionCode(fs.move('d/e', 'd/e/inside'))).toBe('invalid-path')
      expect(await rejectionCode(fs.move('d/e', 'd/e'))).toBe('invalid-path')
      expect(await fs.readText('d/e/b.txt')).toBe('b')
    })

    it('复制：单个文件、整棵目录、跳过指定条目；来源不变', async () => {
      const source = await make({
        'SKILL.md': '# s',
        'scripts/run.py': 'print(1)',
        '.DS_Store': 'junk',
        'refs/.hidden.txt': 'h',
        'refs/a.md': 'a',
      })
      const target = await make()

      await target.copyFrom(source, 'SKILL.md', 'skills/x/SKILL.md')
      expect(await target.readText('skills/x/SKILL.md')).toBe('# s')

      await target.copyFrom(source, '', 'skills/y', {
        skip: (_path, entry) => entry.name.startsWith('.'),
      })
      expect(await target.readText('skills/y/SKILL.md')).toBe('# s')
      expect(await target.readText('skills/y/scripts/run.py')).toBe('print(1)')
      expect(await target.readText('skills/y/refs/a.md')).toBe('a')
      expect(await target.stat('skills/y/.DS_Store')).toBeNull()
      expect(await target.stat('skills/y/refs/.hidden.txt')).toBeNull()

      expect(await source.readText('SKILL.md')).toBe('# s')
      expect(await rejectionCode(target.copyFrom(source, 'nope', 'x'))).toBe('not-found')
    })

    it('删除文件', async () => {
      const fs = await make({ 'a.txt': 'x', 'dir/b.txt': 'y' })

      await fs.remove('a.txt')
      await fs.remove('dir/b.txt', { recursive: true })

      expect(await fs.stat('a.txt')).toBeNull()
      expect(await fs.stat('dir/b.txt')).toBeNull()
      expect(tags(await fs.list('dir'))).toEqual([])
    })

    it('删除空目录与非空目录；非空目录不带 recursive 报 type-mismatch', async () => {
      const fs = await make({ 'full/a.txt': 'x' })
      await fs.ensureDirectory('empty')

      await fs.remove('empty')
      expect(await fs.stat('empty')).toBeNull()

      expect(await rejectionCode(fs.remove('full'))).toBe('type-mismatch')
      expect(await fs.readText('full/a.txt')).toBe('x')

      await fs.remove('full', { recursive: true })
      expect(await fs.stat('full')).toBeNull()
    })

    it('删除不存在报 not-found', async () => {
      const fs = await make({ 'a.txt': 'x' })

      expect(await rejectionCode(fs.remove('nope.txt'))).toBe('not-found')
      expect(await rejectionCode(fs.remove('nope/dir', { recursive: true }))).toBe('not-found')
      expect(await rejectionCode(fs.remove('a.txt/child'))).toBe('type-mismatch')
    })

    it('确保目录：建出多层；已存在不算失败；中段是文件报 type-mismatch', async () => {
      const fs = await make({ 'a.txt': 'x' })

      await fs.ensureDirectory('d/e/f')
      expect(await fs.stat('d/e/f')).toEqual({ name: 'f', kind: 'directory' })
      await fs.ensureDirectory('d/e/f')
      expect(await fs.stat('d/e/f')).toEqual({ name: 'f', kind: 'directory' })
      await fs.ensureDirectory('')
      expect(await rejectionCode(fs.ensureDirectory('a.txt/inside'))).toBe('type-mismatch')
    })

    it('在子目录上得到目录对象：路径相对它，父目录里看得到', async () => {
      const parent = await make()
      const child = await parent.ensureSubdirectory('books/我的小说')

      expect(child.name).toBe('我的小说')
      await child.writeText('chapters/1.md', '一')
      expect(await parent.readText('books/我的小说/chapters/1.md')).toBe('一')
      expect(tags(await parent.list('books'))).toEqual(['directory:我的小说'])
      expect(await child.stat('')).toMatchObject({ name: '我的小说', kind: 'directory' })

      const again = await parent.ensureSubdirectory('books/我的小说')
      expect(await again.readText('chapters/1.md')).toBe('一')
    })

    it('路径安全：含 .. 或绝对路径报 invalid-path；空段与 . 段忽略', async () => {
      const fs = await make({ 'a/b/c.txt': 'c', 'dir/x.txt': 'x' })

      const bad = ['../x', 'a/../b', 'dir/../../x', '/abs', '//x']
      const actions: Array<[string, (path: string) => PromiseLike<unknown>]> = [
        ['readText', (path) => fs.readText(path)],
        ['readTextWithStat', (path) => fs.readTextWithStat(path)],
        ['writeText', (path) => fs.writeText(path, 'x')],
        ['appendText', (path) => fs.appendText(path, 'x')],
        ['stat', (path) => fs.stat(path)],
        ['list', (path) => fs.list(path)],
        ['remove', (path) => fs.remove(path)],
        ['ensureDirectory', (path) => fs.ensureDirectory(path)],
        ['walk', (path) => collect(fs.walk(path))],
        ['copyFrom', (path) => fs.copyFrom(fs, path, 'x')],
      ]
      for (const path of bad) {
        for (const [action, run] of actions) {
          expect(await rejectionCode(run(path)), `${action} ${path}`).toBe('invalid-path')
        }
        expect(await rejectionCode(fs.move(path, 'x')), `move from ${path}`).toBe('invalid-path')
        expect(await rejectionCode(fs.move('dir/x.txt', path)), `move to ${path}`).toBe('invalid-path')
      }
      // 列目录与遍历的路径可以省略（省略即目录自身），其余动作的路径必须是字符串
      for (const [action, run] of actions.filter(([action]) => action !== 'list' && action !== 'walk')) {
        expect(await rejectionCode(run(undefined as unknown as string)), `${action} undefined`)
          .toBe('invalid-path')
      }

      // 指不到条目的空路径同样不合法；能指自身的动作除外
      for (const action of [
        fs.readText(''),
        fs.readTextWithStat(''),
        fs.appendText('', 'x'),
        fs.move('', 'x'),
        fs.remove(''),
      ]) {
        expect(await rejectionCode(action)).toBe('invalid-path')
      }

      expect(await fs.readText('a//b/./c.txt')).toBe('c')
      expect(await fs.readText('dir/./x.txt')).toBe('x')
    })

    it('权限查询与请求：都返回布尔值', async () => {
      const fs = await make()

      expect(await fs.checkAccess()).toBe(true)
      expect(await fs.requestAccess()).toBe(true)
    })

    it('删除整个目录（含自身）：上一级里消失、不再可访问、不发通知', async () => {
      const parent = await make()
      const child = await parent.ensureSubdirectory('gone')
      await child.writeText('a/b.txt', 'b')
      const changes: DirectoryChange[] = []
      child.onMutation((change) => changes.push(change))

      await child.removeSelf()

      expect(changes).toEqual([])
      expect(await parent.stat('gone')).toBeNull()
      expect(await rejectionCode(child.list())).toBe('not-found')
      expect(await rejectionCode(child.writeText('x.txt', 'x'))).toBe('not-found')

      // 同一个位置重新建出来的是新目录，旧对象不会跟着复活
      const reborn = await parent.ensureSubdirectory('gone')
      expect(await reborn.stat('a')).toBeNull()
      expect(await rejectionCode(child.list())).toBe('not-found')
    })

    it('改动通知：每个动作成功后同步发一次', async () => {
      const fs = await make()
      const changes: DirectoryChange[] = []
      fs.onMutation((change) => changes.push(change))

      await fs.writeText('a/b.txt', 'x') // 顺带建出的父目录不单独通知
      await fs.appendText('a/b.txt', 'y')
      await fs.appendText('a/new.txt', 'y')
      await fs.writeBytes('a/bin.dat', new Uint8Array([1]))
      await fs.ensureDirectory('d/e')
      await fs.ensureDirectory('d/e') // 已存在也通知
      await fs.move('a/b.txt', 'c.txt')
      await fs.copyFrom(fs, 'c.txt', 'copy.txt')
      await fs.remove('copy.txt')
      await fs.remove('a/bin.dat')

      expect(changes).toEqual([
        { kind: 'write', path: 'a/b.txt' },
        { kind: 'write', path: 'a/b.txt' },
        { kind: 'write', path: 'a/new.txt' },
        { kind: 'write', path: 'a/bin.dat' },
        { kind: 'create-directory', path: 'd/e' },
        { kind: 'create-directory', path: 'd/e' },
        { kind: 'write', path: 'c.txt' },
        { kind: 'remove', path: 'a/b.txt' },
        { kind: 'write', path: 'copy.txt' },
        { kind: 'remove', path: 'copy.txt' },
        { kind: 'remove', path: 'a/bin.dat' },
      ])
    })

    it('改动通知：移动与复制目录时先目标后来源；删除整棵目录只通知一次', async () => {
      const fs = await make({ 'm/1.txt': '1', 'm/sub/2.txt': '2' })
      const changes: DirectoryChange[] = []
      fs.onMutation((change) => changes.push(change))

      await fs.move('m', 'n')
      expect(changes[0]).toEqual({ kind: 'create-directory', path: 'n' })
      expect(changes[changes.length - 1]).toEqual({ kind: 'remove', path: 'm' })
      expect(changes.slice(1, -1).map((change) => `${change.kind}:${change.path}`).sort()).toEqual([
        'create-directory:n/sub',
        'write:n/1.txt',
        'write:n/sub/2.txt',
      ])

      changes.length = 0
      await fs.copyFrom(fs, 'n', 'n2')
      expect(changes[0]).toEqual({ kind: 'create-directory', path: 'n2' })
      expect(changes.slice(1).map((change) => `${change.kind}:${change.path}`).sort()).toEqual([
        'create-directory:n2/sub',
        'write:n2/1.txt',
        'write:n2/sub/2.txt',
      ])

      changes.length = 0
      await fs.remove('n2', { recursive: true })
      expect(changes).toEqual([{ kind: 'remove', path: 'n2' }])
    })

    it('改动通知：失败不发；取消订阅后不再收；订阅者抛异常不影响动作', async () => {
      const fs = await make({ 'file.txt': 'x' })
      await fs.ensureDirectory('dir')
      const changes: DirectoryChange[] = []
      const unsubscribe = fs.onMutation((change) => changes.push(change))

      await fs.remove('nope').catch(() => {})
      await fs.readText('nope').catch(() => {})
      await fs.stat('nope')
      await fs.list('nope').catch(() => {})
      await fs.writeText('file.txt/child.txt', 'x').catch(() => {})
      await fs.ensureDirectory('file.txt/x').catch(() => {})
      await fs.move('nope', 'x').catch(() => {})
      await fs.copyFrom(fs, 'nope', 'x').catch(() => {})
      await fs.appendText('dir', 'x').catch(() => {})
      await fs.writeText('dir/a.txt', 'a') // 这一条会成功
      changes.length = 0
      await fs.remove('dir').catch(() => {})
      expect(changes).toEqual([])

      unsubscribe()
      await fs.writeText('after.txt', 'a')
      expect(changes).toEqual([])

      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const failing = vi.fn(() => {
        throw new Error('订阅者出错')
      })
      fs.onMutation(failing)
      const seen: DirectoryChange[] = []
      fs.onMutation((change) => seen.push(change))
      await fs.writeText('ok.txt', 'x')
      errorSpy.mockRestore()

      expect(failing).toHaveBeenCalledTimes(1)
      expect(seen).toEqual([{ kind: 'write', path: 'ok.txt' }])
      expect(await fs.readText('ok.txt')).toBe('x')
    })
  })
}

export function describeStorageContract(label: string, make: () => StorageFixture | Promise<StorageFixture>): void {
  describe(`${label}：环境级契约`, () => {
    it('登记簿：存入、列出（键与字段原样）、同键覆盖、不同键并存', async () => {
      const { storage, makeDirectory } = await make()
      const directory = await makeDirectory()

      await storage.rememberProject({ key: 'last-opened', projectId: 'p1', fields: { name: '第一本', n: 1 } }, directory)
      await storage.rememberProject({ key: 'project-p1', projectId: 'p1', fields: { name: '第一本' } }, directory)
      expect(await storage.listProjects()).toEqual([
        { key: 'last-opened', projectId: 'p1', fields: { name: '第一本', n: 1 } },
        { key: 'project-p1', projectId: 'p1', fields: { name: '第一本' } },
      ])

      await storage.rememberProject({ key: 'project-p1', projectId: 'p1', fields: { name: '改名了' } }, directory)
      const entries = await storage.listProjects()
      expect(entries.find((entry) => entry.key === 'project-p1')?.fields).toEqual({ name: '改名了' })
      expect(entries.find((entry) => entry.key === 'last-opened')?.fields).toEqual({ name: '第一本', n: 1 })
    })

    it('打开记住的项目：给回当时记下的目录对象；记录不存在给 null', async () => {
      const { storage, makeDirectory } = await make()
      const directory = await makeDirectory()
      const entry = { key: 'project-p1', projectId: 'p1', fields: {} }
      await storage.rememberProject(entry, directory)

      expect(await storage.openProject(entry, { requestAccess: false })).toBe(directory)
      expect(await storage.openProject(entry, { requestAccess: true })).toBe(directory)
      expect(await storage.openProject({ ...entry, key: 'nope' }, { requestAccess: true })).toBeNull()
    })

    it('忘记项目：列表里消失、打不开；忘记不存在的键不报错', async () => {
      const { storage, makeDirectory } = await make()
      const directory = await makeDirectory()
      const entry = { key: 'project-p1', projectId: 'p1', fields: {} }
      await storage.rememberProject(entry, directory)

      await storage.forgetProject('project-p1')

      expect(await storage.listProjects()).toEqual([])
      expect(await storage.openProject(entry, { requestAccess: true })).toBeNull()
      await expect(storage.forgetProject('project-p1')).resolves.toBeUndefined()
    })

    it('选择器取消报 cancelled', async () => {
      const { cancelled } = await make()

      expect(await rejectionCode(cancelled.pickDirectory())).toBe('cancelled')
    })

    it('环境自检：可用', async () => {
      const { storage } = await make()

      expect(storage.checkAvailability()).toEqual({ usable: true })
      expect(typeof storage.kind).toBe('string')
    })
  })
}
