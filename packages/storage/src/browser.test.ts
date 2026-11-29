import { afterEach, describe, expect, it, vi } from 'vitest'

import { describeDirectoryContract, rejectionCode } from './contract.test-support'
import {
  StorageError,
  createDirectoryFromHandle,
  createMemoryDirectory,
  createStorage,
  isStorageError,
  type StorageErrorCode,
} from './index'
import { toBrowserHandle } from './browser/directory'
import {
  createFakeDirectory,
  readFakeFile,
  removeFakeEntry,
  writeFakeFile,
  type FakeBehavior,
  type FakeDirectory,
} from './browser/fake-directory-handle'

/**
 * 浏览器后端（《存储层抽离施工计划》§4.5、§6 阶段 1）。
 *
 * 契约套件跑在假句柄上；专属用例盯着搬进来时不许走样的几件事：
 * 错误转换、删除的回退、追加写的方式、文件名大小写、快慢判定与句柄留用。
 */

function seeded(files: Record<string, string> = {}, behavior?: FakeBehavior) {
  const root = createFakeDirectory({ files, behavior })
  return { root, fs: createDirectoryFromHandle(root) }
}

function types(root: FakeDirectory): string[] {
  return root.__ops.map((op) => op.type)
}

/** 时钟由测试控制：每读一次时钟前进 `step` 毫秒。一步列举先后读两次，单步耗时就是 `step`。 */
function controlClock() {
  let clock = 0
  let step = 0
  vi.spyOn(performance, 'now').mockImplementation(() => {
    clock += step
    return clock
  })
  return {
    /** 单步 50 毫秒：慢存储。 */
    slow() {
      step = 50
    },
    fast() {
      step = 0
    },
    /** 每读一次时钟前进 `ms` 毫秒。 */
    step(ms: number) {
      step = ms
    },
  }
}

function manyFiles(count: number): Record<string, string> {
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [`many/${index}.txt`, 'x']))
}

describeDirectoryContract('浏览器后端', (seed) => createDirectoryFromHandle(createFakeDirectory({ files: seed })))

describe('浏览器后端：目录选择器', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('环境里没有目录选择器：自检报不支持，选目录抛 unsupported', async () => {
    const storage = createStorage()

    expect(storage.kind).toBe('none')
    expect(storage.checkAvailability()).toEqual({ usable: false, reason: 'unsupported' })
    expect(await rejectionCode(storage.pickDirectory())).toBe('unsupported')
  })

  it('有目录选择器：带着读写模式弹出，把选中的句柄包成目录对象', async () => {
    const root = createFakeDirectory({ files: { 'a.txt': 'a' } })
    const picker = vi.fn().mockResolvedValue(root)
    vi.stubGlobal('window', { showDirectoryPicker: picker })

    const fs = await createStorage().pickDirectory({ mode: 'read' })

    expect(createStorage().kind).toBe('browser')
    expect(picker).toHaveBeenCalledWith({ mode: 'read' })
    expect(await fs.readText('a.txt')).toBe('a')
    expect(toBrowserHandle(fs)).toBe(root)
  })

  it('用户取消：抛 cancelled', async () => {
    vi.stubGlobal('window', {
      showDirectoryPicker: vi.fn().mockRejectedValue(new DOMException('The user aborted a request.', 'AbortError')),
    })

    expect(await rejectionCode(createStorage().pickDirectory())).toBe('cancelled')
  })

  it('选择器被安全策略拦截：抛 permission；认不出的错误原样抛出', async () => {
    const odd = new Error('选择器出了别的问题')
    vi.stubGlobal('window', {
      showDirectoryPicker: vi.fn().mockRejectedValueOnce(new DOMException('Blocked', 'SecurityError')),
    })
    expect(await rejectionCode(createStorage().pickDirectory())).toBe('permission')

    vi.stubGlobal('window', { showDirectoryPicker: vi.fn().mockRejectedValueOnce(odd) })
    await expect(createStorage().pickDirectory()).rejects.toBe(odd)
  })
})

