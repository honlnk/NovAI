// @vitest-environment happy-dom
/**
 * MarkdownRenderer frontmatter 透传回归（文件预览卡片化计划 Step 3 真机回归增补）：
 * path prop 必须透传给 FrontmatterCard 作展开态记忆键——缺省时同一实例切换文件
 * （frontmatter 块 key 恒为 0，组件被复用）会把展开态泄漏到下一个文件。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import MarkdownRenderer from './MarkdownRenderer.vue'
// 样式块随单文件组件编译，测试环境不注入页面：样式声明直接断言源码
import source from './MarkdownRenderer.vue?raw'

const SKILL_PATH = 'skills/透传回归/SKILL.md'
const ELEMENT_PATH = 'elements/characters/透传回归.md'
// 模块级展开态记忆跨用例共享，复用切换用例用独立路径避免继承上一用例的状态
const SKILL_PATH_B = 'skills/透传回归B/SKILL.md'
const ELEMENT_PATH_B = 'elements/characters/透传回归B.md'
const SKILL_SOURCE =
  '---\nname: 去AI味\ndescription: 把 AI 生成的段落改回"人写的"质感。\n---\n\n# 去 AI 味\n\n正文。'
const ELEMENT_SOURCE =
  '---\nname: 李世民\ntype: character\ntags: [皇帝]\n---\n\n# 李世民\n\n正文。'

describe('MarkdownRenderer frontmatter 透传', () => {
  it('frontmatter 开启时渲染卡片，path 透传为展开态记忆键', async () => {
    const wrapper = mount(MarkdownRenderer, {
      props: { content: SKILL_SOURCE, frontmatter: true, path: SKILL_PATH },
    })
    const bar = wrapper.find('[data-testid="frontmatter-bar"]')
    expect(bar.exists()).toBe(true)
    expect(bar.attributes('aria-expanded')).toBe('false')
    await bar.trigger('click')
    expect(wrapper.find('[data-testid="frontmatter-bar"]').attributes('aria-expanded')).toBe(
      'true',
    )
    wrapper.unmount()

    // 卸载后同路径重挂：记忆生效保持展开
    const again = mount(MarkdownRenderer, {
      props: { content: SKILL_SOURCE, frontmatter: true, path: SKILL_PATH },
    })
    expect(again.find('[data-testid="frontmatter-bar"]').attributes('aria-expanded')).toBe('true')
    again.unmount()
  })

  it('实例复用切换文件（content+path 同变）：展开态不泄漏、切回恢复', async () => {
    const wrapper = mount(MarkdownRenderer, {
      props: { content: SKILL_SOURCE, frontmatter: true, path: SKILL_PATH_B },
    })
    await wrapper.find('[data-testid="frontmatter-bar"]').trigger('click')
    expect(wrapper.find('[data-testid="frontmatter-bar"]').attributes('aria-expanded')).toBe(
      'true',
    )

    // 模拟 FilePanelBody 复用实例切到另一文件（两个文件的 frontmatter 块 key 同为 0）
    await wrapper.setProps({ content: ELEMENT_SOURCE, path: ELEMENT_PATH_B })
    const newBar = wrapper.find('[data-testid="frontmatter-bar"]')
    expect(newBar.text()).toContain('李世民')
    expect(newBar.attributes('aria-expanded')).toBe('false')

    // 切回原文件：按路径记忆恢复展开
    await wrapper.setProps({ content: SKILL_SOURCE, path: SKILL_PATH })
    expect(wrapper.find('[data-testid="frontmatter-bar"]').attributes('aria-expanded')).toBe(
      'true',
    )
    wrapper.unmount()
  })

  it('frontmatter 缺省（聊天路径）不识别围栏，无卡片', () => {
    const wrapper = mount(MarkdownRenderer, { props: { content: SKILL_SOURCE } })
    expect(wrapper.find('[data-testid="frontmatter-card"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

/**
 * 顶层代码围栏走 CodeBlock（带复制栏，代码块一键复制）；其余块仍是 v-html。
 * 流式追加时围栏块的 key 稳定 → CodeBlock 实例复用，复制按钮不重建。
 */
describe('MarkdownRenderer 代码围栏', () => {
  it('顶层代码围栏渲染为带复制栏的代码块，复制栏只出现在代码块里', () => {
    const wrapper = mount(MarkdownRenderer, {
      props: { content: '说明\n\n```yaml\nname: 陈砚\n```\n\n后文' },
    })
    const block = wrapper.find('.md-code-block')
    expect(block.exists()).toBe(true)
    expect(block.find('span').text()).toBe('yaml')
    expect(block.find('pre code').classes()).toContain('language-yaml')
    expect(block.find('pre code').element.textContent).toBe('name: 陈砚\n')
    expect(block.find('button').text()).toBe('复制')
    expect(wrapper.findAll('button')).toHaveLength(1)
    expect(wrapper.findAll('.markdown-block').map((node) => node.text())).toEqual(['说明', '后文'])
    wrapper.unmount()
  })

  it('流式追加：围栏增长、闭合时复制按钮不重建（同一 DOM 节点）', async () => {
    const wrapper = mount(MarkdownRenderer, {
      props: { content: '说明\n\n```yaml\nname: 陈砚', streaming: true },
    })
    const button = wrapper.find('.md-code-block button')
    expect(button.exists()).toBe(true)
    const element = button.element

    await wrapper.setProps({
      content: '说明\n\n```yaml\nname: 陈砚\nage: 26\n```\n\n后文',
      streaming: false,
    })
    expect(wrapper.find('.md-code-block button').element).toBe(element)
    expect(wrapper.find('.md-code-block pre code').element.textContent).toBe('name: 陈砚\nage: 26\n')
    wrapper.unmount()
  })
})

