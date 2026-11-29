/**
 * 存储层边界守卫（《存储层抽离施工计划》§4.6 守卫①②③与界面侧守卫）。
 *
 * 目录句柄的操作只能出现在存储包里：引擎经接缝模块（`core/fs/storage.ts`）认识目录对象，
 * 之后对它按相对路径发动作。谁再直接对句柄取子句柄、列举、删除、开写入流、查权限，就是绕过了存储层，
 * 慢存储上的句柄留用与改动登记都会漏掉它。调用点分散在三十多个文件里，靠自觉守不住：
 * 这里按原文读入源码做文本断言。
 *
 * 1. 引擎里除接缝模块外（测试文件也算在内），不得出现句柄操作的调用与目录句柄类型（守卫①②③）；
 *    目录选择器在源码里不得出现，在测试文件里不得调用——测试要桩出浏览器环境时，
 *    可以在假的全局对象上摆一个。
 * 2. 引擎的源码不得直接导入存储包；测试文件可以直接用存储包的内存实现当磁盘，
 *    但只能从存储包的唯一入口导入（守卫②③）。
 * 3. 界面层不得导入存储包，不得出现目录句柄与目录选择器。
 *
 * 两边环境声明里的句柄类型第 3 期已删，不设豁免。
 */
import { describe, expect, it } from 'vitest'

/** 引擎全部源码；界面层全部源码（脚本、组件与它们的测试）。 */
const RAW_SOURCES = import.meta.glob<string>('../../**/*.ts', { eager: true, query: '?raw', import: 'default' })
const RAW_APP_SOURCES = import.meta.glob<string>('../../../../app/src/**/*.{ts,vue}', {
  eager: true,
  query: 'raw',
  import: 'default',
})

/**
 * 键是相对本文件的路径，构建工具已把能化简的部分化简掉
 * （同目录的文件只剩文件名，上一级是「../…」）。本文件在 packages/core/src/core/fs 下，
 * 这里逐段折回去，换成相对 packages/ 的写法。
 */
const SOURCE_ROOT = ['core', 'src', 'core', 'fs']

function toPackagePath(key: string): string {
  const segments = [...SOURCE_ROOT]
  for (const segment of key.split('/')) {
    if (segment === '..') segments.pop()
    else if (segment !== '.' && segment !== '') segments.push(segment)
  }
  return segments.join('/')
}

/** 一批源码：去掉各自 src 的前缀后，路径 → 原文。 */
function toSources(raw: Record<string, string>, prefix: string): Map<string, string> {
  return new Map(
    Object.entries(raw).map(([key, source]) => [toPackagePath(key).slice(prefix.length), source] as const),
  )
}

/** 引擎全部源码：相对引擎 src 的路径 → 原文。 */
const SOURCES_BY_PATH = toSources(RAW_SOURCES, 'core/src/')

/** 界面层全部源码：相对界面 src 的路径 → 原文。 */
const APP_SOURCES_BY_PATH = toSources(RAW_APP_SOURCES, 'app/src/')

/**
 * 不受检的两个文件。接缝模块是引擎里唯一可以导入存储包的源码；
 * 本文件的规则自检里写着违规样例，不能拿规则检自己。
 */
const EXEMPT = new Set(['core/fs/storage.ts', 'core/fs/storage-boundary.test.ts'])

/** 受检的引擎源码：含测试文件（守卫③），不含上面两个文件。 */
const SOURCES = [...SOURCES_BY_PATH].filter(([path]) => !EXEMPT.has(path))

function isTestFile(path: string): boolean {
  return /\.test\.ts$/.test(path)
}

