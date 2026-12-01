// @vitest-environment happy-dom
/**
 * 菜单限高（权限档位 / 模型菜单共用）：菜单向上弹出，限高按定位祖先上沿到可视区顶的余量算——
 * 矮视口 / 软键盘弹出时不出视口顶边，超出部分内滚。菜单打开期间视口或可视区变了要重量
 * （移动端 UI 适配计划阶段 5 真机验收：键盘弹着时点按钮，键盘被点收起，菜单却还按矮视口限高）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

import type { ProjectConfigView } from '@novai/core/services/types'
import type { ProviderConfig } from '@novai/core/types/project'
import { resolveProviderModelEntryView } from '@novai/core/services/mappers'
import PermissionPresetPicker from './PermissionPresetPicker.vue'
import ModelMenu from './ModelMenu.vue'
import { PICKER_MENU_MAX_HEIGHT, pickerMenuMaxHeight } from './picker-menu-height'

/** 模型菜单的项目配置夹具：一个可用供应商 + 一个可用模型，selection 指向它（视图形状，带生效配置） */
const menuConfigFixture = (() => {
  const provider: ProviderConfig = {
    providerId: 'deepseek',
    templateId: 'deepseek',
    name: 'DeepSeek',
    enabled: true,
    api: { type: 'anthropic', baseUrl: 'https://api.deepseek.com/anthropic' },
    apiKey: 'sk-test',
    models: [{ modelId: 'deepseek-flash', enabled: true, useRecommendedConfig: true, config: {} }],
  }
  const viewProvider = {
    ...provider,
    models: provider.models.map((entry) => resolveProviderModelEntryView(provider, entry)),
  }
  return {
    version: 2,
    project: { name: '测试书', createdAt: '', updatedAt: '' },
    models: {
      providers: [viewProvider],
      selection: { providerId: 'deepseek', modelId: 'deepseek-flash' },
    },
  } as unknown as ProjectConfigView
})()

vi.mock('../../stores/project', () => ({
  useProjectStore: () => ({
    currentProject: { id: 'p1', config: menuConfigFixture },
  }),
}))

const originalOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent')
const originalVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')

/** 菜单的定位祖先（桌面是按钮外壳，窄屏是输入区外壳）上沿落在 top 处 */
function mockMenuAnchorTop(top: number) {
  const anchor = { getBoundingClientRect: () => ({ top }) as DOMRect }
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get: () => anchor })
}

function restorePrototypes() {
  if (originalOffsetParent) {
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', originalOffsetParent)
  } else {
    delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent
  }
  if (originalVisualViewport) {
    Object.defineProperty(window, 'visualViewport', originalVisualViewport)
  } else {
    delete (window as { visualViewport?: unknown }).visualViewport
  }
  vi.restoreAllMocks()
}

function setVisualViewportTop(offsetTop: number) {
  Object.defineProperty(window, 'visualViewport', { value: { offsetTop }, configurable: true })
}

/** 可视区（软键盘只压缩可视区时顶边不在布局区顶）；记下注册、摘掉的监听 */
function mockVisualViewport(offsetTop: number) {
  const viewport = { offsetTop, addEventListener: vi.fn(), removeEventListener: vi.fn() }
  Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true })
  return viewport
}

