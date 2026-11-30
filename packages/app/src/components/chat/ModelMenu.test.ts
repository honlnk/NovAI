// @vitest-environment happy-dom
/**
 * 模型菜单挂载测试（多模型接入 W3，§2.6/§6 W3）：
 * 触发器三态（正常模型名+档位 / 所选不可用→选择模型 / 无可用→管理模型按钮）、
 * 菜单结构（供应商行、模型列表勾选与视觉徽标、思考强度滑杆、管理模型入口）、
 * 选模型写回（D9 换模型清档位）、滑杆 change 写回档位。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'

import type { ProjectConfigView } from '@novai/core/services/types'
import type { ProviderConfig } from '@novai/core/types/project'
import { resolveProviderModelEntryView } from '@novai/core/services/mappers'
import ModelMenu from './ModelMenu.vue'

const changeModelSelection = vi.fn(async () => null)
const changeReasoningLevel = vi.fn(async () => null)

vi.mock('../../stores/project', () => ({
  useProjectStore: () => ({
    currentProject: { id: 'p1', config: menuConfig },
    changeModelSelection,
    changeReasoningLevel,
  }),
}))

/** 视图形状夹具：两个供应商（DeepSeek 可用四档、自定义一个模型）；selection 默认指向 deepseek-flash */
let menuConfig: ProjectConfigView

function providerFixture(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    providerId: 'deepseek',
    templateId: 'deepseek',
    name: 'DeepSeek',
    enabled: true,
    api: { type: 'anthropic', baseUrl: 'https://api.deepseek.com/anthropic' },
    apiKey: 'sk-test',
    models: [{ modelId: 'deepseek-flash', enabled: true, useRecommendedConfig: true, config: {} }],
    ...overrides,
  }
}

function viewProvider(provider: ProviderConfig) {
  return { ...provider, models: provider.models.map((entry) => resolveProviderModelEntryView(provider, entry)) }
}

function setConfig(providers: ProviderConfig[], selection: ProjectConfigView['models']['selection']) {
  menuConfig = {
    version: 2,
    project: { name: '测试书', createdAt: '', updatedAt: '' },
    models: { providers: providers.map(viewProvider), selection },
  } as unknown as ProjectConfigView
}