/** 句柄操作：正则与它在计划里的叫法。 */
const RAW_HANDLE_CALLS: Array<[RegExp, string]> = [
  [/\.\s*getDirectoryHandle\s*\(/, '取目录句柄'],
  [/\.\s*getFileHandle\s*\(/, '取文件句柄'],
  [/\.\s*getFile\s*\(/, '取文件对象'],
  [/\.\s*removeEntry\s*\(/, '删除条目'],
  [/\.\s*createWritable\s*\(/, '创建写入流'],
  [/\.\s*queryPermission\s*\(/, '权限查询'],
  [/\.\s*requestPermission\s*\(/, '权限请求'],
  // 列举目录的两种写法；映射与集合的 values() 不是列目录，不在此列
  [/for\s+await\s*\([^)]*\bof\s+[^)]*\.\s*values\s*\(\)/, '列举目录'],
  [/\.\s*values\s*\(\)\s*\[\s*Symbol\.asyncIterator\s*\]/, '列举目录'],
]

/** 目录句柄的类型名（文件句柄与不带后缀的那个一并算）。 */
const HANDLE_TYPE = /\bFileSystem[A-Za-z]*Handle\b/

const DIRECTORY_PICKER = /\bshowDirectoryPicker\b/

/** 调用目录选择器。 */
const DIRECTORY_PICKER_CALL = /\bshowDirectoryPicker\s*\(/

/** 从存储包的唯一入口导入。 */
const STORAGE_IMPORT = /(?:from|import|require)\s*\(?\s*['"]@novai\/storage['"]/

/** 从存储包的子路径导入。 */
const STORAGE_SUBPATH_IMPORT = /(?:from|import|require)\s*\(?\s*['"]@novai\/storage\/[^'"]*['"]/

/** 违规项（「文件：叫法」）。`testFile` 为真时按测试文件的规则检。 */
function violations(file: string, source: string, options: { testFile?: boolean } = {}): string[] {
  const found = RAW_HANDLE_CALLS
    .filter(([pattern]) => pattern.test(source))
    .map(([, label]) => `${file}：${label}`)

  if (HANDLE_TYPE.test(source)) {
    found.push(`${file}：目录句柄类型`)
  }
  // 测试文件要桩出浏览器环境，可以在假的全局对象上摆一个目录选择器（存储包的环境自检看的就是它），但不得调用；
  // 源码连提都不能提，只有接缝可以调用它
  if (DIRECTORY_PICKER.test(source) && (!options.testFile || DIRECTORY_PICKER_CALL.test(source))) {
    found.push(`${file}：目录选择器`)
  }
  // 测试文件可以直接用存储包的内存实现当磁盘，但只能从唯一入口导入；源码连入口也不能直接导入
  if (STORAGE_SUBPATH_IMPORT.test(source)) {
    found.push(`${file}：从子路径导入存储包`)
  }
  if (!options.testFile && STORAGE_IMPORT.test(source)) {
    found.push(`${file}：直接导入存储包`)
  }
  return found
}

describe('存储层边界守卫', () => {
  it('规则自检：违规的写法逐项被抓到，经目录对象发动作的写法与测试文件的放宽放行', () => {
    expect(violations('a.ts', 'const child = await root.getDirectoryHandle(name, { create: true })')).toEqual([
      'a.ts：取目录句柄',
    ])
    expect(violations('a.ts', 'for await (const entry of directoryHandle.values()) {}')).toEqual(['a.ts：列举目录'])
    expect(
      violations(
        'a.ts',
        `const iterator = directory.values()[Symbol.asyncIterator]()\nawait handle.queryPermission({ mode: 'readwrite' })`,
      ),
    ).toEqual(['a.ts：权限查询', 'a.ts：列举目录'])
    expect(violations('a.ts', 'let importingSource: FileSystemDirectoryHandle | null = null')).toEqual([
      'a.ts：目录句柄类型',
    ])
    expect(violations('a.ts', `const source = await window.showDirectoryPicker({ mode: 'read' })`)).toEqual([
      'a.ts：目录选择器',
    ])
    expect(violations('a.ts', `import { createMemoryDirectory } from '@novai/storage'`)).toEqual([
      'a.ts：直接导入存储包',
    ])
    expect(violations('a.ts', `const storage = await import('@novai/storage')`)).toEqual(['a.ts：直接导入存储包'])
    expect(violations('a.ts', `import { createMemoryDirectory } from '@novai/storage/memory'`)).toEqual([
      'a.ts：从子路径导入存储包',
    ])

    // 测试文件：可以从唯一入口导入存储包，可以在假的全局对象上摆一个目录选择器；句柄操作与子路径导入照抓
    expect(
      violations('a.test.ts', `import { createMemoryDirectory, StorageError } from '@novai/storage'`, { testFile: true }),
    ).toEqual([])
    expect(
      violations('a.test.ts', `vi.stubGlobal('window', { isSecureContext: true, showDirectoryPicker: async () => {} })`, {
        testFile: true,
      }),
    ).toEqual([])
    expect(violations('a.test.ts', `vi.stubGlobal('window', { showDirectoryPicker: async () => {} })`)).toEqual([
      'a.test.ts：目录选择器',
    ])
    expect(violations('a.test.ts', `const handle = await window.showDirectoryPicker()`, { testFile: true })).toEqual([
      'a.test.ts：目录选择器',
    ])
    expect(
      violations(
        'a.test.ts',
        [
          `import { createMemoryDirectory } from '@novai/storage/memory'`,
          `const child = await root.getDirectoryHandle('chapters', { create: true })`,
        ].join('\n'),
        { testFile: true },
      ),
    ).toEqual(['a.test.ts：取目录句柄', 'a.test.ts：从子路径导入存储包'])

    // 经接缝拿目录对象、对它发动作；映射与集合的 values()
    expect(
      violations(
        'a.ts',
        [
          `import { getStorage, type Directory } from './storage'`,
          `const source = await getStorage().pickDirectory({ mode: 'read' })`,
          `const fs: Directory = project.fs`,
          `const entries = await fs.list('chapters')`,
          `await fs.move(from, to)`,
          `return [...byPath.values()]`,
          `for (const pending of confirmationMap.values()) {}`,
        ].join('\n'),
      ),
    ).toEqual([])
  })

  it('引擎源码都读进来了，接缝之外的文件（含测试）不碰句柄、不出现句柄类型，源码不提选择器、测试不调用它；源码不导入存储包，测试只从入口导入', () => {
    // 先确认源码都读进来了（模式写错时下面的断言会空跑通过）
    expect(SOURCES_BY_PATH.get('core/fs/project-fs.ts')).toContain('getStorage()')
    expect(SOURCES_BY_PATH.get('services/agent-service.ts')).toContain('confirmationMap.values()')
    expect(SOURCES_BY_PATH.get('core/fs/project-tree-cache.test.ts')).toContain("from '@novai/storage'")
    expect(SOURCES_BY_PATH.get('env.d.ts')).toBeDefined()
    // 测试辅助模块已随旧测试的假句柄一起删除
    expect(SOURCES_BY_PATH.has('core/fs/test-support.ts')).toBe(false)
    expect(SOURCES.map(([path]) => path)).not.toContain('core/fs/storage.ts')
    expect(SOURCES.map(([path]) => path)).not.toContain('core/fs/storage-boundary.test.ts')
    expect(SOURCES.map(([path]) => path)).toContain('env.d.ts')
    // 测试文件确实在受检范围内，免得规则只跑在源码上
    expect(SOURCES.filter(([path]) => isTestFile(path)).length).toBeGreaterThan(50)
    expect(SOURCES.map(([path]) => path)).toContain('core/fs/project-tree-cache.test.ts')

    expect(SOURCES.flatMap(([path, source]) => violations(path, source, { testFile: isTestFile(path) }))).toEqual([])
  })

  it('界面层不导入存储包，不出现目录句柄与目录选择器', () => {
    expect(APP_SOURCES_BY_PATH.has('stores/skill.ts')).toBe(true)
    expect(APP_SOURCES_BY_PATH.has('components/category/SkillList.vue')).toBe(true)
    expect(APP_SOURCES_BY_PATH.has('components/category/SkillList.spec.ts')).toBe(true)
    expect(APP_SOURCES_BY_PATH.get('env.d.ts')).toBeDefined()
    expect(APP_SOURCES_BY_PATH.has('main.ts')).toBe(true)

    expect([...APP_SOURCES_BY_PATH].flatMap(([path, source]) => violations(`app/${path}`, source))).toEqual([])
  })
})
