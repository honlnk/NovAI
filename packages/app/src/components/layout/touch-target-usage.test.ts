/**
 * 触屏触点常量与鼠标环境样式共存的两条规则（桌面回归修复）。
 *
 * 移动端 UI 适配给图标按钮换上了触屏触点常量，常量只带 pointer-coarse: 前缀的内边距。调用处把原来的
 * 内边距类删掉只留常量，鼠标环境下按钮就没有内边距了，缩成图标本身大小——对话头部的 GitHub 与面板开关、
 * 首页的 GitHub、各列表的刷新按钮都中过招。另一处：只在某个断点出现的按钮包在提示组件里，隐藏只写在
 * 按钮上，外壳仍在弹性容器里占一格间距（桌面的分类列表标题行因此多出 4px）。
 *
 * 调用处有三十多个、分布在十几个文件里，逐个挂载断言不现实：这里用 Vue 的模板解析器扫全部单文件组件的
 * 源码（按原文引入，不挂载）。
 *
 * 1. 标签上用了触屏的内边距常量（TOUCH_ICON_BUTTON_16／20），同一个标签上必须原样留着它顶替的不带
 *    pointer-coarse: 前缀的 p-* 内边距类；用了小图形按钮常量（TOUCH_GLYPH_BUTTON）的，留着任意方向的
 *    内边距类即可。只在触屏布局里出现的控件列在 EXEMPT 里。
 * 2. 提示组件（Tooltip）里包着的元素带断点隐藏类时，外壳（trigger-class）要在同一个断点隐藏。
 */
import { parse } from 'vue/compiler-sfc'
import type { TemplateCompiler } from 'vue/compiler-sfc'
import { describe, expect, it } from 'vitest'

/**
 * 全部单文件组件的源码。键是相对本文件的路径，构建工具已把能化简的部分化简掉
 *（同目录的文件只剩文件名，上一级是「../…」，上两级是「../../…」）。
 */
const RAW_SOURCES = import.meta.glob<string>('../../**/*.vue', { eager: true, query: '?raw', import: 'default' })
/** 键换成相对 src 的写法（components/layout/ChatPanel.vue），与 EXEMPT 的键对上 */
const SOURCES = new Map(
  Object.entries(RAW_SOURCES).map(([key, source]) => {
    const segments: string[] = []
    for (const segment of ['components', 'layout', ...key.split('/')]) {
      if (segment === '..') segments.pop()
      else if (segment !== '.') segments.push(segment)
    }
    return [segments.join('/'), source] as const
  }),
)

/**
 * 模板节点的类型编号，取自编译器核心的 NodeTypes。运行时的 vue/compiler-sfc 不导出这个枚举
 *（只导出解析函数），这里按值对照。
 */
const NODE = { ELEMENT: 1, SIMPLE_EXPRESSION: 4, ATTRIBUTE: 6, DIRECTIVE: 7 } as const

type TemplateNode = ReturnType<TemplateCompiler['parse']>['children'][number]
type TemplateElement = Extract<TemplateNode, { tag: string }>