const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`)

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  setConfig([providerFixture()], { providerId: 'deepseek', modelId: 'deepseek-flash' })
})

function mountMenu() {
  return mount(ModelMenu, { attachTo: document.body })
}

async function openMenu() {
  const wrapper = mountMenu()
  byTestId('model-menu-trigger')!.click()
  await nextTick()
  return wrapper
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('触发器三态', () => {
  it('正常态：显示模型 ID 与当前档位中文文案', () => {
    const wrapper = mountMenu()
    const trigger = byTestId('model-menu-trigger')!
    expect(trigger.textContent).toContain('deepseek-flash')
    expect(trigger.textContent).toContain('关闭')
    expect(trigger.getAttribute('title')).toBe('DeepSeek / deepseek-flash')
  })

  it('selection 指向不可用模型 → 触发器显示「选择模型」', () => {
    // 供应商另有可用模型（菜单仍有内容），但 selection 指向被停用的那条
    setConfig(
      [providerFixture({ models: [
        { modelId: 'deepseek-flash', enabled: false, useRecommendedConfig: true, config: {} },
        { modelId: 'deepseek-v4-pro', enabled: true, useRecommendedConfig: true, config: {} },
      ] })],
      { providerId: 'deepseek', modelId: 'deepseek-flash' },
    )
    mountMenu()
    expect(byTestId('model-menu-trigger')!.textContent).toContain('选择模型')
  })

  it('没有任何可用模型 → 触发器变成「管理模型」按钮', async () => {
    setConfig([], null)
    const wrapper = mountMenu()
    expect(byTestId('model-menu-manage-only')).not.toBeNull()
    expect(byTestId('model-menu-trigger')).toBeNull()
    byTestId('model-menu-manage-only')!.click()
    await nextTick()
    expect(wrapper.emitted('open-model-settings')).toHaveLength(1)
  })
})

describe('菜单结构与写回', () => {
  it('打开菜单：供应商行、模型列表（勾选、视觉徽标）、思考强度滑杆、管理模型入口', async () => {
    await openMenu()
    expect(byTestId('model-menu-popover')).not.toBeNull()
    expect(byTestId('model-menu-provider-deepseek')!.textContent).toContain('DeepSeek')
    const row = byTestId('model-menu-model-deepseek-flash')!
    expect(row.getAttribute('aria-checked')).toBe('true')
    expect(byTestId('model-menu-slider')).not.toBeNull()
    expect(byTestId('model-menu-manage')).not.toBeNull()
    // deepseek-flash 目录四档：滑杆 max = 3，两端「关闭 / 最高」
    expect(byTestId('model-menu-slider')!.getAttribute('max')).toBe('3')
  })

  it('视觉徽标按生效配置显示', async () => {
    setConfig([providerFixture()], { providerId: 'deepseek', modelId: 'deepseek-flash' })
    await openMenu()
    // deepseek-flash 目录标支持图片 → 视觉徽标在
    expect(byTestId('model-menu-model-deepseek-flash')!.textContent).toContain('视觉')
  })

  it('点同一个模型：不重复写回', async () => {
    await openMenu()
    byTestId('model-menu-model-deepseek-flash')!.click()
    await nextTick()
    expect(changeModelSelection).not.toHaveBeenCalled()
  })

  it('点另一供应商的模型：写回 selection（changeModelSelection），菜单关闭', async () => {
    const second = providerFixture({ providerId: 'custom-1', templateId: undefined, name: '自定义供应商', models: [{ modelId: 'gpt-x', enabled: true, useRecommendedConfig: true, config: {} }] })
    setConfig([providerFixture(), second], { providerId: 'deepseek', modelId: 'deepseek-flash' })
    const wrapper = await openMenu()
    byTestId('model-menu-provider-custom-1')!.click()
    await nextTick()
    byTestId('model-menu-model-gpt-x')!.click()
    await nextTick()
    expect(changeModelSelection).toHaveBeenCalledWith('p1', { providerId: 'custom-1', modelId: 'gpt-x' })
    expect(byTestId('model-menu-popover')).toBeNull()
    expect(wrapper.emitted('open-model-settings')).toBeUndefined()
  })

  it('单档模型只显示标题不出滑杆（§2.6）', async () => {
    // 手动完整配置 + 单档（目录兜底是两档，只有手动单档模型才是一档）
    const single = providerFixture({
      models: [{
        modelId: 'single-level',
        enabled: true,
        useRecommendedConfig: false,
        config: {
          contextWindow: 64000,
          maxOutputTokens: { max: 8192, map: '{"max_tokens":maxOutputTokens}' },
          reasoningLevel: { values: ['off'], map: '{"thinking":{"type":"disabled"}}' },
        },
      }],
    })
    setConfig([single], { providerId: 'deepseek', modelId: 'single-level' })
    await openMenu()
    expect(byTestId('model-menu-slider')).toBeNull()
    expect(byTestId('model-menu-efforts')!.textContent).toContain('思考强度')
  })

  it('滑杆 change 写回所选档位', async () => {
    await openMenu()
    const slider = byTestId('model-menu-slider') as HTMLInputElement
    slider.value = '2'
    slider.dispatchEvent(new Event('change'))
    await nextTick()
    expect(changeReasoningLevel).toHaveBeenCalledWith('p1', 'high')
  })

  it('触屏触点（触屏仿真体检抓过）：chip 上下外扩到 44px、模型行与滑杆盒子 44 高；触发器可收缩、档位徽标定宽', async () => {
    await openMenu()
    const chip = byTestId('model-menu-provider-deepseek')!.classList
    // chip 视觉 24px 高：靠 ::after 上下各外扩 10px
    for (const cls of ['pointer-coarse:relative', 'pointer-coarse:after:absolute', 'pointer-coarse:after:-top-2.5', 'pointer-coarse:after:-bottom-2.5']) {
      expect(chip.contains(cls)).toBe(true)
    }
    expect(byTestId('model-menu-model-deepseek-flash')!.classList.contains('pointer-coarse:min-h-11')).toBe(true)
    expect(byTestId('model-menu-slider')!.classList.contains('pointer-coarse:h-11')).toBe(true)
    // 窄屏工具行放不下时模型 ID 截断让位（根 min-w-0、按钮 max-w-full），不把用量环挤到下一行
    expect(byTestId('model-menu')!.classList.contains('min-w-0')).toBe(true)
    expect(byTestId('model-menu-trigger')!.classList.contains('max-w-full')).toBe(true)
    // 档位徽标定宽：切档位不改变触发器宽度（否则窄屏下菜单会跟着跳一行）
    const badge = byTestId('model-menu-trigger')!.querySelector('span.min-w-8')
    expect(badge).not.toBeNull()
    expect(badge!.classList.contains('text-center')).toBe(true)
  })

  it('「管理模型」入口 emit 打开设置', async () => {
    const wrapper = await openMenu()
    byTestId('model-menu-manage')!.click()
    await nextTick()
    expect(wrapper.emitted('open-model-settings')).toHaveLength(1)
    expect(byTestId('model-menu-popover')).toBeNull()
  })
})

describe('Ctrl/Cmd+M 快捷键（D10）', () => {
  it('Ctrl+M 打开菜单；Esc 关闭', async () => {
    mountMenu()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', ctrlKey: true, cancelable: true }))
    await nextTick()
    expect(byTestId('model-menu-popover')).not.toBeNull()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(byTestId('model-menu-popover')).toBeNull()
  })

  it('无修饰键的 M 不触发', () => {
    mountMenu()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm' }))
    expect(byTestId('model-menu-popover')).toBeNull()
  })
})
