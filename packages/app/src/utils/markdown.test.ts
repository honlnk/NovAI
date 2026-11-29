import { describe, expect, it } from 'vitest'

import { parseMarkdownBlocks } from './markdown-blocks'
import { renderMarkdown } from './markdown'

/**
 * 链接渲染测试：聊天正文链接新标签打开（SPA 内当前页跳转会顶掉应用）。
 */
describe('markdown 链接新标签打开', () => {
  it('markdown 链接带 target=_blank 与 noopener noreferrer', () => {
    const html = renderMarkdown('[来源](https://example.com/a)')
    expect(html).toContain('href="https://example.com/a"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
  })

  it('linkify 自动识别的裸 URL 同样生效', () => {
    const html = renderMarkdown('详见 https://zh.wikipedia.org/wiki/岳飞')
    expect(html).toContain('href="https://zh.wikipedia.org/wiki/')
    expect(html).toContain('target="_blank"')
  })

  it('重复渲染不叠加属性（token 每次重建，attrPush 只落一次）', () => {
    const source = '[链接](https://example.com)'
    const first = renderMarkdown(source)
    const second = renderMarkdown(source)
    expect(second).toBe(first)
    expect(second.match(/target=/g)).toHaveLength(1)
  })
})

/**
 * 表格横向滚动容器（移动端 UI 适配计划 §2.1）：每张表格外面包一层，表格之外的块不受影响。
 */
describe('markdown 表格外包横向滚动容器', () => {
  it('每张表格包在滚动容器里，容器只包表格', () => {
    const html = renderMarkdown('前文\n\n| 甲 | 乙 |\n| :-- | :-- |\n| 1 | 2 |\n\n后文')
    expect(html).toContain('<div class="md-table-scroll"><table>')
    expect(html).toContain('</table></div>')
    expect(html.startsWith('<p>前文</p>\n')).toBe(true)
    expect(html.endsWith('<p>后文</p>\n')).toBe(true)
    expect(html.match(/<table>/g)).toHaveLength(1)
    expect(html.match(/md-table-scroll/g)).toHaveLength(1)
  })

  it('没有表格的正文不产生容器', () => {
    expect(renderMarkdown('# 标题\n\n`<table>` 不是表格')).not.toContain('md-table-scroll')
  })

  it('块级渲染与整篇渲染一致（容器随块走）', () => {
    const source = '| 甲 | 乙 |\n| :-- | :-- |\n| 1 | 2 |'
    expect(parseMarkdownBlocks(source).map((block) => block.html).join('')).toBe(renderMarkdown(source))
  })
})