function menuAnchoredAtTop(top: number) {
  return { offsetParent: { getBoundingClientRect: () => ({ top }) as DOMRect } } as unknown as HTMLElement
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('pickerMenuMaxHeight 菜单限高', () => {
  afterEach(() => {
    delete (window as { visualViewport?: unknown }).visualViewport
  })

  it('上方余量充足：限高 360px', () => {
    expect(pickerMenuMaxHeight(menuAnchoredAtTop(720))).toBe(360)
  })

  it('上方余量不足：限高收到定位祖先上沿（留间距），不出视口顶边', () => {
    expect(pickerMenuMaxHeight(menuAnchoredAtTop(214.7))).toBe(202)
  })

  it('可视区顶不在布局区顶（软键盘只压缩可视区）时，按可视区顶算', () => {
    setVisualViewportTop(300)
    expect(pickerMenuMaxHeight(menuAnchoredAtTop(500))).toBe(188)
  })

  it('极矮时保底 120px，仍可滚动', () => {
    expect(pickerMenuMaxHeight(menuAnchoredAtTop(20))).toBe(120)
  })

  it('菜单尚未渲染（无定位祖先）时用默认上限', () => {
    expect(pickerMenuMaxHeight(null)).toBe(PICKER_MENU_MAX_HEIGHT)
    expect(pickerMenuMaxHeight({ offsetParent: null } as unknown as HTMLElement)).toBe(PICKER_MENU_MAX_HEIGHT)
  })
})

describe('选择器接线：打开菜单时按定位祖先位置写限高', () => {
  afterEach(restorePrototypes)

  it('权限档位：矮视口下限高收到定位祖先上沿，菜单内滚', async () => {
    mockMenuAnchorTop(214)
    const wrapper = mount(PermissionPresetPicker, { props: { preset: 'full' } })

    await wrapper.find('button').trigger('click')
    await flushPromises()

    const menu = wrapper.find('[role="menu"]')
    expect(menu.exists()).toBe(true)
    expect(menu.attributes('style')).toContain('max-height: 202px')
    expect(menu.classes()).toContain('overflow-y-auto')
  })

  it('模型菜单：余量充足时限高 360px', async () => {
    mockMenuAnchorTop(720)
    const wrapper = mount(ModelMenu, { props: {} })

    await wrapper.find('[data-testid="model-menu-trigger"]').trigger('click')
    await flushPromises()

    const menu = wrapper.find('[role="menu"]')
    expect(menu.exists()).toBe(true)
    expect(menu.attributes('style')).toContain(`max-height: ${PICKER_MENU_MAX_HEIGHT}px`)
    expect(menu.classes()).toContain('overflow-y-auto')
  })
})

describe('选择器接线：菜单打开期间视口或可视区变化时重量', () => {
  afterEach(restorePrototypes)

  const maxHeightOf = (wrapper: VueWrapper) => wrapper.find('[role="menu"]').attributes('style')

  it('权限档位：键盘弹着时打开菜单，键盘收起后限高跟着放宽，整张菜单不用滚动', async () => {
    // 键盘弹出时输入卡片被顶到屏幕中部，上方余量只有 202px
    mockMenuAnchorTop(214)
    const wrapper = mount(PermissionPresetPicker, { props: { preset: 'full' } })
    await wrapper.find('button').trigger('click')
    await flushPromises()
    expect(maxHeightOf(wrapper)).toContain('max-height: 202px')

    // 键盘收起：输入卡片落回屏幕底部
    mockMenuAnchorTop(503)
    window.dispatchEvent(new Event('resize'))
    await nextTick()

    expect(maxHeightOf(wrapper)).toContain('max-height: 360px')
  })

  it('模型菜单：视口变矮（转屏、键盘弹出）时限高跟着收紧', async () => {
    mockMenuAnchorTop(503)
    const wrapper = mount(ModelMenu, { props: {} })
    await wrapper.find('[data-testid="model-menu-trigger"]').trigger('click')
    await flushPromises()
    expect(maxHeightOf(wrapper)).toContain('max-height: 360px')

    mockMenuAnchorTop(214)
    window.dispatchEvent(new Event('resize'))
    await nextTick()

    expect(maxHeightOf(wrapper)).toContain('max-height: 202px')
  })

  it('软键盘只压缩可视区时：按可视区顶重量', async () => {
    const viewport = mockVisualViewport(0)
    mockMenuAnchorTop(503)
    const wrapper = mount(PermissionPresetPicker, { props: { preset: 'full' } })
    await wrapper.find('button').trigger('click')
    await flushPromises()
    expect(viewport.addEventListener).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(maxHeightOf(wrapper)).toContain('max-height: 360px')

    // 键盘弹出：布局视口不变，可视区顶下移
    viewport.offsetTop = 300
    vi.mocked(viewport.addEventListener).mock.calls[0]![1](new Event('resize'))
    await nextTick()

    expect(maxHeightOf(wrapper)).toContain('max-height: 191px')
  })

  it('菜单没打开时视口变化不写限高；卸载时摘掉监听', async () => {
    const viewport = mockVisualViewport(0)
    mockMenuAnchorTop(503)
    const wrapper = mount(PermissionPresetPicker, { props: { preset: 'full' } })

    mockMenuAnchorTop(214)
    window.dispatchEvent(new Event('resize'))
    await nextTick()
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)

    wrapper.unmount()
    expect(viewport.removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function))
  })
})
