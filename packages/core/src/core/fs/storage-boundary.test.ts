/**
 * 存储层边界守卫（《存储层抽离施工计划》§4.6 守卫①②与界面侧守卫）。
 *
 * 目录句柄的操作只能出现在存储包里：引擎经接缝模块（`core/fs/storage.ts`）把句柄换成目录对象，
 * 之后对它按相对路径发动作。谁再直接对句柄取子句柄、列举、删除、开写入流、查权限，就是绕过了存储层，
 * 慢存储上的句柄留用与改动登记都会漏掉它。调用点分散在三十多个文件里，靠自觉守不住：
 * 这里按原文读入源码做文本断言。
 *
 * 1. 引擎里除接缝模块与测试辅助模块外，不得出现句柄操作的调用（守卫①）。
 * 2. 引擎里不得出现目录句柄类型与目录选择器；存储包只能被接缝模块与测试辅助模块导入（守卫②）。
 * 3. 界面层不得导入存储包，不得出现目录句柄与目录选择器。
 *
 * 守卫②的范围第 4 期才扩到引擎的测试文件（守卫③）。
 */
import { describe, expect, it } from 'vitest'

/** 引擎全部源码；界面层全部源码（脚本、组件与它们的测试）。 */
const RAW_SOURCES = import.meta.glob<string>('../../**/*.ts', { eager: true, query: '?raw', import: 'default' })
const RAW_APP_SOURCES = import.meta.glob<string>('../../../../app/src/**/*.{ts,vue}', {
  eager: true,
  query: '?raw',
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

/** 允许经手句柄、允许导入存储包的模块。 */
const SEAM = new Set(['core/fs/storage.ts', 'core/fs/test-support.ts'])

/** 两边各自的环境声明：里面的句柄类型第 3 期才删，在那之前豁免。 */
const DECLARATIONS = new Set(['env.d.ts'])

/** 受检的引擎源码：不含测试文件（守卫③第 4 期才扩到测试）、接缝与测试辅助两个模块、环境声明。 */
const SOURCES = [...SOURCES_BY_PATH].filter(
  ([path]) => !/\.test\.ts$/.test(path) && !SEAM.has(path) && !DECLARATIONS.has(path),
)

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

const STORAGE_IMPORT = /(?:from|import|require)\s*\(?\s*['"]@novai\/storage['"]/

/** 违规项（「文件：叫法」）。 */
function violations(file: string, source: string): string[] {
  const found = RAW_HANDLE_CALLS
    .filter(([pattern]) => pattern.test(source))
    .map(([, label]) => `${file}：${label}`)

  if (HANDLE_TYPE.test(source)) {
    found.push(`${file}：目录句柄类型`)
  }
  if (DIRECTORY_PICKER.test(source)) {
    found.push(`${file}：目录选择器`)
  }
  if (STORAGE_IMPORT.test(source)) {
    found.push(`${file}：直接导入存储包`)
  }
  return found
}

describe('存储层边界守卫', () => {
  it('规则自检：句柄操作、句柄类型、选择器与直接导入存储包会被抓到，经目录对象发动作的写法放行', () => {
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
    expect(violations('a.ts', `import { createDirectoryFromHandle } from '@novai/storage'`)).toEqual([
      'a.ts：直接导入存储包',
    ])
    expect(violations('a.ts', `const storage = await import('@novai/storage')`)).toEqual(['a.ts：直接导入存储包'])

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

  it('引擎源码都读进来了，接缝与测试辅助模块之外的文件不碰句柄、不出现句柄类型与选择器、不直接导入存储包', () => {
    // 先确认源码都读进来了（模式写错时下面的断言会空跑通过）
    expect(SOURCES_BY_PATH.get('core/fs/project-fs.ts')).toContain('getStorage()')
    expect(SOURCES_BY_PATH.get('services/agent-service.ts')).toContain('confirmationMap.values()')
    expect(SOURCES_BY_PATH.get('core/fs/project-tree-cache.test.ts')).toBeDefined()
    expect(SOURCES_BY_PATH.get('env.d.ts')).toContain('interface FileSystemDirectoryHandle')
    expect(SOURCES_BY_PATH.get('core/fs/test-support.ts')).toContain("from '@novai/storage'")
    expect(SOURCES.map(([path]) => path)).not.toContain('core/fs/storage.ts')
    expect(SOURCES.map(([path]) => path)).not.toContain('core/fs/test-support.ts')
    expect(SOURCES.map(([path]) => path)).not.toContain('env.d.ts')
    expect(SOURCES.map(([path]) => path)).not.toContain('core/fs/project-tree-cache.test.ts')

    expect(SOURCES.flatMap(([path, source]) => violations(path, source))).toEqual([])
  })

  it('界面层不导入存储包，不出现目录句柄与目录选择器', () => {
    expect(APP_SOURCES_BY_PATH.has('stores/skill.ts')).toBe(true)
    expect(APP_SOURCES_BY_PATH.has('components/category/SkillList.vue')).toBe(true)
    expect(APP_SOURCES_BY_PATH.has('components/category/SkillList.spec.ts')).toBe(true)
    expect(APP_SOURCES_BY_PATH.get('env.d.ts')).toContain('interface FileSystemDirectoryHandle')

    const checked = [...APP_SOURCES_BY_PATH].filter(([path]) => !DECLARATIONS.has(path))
    expect(checked.flatMap(([path, source]) => violations(`app/${path}`, source))).toEqual([])
  })
})