describe('浏览器后端专属', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  /* ---------- 句柄桥接 ---------- */

  it('同一个句柄总是得到同一个目录对象；登记簿存句柄时取回的就是那个句柄', () => {
    const root = createFakeDirectory()
    const directory = createDirectoryFromHandle(root)

    expect(createDirectoryFromHandle(root)).toBe(directory)
    expect(toBrowserHandle(directory)).toBe(root)
    expect(toBrowserHandle(createDirectoryFromHandle(createFakeDirectory()))).not.toBe(root)

    let caught: unknown
    try {
      toBrowserHandle(createMemoryDirectory())
    } catch (error) {
      caught = error
    }
    expect(isStorageError(caught)).toBe(true)
    expect((caught as StorageError).code).toBe('unsupported')
  })

  it('在子目录上得到目录对象：它的根就是那个子目录', async () => {
    const { fs } = seeded({ 'books/我的小说/chapters/1.md': '一' })
    const child = await fs.ensureSubdirectory('books/我的小说')

    expect(child.name).toBe('我的小说')
    expect(await child.readText('chapters/1.md')).toBe('一')
    expect(toBrowserHandle(child).name).toBe('我的小说')
  })

  /* ---------- 错误转换 ---------- */

  it('底层错误按名称转成错误码：消息沿用平台的，原始错误留在 cause 里，name 不变', async () => {
    const cases: Array<[string, StorageErrorCode]> = [
      ['NotFoundError', 'not-found'],
      ['AbortError', 'cancelled'],
      ['NotAllowedError', 'permission'],
      ['SecurityError', 'permission'],
      ['NoModificationAllowedError', 'permission'],
      ['NotSupportedError', 'unsupported'],
      ['TypeMismatchError', 'type-mismatch'],
      ['InvalidModificationError', 'type-mismatch'],
    ]

    for (const [name, code] of cases) {
      const { root, fs } = seeded({ 'a.txt': 'a' })
      const platformError = new DOMException(`平台错误 ${name}`, name)
      root.__faults.push({ type: 'getFile', error: platformError })

      let caught: unknown
      try {
        await fs.readText('a.txt')
      } catch (error) {
        caught = error
      }

      expect(caught, name).toMatchObject({ code, name, message: `平台错误 ${name}`, cause: platformError })
    }
  })

  it('认不出的底层错误原样抛出，不包装', async () => {
    const diskError = new Error('磁盘故障')
    const { root, fs } = seeded({ 'a.txt': 'a' })
    root.__faults.push({ type: 'getFile', error: diskError })
    await expect(fs.readText('a.txt')).rejects.toBe(diskError)

    const streamError = new DOMException('写入流已关闭', 'InvalidStateError')
    root.__faults.push({ type: 'write', error: streamError })
    await expect(fs.writeText('a.txt', '改')).rejects.toBe(streamError)
  })

  /* ---------- 删除 ---------- */

  it('手机版 Chrome：一次性递归删除非空目录失败，回退为逐项清空再删', async () => {
    const { root, fs } = seeded(
      {
        'skills/去AI味/SKILL.md': 's',
        'skills/去AI味/references/词表.md': '词',
        'skills/去AI味/references/deep/笔记.md': '笔',
        'skills/保留/SKILL.md': 'k',
      },
      { remove: 'phone' },
    )
    await fs.ensureDirectory('skills/去AI味/空目录')
    const changes: string[] = []
    fs.onMutation((change) => changes.push(`${change.kind}:${change.path}`))
    root.__ops.length = 0

    await fs.remove('skills/去AI味', { recursive: true })

    expect(await fs.stat('skills/去AI味')).toBeNull()
    expect((await fs.list('skills')).map((entry) => entry.name)).toEqual(['保留'])
    expect(root.__ops.filter((op) => op.type === 'removeEntry').map((op) => op.path)).toEqual([
      'skills/去AI味',
      'skills/去AI味/SKILL.md',
      'skills/去AI味/references/词表.md',
      'skills/去AI味/references/deep/笔记.md',
      'skills/去AI味/references/deep',
      'skills/去AI味/references',
      'skills/去AI味/空目录',
      'skills/去AI味',
    ])
    expect(changes).toEqual(['remove:skills/去AI味'])
  })

  it('手机版 Chrome：空目录一次删掉，不需要回退', async () => {
    const { root, fs } = seeded({}, { remove: 'phone' })
    await fs.ensureDirectory('skills/空')
    root.__ops.length = 0

    await fs.remove('skills/空', { recursive: true })

    expect(types(root)).toEqual(['getDirectoryHandle', 'removeEntry'])
  })

  it('要求递归时碰上「不存在」不回退：直接报 not-found', async () => {
    const { fs } = seeded({}, { remove: 'always-fails' })

    expect(await rejectionCode(fs.remove('nope', { recursive: true }))).toBe('not-found')
  })

  it('环境没有删除目录自身的能力：抛 unsupported，不动任何文件', async () => {
    const { root, fs } = seeded({ 'gone/a.txt': 'a' }, { remove: 'none' })
    const child = await fs.ensureSubdirectory('gone')
    root.__ops.length = 0

    expect(await rejectionCode(child.removeSelf())).toBe('unsupported')

    expect(root.__ops).toEqual([])
    expect(await fs.readText('gone/a.txt')).toBe('a')
  })

  it('删除自身：手机版 Chrome 先逐项清空，再删自身', async () => {
    const { root, fs } = seeded({ 'gone/a.txt': 'a', 'gone/sub/b.txt': 'b' }, { remove: 'phone' })
    const child = await fs.ensureSubdirectory('gone')
    root.__ops.length = 0

    await child.removeSelf()

    expect(root.__ops.filter((op) => op.type === 'remove').map((op) => op.options?.recursive === true)).toEqual([
      true,
      false,
    ])
    expect(await fs.stat('gone')).toBeNull()
    expect(await rejectionCode(child.list())).toBe('not-found')
  })

  it('不带参数的删除自身不接受目录的环境：清空后再试一次递归删除', async () => {
    const { root, fs } = seeded(
      { 'gone/a.txt': 'a' },
      { remove: 'phone', plainRemoveRejectsDirectory: true },
    )
    const child = await fs.ensureSubdirectory('gone')
    root.__ops.length = 0

    await child.removeSelf()

    expect(root.__ops.filter((op) => op.type === 'remove').map((op) => op.options?.recursive === true)).toEqual([
      true,
      false,
      true,
    ])
    expect(await fs.stat('gone')).toBeNull()
  })

  it('删除自身：目录已经不在了，报 not-found', async () => {
    const { root, fs } = seeded({ 'gone/a.txt': 'a' })
    const child = await fs.ensureSubdirectory('gone')
    removeFakeEntry(root, 'gone')

    expect(await rejectionCode(child.removeSelf())).toBe('not-found')
  })

  /*
   * 迁自引擎的目录删除模块（第 2 期随模块一起迁入，场景与断言照搬）。
   * 「删除父目录下的子目录」对应 `remove(name, { recursive: true })`，「删除整个目录（含自身）」对应 `removeSelf()`。
   */

  it('迁入·桌面：一次性递归删除整个子目录', async () => {
    const { fs } = seeded({ 'skills/SKILL.md': 's', 'skills/references/词表.md': '词' })

    await fs.remove('skills', { recursive: true })

    expect(await fs.list()).toEqual([])
  })

  it('迁入·手机版 Chrome：回退逐项删除，子目录层层清空后删除自身', async () => {
    const { fs } = seeded(
      {
        'skills/去AI味/SKILL.md': 's',
        'skills/去AI味/references/词表.md': '词',
        'skills/去AI味/references/deep/笔记.md': '笔',
        'skills/保留/SKILL.md': 'k',
      },
      { remove: 'phone' },
    )
    await fs.ensureDirectory('skills/去AI味/空目录')

    await fs.remove('skills/去AI味', { recursive: true })

    const remaining: string[] = []
    for await (const entry of fs.walk('skills')) {
      remaining.push(entry.path)
    }
    expect(remaining).toEqual(['skills/保留', 'skills/保留/SKILL.md'])
  })

  it('迁入·手机版 Chrome：空文件夹一次删掉，不需要回退', async () => {
    const { root, fs } = seeded({ 'skills/保留/SKILL.md': 'k' }, { remove: 'phone' })
    await fs.ensureDirectory('skills/空')
    root.__ops.length = 0

    await fs.remove('skills/空', { recursive: true })

    expect(types(root)).toEqual(['getDirectoryHandle', 'removeEntry'])

    const remaining: string[] = []
    for await (const entry of fs.walk('skills')) {
      remaining.push(entry.path)
    }
    expect(remaining).toEqual(['skills/保留', 'skills/保留/SKILL.md'])
  })

  it('迁入·目录不存在：报 not-found（桌面与手机一致）', async () => {
    for (const remove of ['desktop', 'phone'] as const) {
      const { fs } = seeded({}, { remove })

      expect(await rejectionCode(fs.remove('不存在', { recursive: true }))).toBe('not-found')
    }
  })

  it('迁入·回退途中发现目录已不存在：同样报 not-found', async () => {
    const { fs } = seeded({}, { remove: 'always-fails' })

    expect(await rejectionCode(fs.remove('不存在', { recursive: true }))).toBe('not-found')
  })

  it('迁入·桌面：删除整个目录（含自身）一次做成，旁边的目录不动', async () => {
    const { root, fs } = seeded({ 'projects/第一本/chapters/第一章.md': '一', 'projects/第二本/.novel/logs/2026.log': '日' })
    const first = await fs.ensureSubdirectory('projects/第一本')
    root.__ops.length = 0

    await first.removeSelf()

    expect(root.__ops.filter((op) => op.type === 'remove')).toHaveLength(1)
    const remaining: string[] = []
    for await (const entry of fs.walk('projects')) {
      remaining.push(entry.path)
    }
    expect(remaining).toEqual(['projects/第二本', 'projects/第二本/.novel', 'projects/第二本/.novel/logs', 'projects/第二本/.novel/logs/2026.log'])
  })

  it('迁入·手机版 Chrome：先逐项清空，再删除目录自身，旁边的目录不动', async () => {
    const { fs } = seeded(
      { 'projects/第一本/chapters/第一章.md': '一', 'projects/第二本/chapters/第一章.md': '二' },
      { remove: 'phone' },
    )
    const first = await fs.ensureSubdirectory('projects/第一本')

    await first.removeSelf()

    const remaining: string[] = []
    for await (const entry of fs.walk('projects')) {
      remaining.push(entry.path)
    }
    expect(remaining).toEqual(['projects/第二本', 'projects/第二本/chapters', 'projects/第二本/chapters/第一章.md'])
  })

  it('迁入·手机版 Chrome 且不带参数的删除自身不接受目录：清空后再试一次递归删除', async () => {
    const { fs } = seeded({ 'projects/第一本/chapters/第一章.md': '一' }, { remove: 'phone', plainRemoveRejectsDirectory: true })
    const first = await fs.ensureSubdirectory('projects/第一本')

    await first.removeSelf()

    expect(await fs.list('projects')).toEqual([])
  })

  it('迁入·浏览器没有删除能力：报不支持，不动任何文件', async () => {
    const { fs } = seeded({ 'projects/第一本/chapters/第一章.md': '一' }, { remove: 'none' })
    const first = await fs.ensureSubdirectory('projects/第一本')

    const error = await first.removeSelf().catch((caught: unknown) => caught)

    expect(isStorageError(error)).toBe(true)
    expect((error as StorageError).code).toBe('unsupported')
    expect(await fs.readText('projects/第一本/chapters/第一章.md')).toBe('一')
  })

  it('迁入·目录已不存在：删除自身报 not-found', async () => {
    const { root, fs } = seeded({ 'projects/第一本/chapters/第一章.md': '一' }, { remove: 'phone' })
    const first = await fs.ensureSubdirectory('projects/第一本')
    removeFakeEntry(root, 'projects/第一本')

    expect(await rejectionCode(first.removeSelf())).toBe('not-found')
  })

  /* ---------- 追加写 ---------- */

  it('追加写：保留已有数据、定位到文件末尾再写，不读出整文件再写回', async () => {
    const { root, fs } = seeded({ 'a.log': '第一行\n' })
    root.__ops.length = 0

    await fs.appendText('a.log', '第二行\n')

    expect(root.__ops).toEqual([
      { type: 'getFileHandle', path: 'a.log', options: { create: true } },
      { type: 'getFile', path: 'a.log' },
      { type: 'createWritable', path: 'a.log', options: { keepExistingData: true } },
      { type: 'seek', path: 'a.log', position: 10 },
      { type: 'write', path: 'a.log' },
      { type: 'close', path: 'a.log' },
    ])
    expect(readFakeFile(root, 'a.log')).toBe('第一行\n第二行\n')
  })

  /* ---------- 文件名大小写 ---------- */

  it('文件名大小写：大小写不敏感的文件系统上找得到，给回的是磁盘上的真实文件名', async () => {
    const insensitive = seeded({ '写作助手/SKILL.md': '# s' }, { caseInsensitive: true })

    expect(await insensitive.fs.stat('写作助手/skill.md')).toMatchObject({ name: 'SKILL.md', kind: 'file' })
    expect(await insensitive.fs.readTextWithStat('写作助手/skill.md')).toMatchObject({
      name: 'SKILL.md',
      text: '# s',
    })

    const strict = seeded({ '写作助手/SKILL.md': '# s' })
    expect(await strict.fs.stat('写作助手/skill.md')).toBeNull()
  })

  /* ---------- 查状态与读 ---------- */

  it('查状态（快存储）：文件用列举时记下的句柄读一次文件对象，目录照旧逐级确认', async () => {
    const { root, fs } = seeded({ 'a/b.txt': 'b' })
    await fs.list()
    await fs.list('a')
    root.__ops.length = 0

    expect(await fs.stat('a')).toEqual({ name: 'a', kind: 'directory' })
    expect(types(root)).toEqual(['getFileHandle', 'getDirectoryHandle'])
    root.__ops.length = 0
    expect(await fs.stat('a/b.txt')).toMatchObject({ name: 'b.txt', kind: 'file', size: 1 })
    expect(types(root)).toEqual(['getFile'])
    root.__ops.length = 0
    // 没有留用句柄的文件（列过之后才外部新建的）：从根逐级找
    writeFakeFile(root, 'a/新文件.txt', '新')
    expect(await fs.stat('a/新文件.txt')).toMatchObject({ name: '新文件.txt', kind: 'file', size: 3 })
    expect(types(root)).toEqual(['getDirectoryHandle', 'getFileHandle', 'getFile'])
  })

  it('查状态：文件句柄拿到了、只是读不出文件对象（个别测试里的假句柄没有这一步），按文件报、不带大小与时间', async () => {
    const { root, fs } = seeded({ 'a.txt': 'a' })
    root.__faults.push({ type: 'getFile', error: new TypeError('getFile is not a function') })

    expect(await fs.stat('a.txt')).toEqual({ name: 'a.txt', kind: 'file' })
    // 读内容不吞这个错
    await expect(fs.readText('a.txt')).rejects.toThrow('getFile is not a function')
  })

  it('读文本并带回状态：只读一次磁盘', async () => {
    const { root, fs } = seeded({ 'a/b.md': '正文' })
    root.__ops.length = 0

    expect(await fs.readTextWithStat('a/b.md')).toMatchObject({
      name: 'b.md',
      kind: 'file',
      size: 6,
      text: '正文',
    })
    expect(types(root)).toEqual(['getDirectoryHandle', 'getFileHandle', 'getFile'])
  })

  /* ---------- 快慢判定 ---------- */

  it('快慢判定给列举的每一步计时：单步快就不算慢，哪怕整个目录列了很久', async () => {
    const clock = controlClock()
    const { fs } = seeded(manyFiles(1000))

    expect(fs.isSlow()).toBe(false)

    clock.step(1)
    await fs.list('many')
    // 一千多步、合计一千多毫秒，但单步只有 1 毫秒
    expect(fs.isSlow()).toBe(false)

    clock.step(50)
    await fs.list('many')
    expect(fs.isSlow()).toBe(true)
  })

  it('快慢判定取最近 256 步的平均：存储后来快了，结论跟着变', async () => {
    const clock = controlClock()
    const { fs } = seeded(manyFiles(300))

    clock.slow()
    await fs.list('many')
    expect(fs.isSlow()).toBe(true)

    clock.fast()
    await fs.list('many')
    expect(fs.isSlow()).toBe(false)
  })

  /* ---------- 句柄留用 ---------- */

  it('快存储：列子目录直接用列举时记下的句柄；读文件照旧逐级查找', async () => {
    const { root, fs } = seeded({ 'a/b.txt': 'b', 'a/sub/c.txt': 'c' })

    await fs.list()
    await fs.list('a')
    root.__ops.length = 0
    expect((await fs.list('a')).map((entry) => entry.name)).toEqual(['b.txt', 'sub'])
    expect(types(root)).toEqual(['values'])

    expect(await fs.readText('a/b.txt')).toBe('b')
    expect(types(root).slice(1)).toEqual(['getDirectoryHandle', 'getFileHandle', 'getFile'])
  })

  it('慢存储：读文件直接用留用的文件句柄，列子目录、查状态不再访问磁盘', async () => {
    const clock = controlClock()
    const { root, fs } = seeded({ 'a/b.txt': 'b', 'a/sub/c.txt': 'c' })
    clock.slow()

    await fs.list()
    await fs.list('a')
    expect(fs.isSlow()).toBe(true)
    root.__ops.length = 0

    expect(await fs.readText('a/b.txt')).toBe('b')
    expect(types(root)).toEqual(['getFile'])
    expect(await fs.list('a/sub')).toEqual([{ name: 'c.txt', kind: 'file' }])
    expect(types(root).slice(1)).toEqual(['values'])
    root.__ops.length = 0
    expect(await fs.stat('a/sub')).toEqual({ name: 'sub', kind: 'directory' })
    expect(await fs.stat('a/b.txt')).toMatchObject({ name: 'b.txt', kind: 'file', size: 1 })
    expect(types(root)).toEqual(['getFile'])
  })

  it('快存储：写入照旧逐级建目录', async () => {
    const { root, fs } = seeded({ 'chapters/1.txt': '1' })
    await fs.list('chapters')
    root.__ops.length = 0

    await fs.writeText('chapters/2.txt', '2')

    expect(types(root)).toEqual(['getDirectoryHandle', 'getFileHandle', 'createWritable', 'write', 'close'])
  })

  it('慢存储：写入直接用留用的父目录句柄', async () => {
    const clock = controlClock()
    const { root, fs } = seeded({ 'chapters/1.txt': '1' })
    clock.slow()
    await fs.list('chapters')
    root.__ops.length = 0

    await fs.writeText('chapters/2.txt', '2')

    expect(types(root)).toEqual(['getFileHandle', 'createWritable', 'write', 'close'])
    expect(readFakeFile(root, 'chapters/2.txt')).toBe('2')
  })

  it('留用的父目录句柄读不到条目（目录被外部删掉）：丢弃它，从根逐级建', async () => {
    const clock = controlClock()
    const { root, fs } = seeded({ 'plans/主线.md': '#' })
    clock.slow()
    await fs.list('plans')
    removeFakeEntry(root, 'plans')
    root.__ops.length = 0

    await fs.writeText('plans/支线.md', '正文')
    expect(types(root)).toEqual(['getFileHandle', 'getDirectoryHandle', 'getFileHandle', 'createWritable', 'write', 'close'])

    // 新目录的句柄当场留用：接着列它不必再找
    root.__ops.length = 0
    expect((await fs.list('plans')).map((entry) => entry.name)).toEqual(['支线.md'])
    expect(types(root)).toEqual(['values'])
  })

  it('留用的文件句柄读不到（外部删除后重建）：丢弃它，这一次就从根逐级找', async () => {
    const clock = controlClock()
    const { root, fs } = seeded({ 'elements/characters/林澜.md': '旧' })
    clock.slow()
    await fs.list()
    await fs.list('elements')
    await fs.list('elements/characters')
    removeFakeEntry(root, 'elements/characters/林澜.md')
    writeFakeFile(root, 'elements/characters/林澜.md', '外部重建')
    root.__ops.length = 0

    expect(await fs.readText('elements/characters/林澜.md')).toBe('外部重建')
    expect(types(root)).toEqual(['getFile', 'getDirectoryHandle', 'getDirectoryHandle', 'getFileHandle', 'getFile'])
  })

  it('留用的目录句柄读不到（外部删除）：列目录这一次按不存在处理，下一次从根重新找', async () => {
    const clock = controlClock()
    const { root, fs } = seeded({ 'plans/主线.md': '#' })
    clock.slow()
    await fs.list('plans')
    removeFakeEntry(root, 'plans')
    root.__ops.length = 0

    expect(await rejectionCode(fs.list('plans'))).toBe('not-found')
    expect(types(root)).toEqual(['values'])

    writeFakeFile(root, 'plans/外部重建.md', '正文')
    root.__ops.length = 0
    expect((await fs.list('plans')).map((entry) => entry.name)).toEqual(['外部重建.md'])
    expect(types(root)).toEqual(['getDirectoryHandle', 'values'])
  })

  it('删除一个路径后不再留用它和它下面的句柄', async () => {
    const clock = controlClock()
    const { root, fs } = seeded({ 'skills/x/SKILL.md': 's', 'skills/x/references/词表.md': '词' })
    clock.slow()
    await fs.list()
    await fs.list('skills')
    await fs.list('skills/x')
    await fs.list('skills/x/references')
    await fs.remove('skills/x', { recursive: true })
    root.__ops.length = 0

    expect(await rejectionCode(fs.list('skills/x/references'))).toBe('not-found')
    expect(types(root)).toEqual(['getDirectoryHandle', 'getDirectoryHandle'])
    expect(await rejectionCode(fs.readText('skills/x/SKILL.md'))).toBe('not-found')
    expect(await rejectionCode(fs.remove('skills/x/references/词表.md'))).toBe('not-found')

    // 同一个位置重新建出来：用的是新句柄
    writeFakeFile(root, 'skills/x/SKILL.md', '新')
    root.__ops.length = 0
    expect(await fs.readText('skills/x/SKILL.md')).toBe('新')
    expect(types(root)).toEqual(['getDirectoryHandle', 'getDirectoryHandle', 'getFileHandle', 'getFile'])
  })

  it('重新列一个目录时，消失的条目连同它下面的句柄一起丢弃，新出现的顺手留用', async () => {
    const clock = controlClock()
    const { root, fs } = seeded({ 'a/keep.txt': 'k', 'a/gone/deep/x.txt': 'x' })
    clock.slow()
    await fs.list()
    await fs.list('a')
    await fs.list('a/gone')
    await fs.list('a/gone/deep')
    removeFakeEntry(root, 'a/gone')
    writeFakeFile(root, 'a/new.txt', 'n')
    await fs.list('a')
    root.__ops.length = 0

    expect(await rejectionCode(fs.list('a/gone/deep'))).toBe('not-found')
    expect(types(root)).toEqual(['getDirectoryHandle', 'getDirectoryHandle'])
    expect(await fs.stat('a/new.txt')).toMatchObject({ name: 'new.txt', kind: 'file' })
    expect(types(root).slice(2)).toEqual(['getFile'])
  })

  /* ---------- 权限 ---------- */

  it('权限：查询与请求抛异常都按未授权处理；环境里没有这两个方法时也是未授权', async () => {
    const denied = seeded({}, {
      permission: {
        query: 'prompt',
        request: async () => {
          throw new DOMException('需要用户点击', 'NotAllowedError')
        },
      },
    }).fs
    expect(await denied.checkAccess()).toBe(false)
    expect(await denied.requestAccess()).toBe(false)

    const granted = seeded({}, { permission: { query: () => Promise.resolve('granted') } }).fs
    expect(await granted.checkAccess()).toBe(true)
    // 已经授权就不再发请求（环境里也没有请求方法）
    expect(await granted.requestAccess()).toBe(true)

    const absent = seeded({}, { permission: false }).fs
    expect(await absent.checkAccess()).toBe(false)
    expect(await absent.requestAccess()).toBe(false)
  })
})