/** 触屏的内边距常量：触屏下把按钮自身的内边距加大（顶替原来的 p-*） */
const TOUCH_PADDING = /\bTOUCH_ICON_BUTTON_(?:16|20)\b/
/** 触屏的小图形按钮常量：触屏下自身撑到 44×44（不改内边距，鼠标环境的尺寸全靠原有的类） */
const TOUCH_GLYPH = /\bTOUCH_GLYPH_BUTTON\b/
/** 鼠标环境的内边距类，不带变体前缀（p-1、p-1.5、p-[6px] 一类） */
const MOUSE_PADDING = /(?:^|[\s'"[(,])p-(?:\d+(?:\.\d+)?|\[[^\]]+\])(?![\w-])/
/** 同上，单轴的也算（px-1、py-0.5 一类） */
const MOUSE_PADDING_AXIS = /(?:^|[\s'"[(,])p[xytblr]?-(?:\d+(?:\.\d+)?|\[[^\]]+\])(?![\w-])/
/** 断点隐藏类（hidden、lg:hidden、max-lg:hidden 一类） */
const HIDDEN_CLASS = /(?<![\w-])(?:[a-z-]+:)?hidden(?![\w-])/g

/**
 * 不受规则 1 约束的标签。断点隐藏类不算豁免理由：窄于断点的鼠标窗口（笔记本半屏）里控件照样出现。
 */
const EXEMPT: Record<string, string[]> = {
  // 提示词列表的激活标记：不是按钮，鼠标环境下是一个没有底色的字符标记
  'components/category/PromptList.vue': ['span'],
}

function templateElements(source: string): TemplateElement[] {
  const { descriptor } = parse(source)
  if (!descriptor.template) return []
  const out: TemplateElement[] = []
  const walk = (node: TemplateNode) => {
    if (node.type === NODE.ELEMENT) out.push(node as TemplateElement)
    if ('children' in node) for (const child of node.children) walk(child as TemplateNode)
  }
  walk(descriptor.template.ast as unknown as TemplateNode)
  return out
}

/** 标签上与样式类有关的属性原文（静态 class 与 :class 绑定表达式），拼成一段 */
function classSource(el: TemplateElement): string {
  const parts: string[] = []
  for (const prop of el.props) {
    if (prop.type === NODE.ATTRIBUTE && prop.name === 'class') parts.push(prop.value?.content ?? '')
    if (
      prop.type === NODE.DIRECTIVE &&
      prop.name === 'bind' &&
      prop.arg?.type === NODE.SIMPLE_EXPRESSION &&
      prop.arg.content === 'class' &&
      prop.exp?.type === NODE.SIMPLE_EXPRESSION
    ) {
      parts.push(prop.exp.content)
    }
  }
  return parts.join(' ')
}

/** 规则 1 的违规项：用了触屏触点常量、却没留鼠标环境内边距的标签（「文件：标签」） */
function paddingViolations(file: string, source: string): string[] {
  const exempt = EXEMPT[file] ?? []
  return templateElements(source)
    .filter((el) => !exempt.includes(el.tag))
    .filter((el) => {
      const classes = classSource(el)
      // 内边距常量顶替的就是 p-*：必须原样留着。小图形按钮的尺寸写法不一，单轴的内边距也算留着
      if (TOUCH_PADDING.test(classes)) return !MOUSE_PADDING.test(classes)
      if (TOUCH_GLYPH.test(classes)) return !MOUSE_PADDING_AXIS.test(classes)
      return false
    })
    .map((el) => `${file}：<${el.tag}>`)
}

/** 规则 2 的违规项：提示组件里包着的元素在某个断点隐藏，外壳没在同一个断点隐藏 */
function wrapperViolations(file: string, source: string): string[] {
  const out: string[] = []
  for (const tooltip of templateElements(source)) {
    if (tooltip.tag !== 'Tooltip') continue
    const inner = tooltip.children.find((child) => child.type === NODE.ELEMENT) as TemplateElement | undefined
    if (!inner) continue
    let wrapperHidden = ''
    for (const prop of tooltip.props) {
      if (prop.type === NODE.ATTRIBUTE && prop.name === 'trigger-class') wrapperHidden = prop.value?.content ?? ''
    }
    for (const token of classSource(inner).match(HIDDEN_CLASS) ?? []) {
      if (!wrapperHidden.includes(token)) {
        out.push(`${file}：<${inner.tag}> 带 ${token}，外壳 ${wrapperHidden ? `只带「${wrapperHidden}」` : '没传 trigger-class'}`)
      }
    }
  }
  return out
}

const sfc = (template: string) => `<template>${template}</template>`

describe('触屏触点常量与鼠标环境样式共存', () => {
  it('规则 1 自检：内边距只留触屏常量的写法会被抓到，保留鼠标环境内边距的写法放行', () => {
    expect(paddingViolations('a.vue', sfc(`<button :class="[TOUCH_ICON_BUTTON_20, 'rounded-lg']" />`))).toEqual(['a.vue：<button>'])
    expect(paddingViolations('a.vue', sfc(`<button :class="[TOUCH_ICON_BUTTON_20, 'rounded-lg pointer-coarse:p-3']" />`))).toEqual(['a.vue：<button>'])
    expect(paddingViolations('a.vue', sfc(`<button :class="[TOUCH_ICON_BUTTON_20, 'rounded-lg p-1.5']" />`))).toEqual([])
    expect(paddingViolations('a.vue', sfc(`<button :class="TOUCH_ICON_BUTTON_20" class="rounded-lg p-1.5" />`))).toEqual([])
    // 小图形按钮不改内边距：单轴的内边距也算留着鼠标环境的尺寸
    expect(paddingViolations('a.vue', sfc(`<button :class="[TOUCH_GLYPH_BUTTON, 'rounded px-1']" />`))).toEqual([])
    expect(paddingViolations('a.vue', sfc(`<button :class="[TOUCH_GLYPH_BUTTON, 'shrink-0 rounded']" />`))).toEqual(['a.vue：<button>'])
    // 内边距常量顶替的是 p-*：只留 px-* 不算
    expect(paddingViolations('a.vue', sfc(`<button :class="[TOUCH_ICON_BUTTON_16, 'rounded px-1']" />`))).toEqual(['a.vue：<button>'])
  })

  it('仓库里用了触屏触点常量的标签都留着鼠标环境的内边距', () => {
    // 先确认源码都读进来了（模式写错时下面的断言会空跑通过）
    expect(SOURCES.get('components/layout/ChatPanel.vue')).toContain('TOUCH_ICON_BUTTON_20')
    expect(SOURCES.get('views/HomeView.vue')).toContain('TOUCH_ICON_BUTTON_20')
    const violations = [...SOURCES].flatMap(([key, source]) => paddingViolations(key, source))
    expect(violations).toEqual([])
  })

  it('规则 2 自检：外壳没跟着隐藏会被抓到，带了同一个断点的隐藏类放行', () => {
    const inner = `<button :class="[TOUCH_ICON_BUTTON_16, 'p-1.5 lg:hidden']" />`
    expect(wrapperViolations('a.vue', sfc(`<Tooltip text="关闭">${inner}</Tooltip>`))).toEqual(['a.vue：<button> 带 lg:hidden，外壳 没传 trigger-class'])
    expect(wrapperViolations('a.vue', sfc(`<Tooltip text="关闭" trigger-class="shrink-0">${inner}</Tooltip>`))).toEqual(['a.vue：<button> 带 lg:hidden，外壳 只带「shrink-0」'])
    expect(wrapperViolations('a.vue', sfc(`<Tooltip text="关闭" trigger-class="shrink-0 lg:hidden">${inner}</Tooltip>`))).toEqual([])
  })

  it('仓库里包在提示组件中的元素带断点隐藏类时，外壳都在同一个断点隐藏', () => {
    const violations = [...SOURCES].flatMap(([key, source]) => wrapperViolations(key, source))
    expect(violations).toEqual([])
  })
})
