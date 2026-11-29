/**
 * 存储层边界守卫（《存储层抽离施工计划》§4.6 守卫①）。
 *
 * 目录句柄的操作只能出现在存储包里：引擎经接缝模块（`core/fs/storage.ts`）把句柄换成目录对象，
 * 之后对它按相对路径发动作。谁再直接对句柄取子句柄、列举、删除、开写入流、查权限，就是绕过了存储层，
 * 慢存储上的句柄留用与改动登记都会漏掉它。调用点分散在三十多个文件里，靠自觉守不住：
 * 这里按原文读入引擎全部源码做文本断言。
 *
 * 1. 除接缝模块与测试辅助模块外，不得出现句柄操作的调用。
 * 2. 存储包只能被接缝模块与测试辅助模块导入。
 */
import { describe, expect, it } from 'vitest'

/**
 * 引擎全部源码。键是相对本文件的路径，构建工具已把能化简的部分化简掉
 * （同目录的文件只剩文件名，上一级是「../…」），下面统一换成相对引擎 src 的写法。
 */
const RAW_SOURCES = import.meta.glob<string>('../../**/*.ts', { eager: true, query: '?raw', import: 'default' })

/** 本文件在引擎 src 下两层（core/fs），键从这两层起算。 */
const SOURCE_ROOT = ['core', 'fs']

function toSourcePath(key: string): string {
  const segments = [...SOURCE_ROOT]
  for (const segment of key.split('/')) {
    if (segment === '..') segments.pop()
    else if (segment !== '.' && segment !== '') segments.push(segment)
  }
  return segments.join('/')
}

/** 引擎全部源码：相对 src 的路径 → 原文。 */
const SOURCES_BY_PATH = new Map(Object.entries(RAW_SOURCES).map(([key, source]) => [toSourcePath(key), source] as const))

/** 允许经手句柄、允许导入存储包的模块。测试辅助模块第 2 期才出现，先登记在这里。 */
const SEAM = new Set(['core/fs/storage.ts', 'core/fs/test-support.ts'])

/** 受检的源码：不含测试文件（守卫③第 4 期才扩到测试）与上面两个模块。 */
const SOURCES = [...SOURCES_BY_PATH].filter(([path]) => !/\.test\.ts$/.test(path) && !SEAM.has(path))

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

const STORAGE_IMPORT = /(?:from|import|require)\s*\(?\s*['"]@novai\/storage['"]/

/** 违规项（「文件：叫法」）。 */
function violations(file: string, source: string): string[] {
  const found = RAW_HANDLE_CALLS
    .filter(([pattern]) => pattern.test(source))
    .map(([, label]) => `${file}：${label}`)

  if (STORAGE_IMPORT.test(source)) {
    found.push(`${file}：直接导入存储包`)
  }
  return found
}

describe('存储层边界守卫', () => {
  it('规则自检：句柄操作与直接导入存储包会被抓到，经目录对象发动作的写法放行', () => {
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
    expect(violations('a.ts', `import { createDirectoryFromHandle } from '@novai/storage'`)).toEqual([
      'a.ts：直接导入存储包',
    ])
    expect(violations('a.ts', `const storage = await import('@novai/storage')`)).toEqual(['a.ts：直接导入存储包'])

    // 经接缝拿目录对象、对它发动作；映射与集合的 values()
    expect(
      violations(
        'a.ts',
        [
          `import { createDirectoryFromHandle } from './storage'`,
          `const fs = createDirectoryFromHandle(project.handle)`,
          `const entries = await fs.list('chapters')`,
          `return [...byPath.values()]`,
          `for (const pending of confirmationMap.values()) {}`,
        ].join('\n'),
      ),
    ).toEqual([])
  })

  it('引擎源码都读进来了，接缝与测试辅助模块之外的文件不碰句柄、不直接导入存储包', () => {
    // 先确认源码都读进来了（模式写错时下面的断言会空跑通过）
    expect(SOURCES_BY_PATH.get('core/fs/project-fs.ts')).toContain('createDirectoryFromHandle')
    expect(SOURCES_BY_PATH.get('services/agent-service.ts')).toContain('confirmationMap.values()')
    expect(SOURCES_BY_PATH.get('core/fs/project-tree-cache.test.ts')).toBeDefined()
    expect(SOURCES.map(([path]) => path)).not.toContain('core/fs/storage.ts')
    expect(SOURCES.map(([path]) => path)).not.toContain('core/fs/project-tree-cache.test.ts')

    expect(SOURCES.flatMap(([path, source]) => violations(path, source))).toEqual([])
  })
})
