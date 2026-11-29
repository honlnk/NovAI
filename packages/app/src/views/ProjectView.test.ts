/**
 * 工具栏选分类前，盖在页面上的内容抽屉先让位（移动端 UI 适配计划阶段 5 补修）。
 * 判断规则本身在 workspace-panel 的单测里；这里看视图里的接线。视图依赖多、不整页挂载，
 * 直接断言源码（写法同 MarkdownRenderer 的样式断言）。
 */
import { describe, expect, it } from 'vitest'
import source from './ProjectView.vue?raw'

/** 取出某个函数的函数体（从函数签名那行到顶格的右花括号） */
function functionBody(name: string): string {
  const start = source.indexOf(`function ${name}(`)
  expect(start, `源码里找不到函数 ${name}`).toBeGreaterThan(-1)
  const end = source.indexOf('\n}', start)
  return source.slice(start, end)
}

describe('ProjectView 工具栏选分类', () => {
  it('工具栏的选分类事件走 handleSelectCategoryFromToolbar', () => {
    const bar = source.match(/<ActivityBar[\s\S]*?\/>/)?.[0]
    expect(bar, '源码里找不到 ActivityBar').toBeDefined()
    expect(bar).toContain('@select="handleSelectCategoryFromToolbar"')
  })

  it('内容抽屉盖着时先收起它，再选分类', () => {
    const body = functionBody('handleSelectCategoryFromToolbar')
    // 是否抽屉布局按内容面板自己的断点判断
    expect(body).toContain('window.matchMedia(CONTENT_PANEL_DRAWER_QUERY).matches')
    expect(body).toContain('shouldDismissContentPanelForCategoryPick(workspacePanel.value, isDrawerLayout)')
    // 收走在选分类之前
    const closeAt = body.indexOf('handleCloseContentPanel()')
    const selectAt = body.indexOf('selectCategory(category)')
    expect(closeAt).toBeGreaterThan(-1)
    expect(selectAt).toBeGreaterThan(closeAt)
  })
})

describe('ProjectView 内容面板宽度', () => {
  it('读取与恢复都走 resolveContentPanelWidth（没有记录时给默认宽度，不再被夹到最小值）', () => {
    // 缺陷回归：此前把存储接口的返回值直接转数字，没有记录时得到 0、被夹到 240，默认宽度 320 从未生效
    expect(functionBody('loadContentPanelWidth')).toContain(
      'resolveContentPanelWidth(localStorage.getItem(CONTENT_PANEL_WIDTH_KEY))',
    )
    expect(source).not.toMatch(/Number\(localStorage\.getItem\(/)
    expect(source).toContain('contentPanelWidth.value = resolveContentPanelWidth(String(width))')
    expect(source).toContain('@reset-width="contentPanelWidth = CONTENT_PANEL_DEFAULT_WIDTH"')
  })
})