/**
 * 移动端 UI 适配计划 §2.1／§2.5／§3.2：表格落在横向滚动容器里；长链接与长行内代码留在消息列内；
 * 窄屏正文 16px、代码自动折行，桌面保持横向滚动（样式声明随源码断言）。
 */
describe('MarkdownRenderer 移动端适配', () => {
  it('表格渲染在横向滚动容器里，表格外没有多余的包裹', () => {
    const wrapper = mount(MarkdownRenderer, {
      props: { content: '说明\n\n| 甲 | 乙 |\n| :-- | :-- |\n| 1 | 2 |' },
    })
    const scroller = wrapper.find('.md-table-scroll')
    expect(scroller.exists()).toBe(true)
    // 容器直接落在表格所在的顶层块里，段落等其它块不受影响
    expect(scroller.element.parentElement?.className).toBe('markdown-block')
    expect(wrapper.findAll('.markdown-block')[0].element.textContent?.trim()).toBe('说明')
    expect(scroller.find('table').exists()).toBe(true)
    expect(scroller.element.children).toHaveLength(1)
    wrapper.unmount()
  })

  it('链接与行内代码原样渲染（断行交给样式）', () => {
    const wrapper = mount(MarkdownRenderer, {
      props: {
        content: '[来源](https://example.com/very/long/path/without/breaks) 与 `a_very_long_identifier_name`',
      },
    })
    const link = wrapper.find('.markdown-block a')
    expect(link.attributes('href')).toBe(
      'https://example.com/very/long/path/without/breaks',
    )
    expect(link.text()).toBe('来源')
    expect(wrapper.find('.markdown-block p > code').text()).toBe('a_very_long_identifier_name')
    wrapper.unmount()
  })

  it('样式声明：表格容器、链接与行内代码断行、窄屏 16px 与代码折行、窄屏表格、桌面横向滚动', () => {
    // 表格滚动容器
    expect(source).toContain('.markdown-body .md-table-scroll {')
    expect(source).toMatch(/\.markdown-body \.md-table-scroll \{[^}]*overflow-x: auto;/)
    expect(source).toMatch(/\.markdown-body \.md-table-scroll \{[^}]*overscroll-behavior-x: contain;/)
    // 桌面：代码块保持横向滚动
    expect(source).toMatch(/\.markdown-body pre \{[^}]*overflow-x: auto;/)
    // 窄屏：正文 16px、代码折行
    const narrow = source.slice(source.indexOf('@media (width < 40rem)'))
    expect(narrow).toMatch(/\.markdown-body \{[^}]*font-size: 16px;/)
    expect(narrow).toMatch(/\.markdown-body pre \{[^}]*white-space: pre-wrap;/)
    expect(narrow).toMatch(/\.markdown-body pre \{[^}]*overflow-wrap: anywhere;/)
    // 窄屏：表格左右内边距收窄；五列以上的表格每个单元格至少 4em 宽（放不下就在容器里横向滑动）
    expect(narrow).toMatch(/\.markdown-body th,\n\s*\.markdown-body td \{[^}]*padding-inline: 0\.5em;/)
    expect(narrow).toMatch(
      /\.md-table-scroll:has\(tr > :nth-child\(5\)\) th,\n\s*\.markdown-body \.md-table-scroll:has\(tr > :nth-child\(5\)\) td \{[^}]*min-width: 4em;/,
    )
    // 桌面：单元格内边距不变，没有最小宽度
    expect(source).toMatch(/^\.markdown-body th,\n\.markdown-body td \{\n  padding: 0\.5em 1em;/m)
    expect(source).not.toMatch(/\.markdown-body th,\n\.markdown-body td \{[^}]*min-width/)
    // 链接与行内代码允许在任意位置断行
    expect(source).toMatch(/\.markdown-body a \{[^}]*overflow-wrap: anywhere;/)
    expect(source).toMatch(
      /\.markdown-body :not\(pre\) > code \{[^}]*overflow-wrap: anywhere;/,
    )
    // 桌面正文仍是 14px（媒体查询之外的那条）
    expect(source).toMatch(/^\.markdown-body \{\n  font-size: 14px;/m)
  })
})
