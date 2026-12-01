// @vitest-environment happy-dom
/**
 * 「模型」页签组件挂载测试（多模型接入 W2，验收点 A7 的逻辑部分）：
 * 供应商列表与详情的主从切换、从模板创建预填内置模型（D20）、创建自定义供应商、
 * 删除供应商清空选择、模型配置弹窗的校验与保存（含首个可用模型自动设为主模型）、
 * 空态文案。SettingsModal 的 600ms 自动保存与 models 整组替换链路不在本测试面内。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'

import type { ProjectConfig } from '@novai/core/types/project'
import ModelsSettingsPanel from './ModelsSettingsPanel.vue'

import { cloneModelsConfig } from '../../utils/models-config'

function providerFixture(overrides: Partial<ProjectConfig['models']['providers'][number]> = {}) {
  return {
    providerId: 'deepseek',
    templateId: 'deepseek',
    name: 'DeepSeek',
    enabled: true,
    api: { type: 'anthropic' as const, baseUrl: 'https://api.deepseek.com/anthropic' },
    apiKey: 'sk-test',
    models: [
      { modelId: 'deepseek-flash', enabled: true, useRecommendedConfig: true, config: {} },
    ],
    ...overrides,
  }
}

function formFixture(providers: ProjectConfig['models']['providers'] = [], selection: ProjectConfig['models']['selection'] = null) {
  return cloneModelsConfig({ providers, selection } as never)
}

let wrapper: ReturnType<typeof mount> | undefined

function mountPanel(form: ProjectConfig['models']) {
  wrapper = mount(ModelsSettingsPanel, {
    attachTo: document.body,
    props: { form },
  })
  return wrapper
}

const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`)

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  document.body.innerHTML = ''
})

describe('供应商列表与详情', () => {
  it('无供应商时显示空态引导文案', () => {
    mountPanel(formFixture())
    expect(byTestId('models-providers-empty')?.textContent).toContain('还没有供应商')
  })

  it('供应商行显示完整性与主模型标记；点行进详情（宽屏两栏共存）', async () => {
    const form = formFixture([providerFixture()], { providerId: 'deepseek', modelId: 'deepseek-flash' })
    mountPanel(form)
    const row = byTestId('models-provider-row-deepseek')!
    expect(row.textContent).toContain('DeepSeek')
    // 配置完整 + Key 已填 → 无红色提示
    expect(row.textContent).not.toContain('未填写 API Key')

    row.click()
    await nextTick()
    const name = byTestId('provider-name')
    expect(name?.textContent?.trim()).toBe('DeepSeek')
    // 主模型在此供应商 → 标记 + 模型行渲染
    expect(document.body.textContent).toContain('deepseek-flash')
    expect(document.body.textContent).toContain('视觉')
    // 目录解析出的窗口徽标（deepseek-flash → 1M）
    expect(document.body.textContent).toContain('1M')
  })

  it('Key 为空的供应商行显示红字提示', () => {
    const form = formFixture([providerFixture({ apiKey: '' })], null)
    mountPanel(form)
    expect(byTestId('models-provider-row-deepseek')?.textContent).toContain('未填写 API Key')
  })

  it('空模型列表显示 ZCode 同款空态文案', async () => {
    const form = formFixture([providerFixture({ models: [] })], null)
    mountPanel(form)
    byTestId('models-provider-row-deepseek')!.click()
    await nextTick()
    expect(byTestId('provider-models-empty')?.textContent).toContain('当前没有配置模型，添加模型后可在聊天中使用。')
  })

  it('删除供应商清空指向它的 selection 并立即保存', async () => {
    const form = formFixture([providerFixture()], { providerId: 'deepseek', modelId: 'deepseek-flash' })
    const panel = mountPanel(form)
    byTestId('models-provider-row-deepseek')!.click()
    await nextTick()

    byTestId('provider-more')!.click()
    await nextTick()
    byTestId('provider-delete')!.click()
    await nextTick()
    byTestId('provider-delete-confirm')!.querySelector<HTMLButtonElement>('button')!.click()
    await nextTick()

    expect(form.providers).toHaveLength(0)
    expect(form.selection).toBeNull()
    // 只有删除链路 emit 一次（选中进详情不发保存）
    expect(panel.emitted('save-immediately')).toHaveLength(1)
  })
})

describe('从模板创建供应商（D20）', () => {
  it('模板选择页有返回；选 DeepSeek 模板预填内置模型与连接信息并立即保存', async () => {
    const form = formFixture()
    const panel = mountPanel(form)

    byTestId('models-add-provider')!.click()
    await nextTick()
    const deepseekCard = byTestId('template-picker-deepseek')!
    expect(deepseekCard.textContent).toContain('DeepSeek')
    expect(byTestId('template-picker-custom')?.textContent).toContain('创建自定义供应商')

    byTestId('template-picker-back')!.click()
    await nextTick()
    expect(byTestId('template-picker-deepseek')).toBeNull()
    byTestId('models-add-provider')!.click()
    await nextTick()

    byTestId('template-picker-deepseek')!.click()
    await nextTick()

    expect(form.providers).toHaveLength(1)
    const created = form.providers[0]!
    expect(created.templateId).toBe('deepseek')
    expect(created.name).toBe('DeepSeek')
    expect(created.api).toEqual({ type: 'anthropic', baseUrl: 'https://api.deepseek.com/anthropic' })
    // D20：内置清单预填（deepseek-flash 与 deepseek-v4-pro）
    expect(created.models.map((model) => model.modelId).sort()).toEqual(['deepseek-flash', 'deepseek-v4-pro'])
    // 新供应商自动选中进详情
    expect(byTestId('provider-name')?.textContent?.trim()).toBe('DeepSeek')
    expect(panel.emitted('save-immediately')).toHaveLength(1)
  })

  it('重名模板供应商 ID 追加序号', async () => {
    const form = formFixture([providerFixture()])
    mountPanel(form)
    byTestId('models-add-provider')!.click()
    await nextTick()
    byTestId('template-picker-deepseek')!.click()
    await nextTick()
    expect(form.providers[1]!.providerId).toBe('deepseek-2')
  })

  it('创建自定义供应商：默认名 + openai 接口 + 空模型列表，行上提示填地址', async () => {
    const form = formFixture()
    const panel = mountPanel(form)
    byTestId('models-add-provider')!.click()
    await nextTick()
    byTestId('template-picker-custom')!.click()
    await nextTick()

    const created = form.providers[0]!
    expect(created.name).toBe('自定义供应商')
    expect(created.api).toEqual({ type: 'openai', baseUrl: '' })
    expect(created.models).toHaveLength(0)
    expect(created.templateId).toBeUndefined()
    // providerId 是随机的，用行文本判断红字提示
    expect(document.body.querySelector('[data-testid^="models-provider-row-"]')!.textContent).toContain('请填写服务地址')
    expect(panel.emitted('save-immediately')).toHaveLength(1)
  })
})

describe('模型配置弹窗', () => {
  async function openDialog(form: ProjectConfig['models']) {
    const panel = mountPanel(form)
    byTestId('models-provider-row-deepseek')!.click()
    await nextTick()
    byTestId('provider-add-model')!.click()
    await nextTick()
    return panel
  }

  it('空模型 ID 保存被拦，提示与 ZCode 同款文案', async () => {
    const form = formFixture([providerFixture()])
    await openDialog(form)
    byTestId('model-config-save')!.click()
    await nextTick()
    const errors = byTestId('model-config-errors')!
    expect(errors.textContent).toContain('模型 ID 不能为空')
    // 未保存：条目数不变、弹窗未关
    expect(form.providers[0]!.models).toHaveLength(1)
    expect(byTestId('model-config-save')).not.toBeNull()
  })

  it('与已有模型重名被拦（自定义校验，防 normalize 静默去重）', async () => {
    const form = formFixture([providerFixture()])
    await openDialog(form)
    ;(byTestId('model-config-id') as HTMLInputElement).value = 'deepseek-flash'
    byTestId('model-config-id')!.dispatchEvent(new Event('input'))
    await nextTick()
    byTestId('model-config-save')!.click()
    await nextTick()
    expect(byTestId('model-config-errors')!.textContent).toContain('模型 ID 与已有模型重复')
  })

  it('合法新模型保存后写入列表；项目尚无选择时自动设为主模型并立即落盘', async () => {
    const form = formFixture([providerFixture()])
    const panel = await openDialog(form)
    ;(byTestId('model-config-id') as HTMLInputElement).value = 'deepseek-v4-pro'
    byTestId('model-config-id')!.dispatchEvent(new Event('input'))
    await nextTick()
    // deepseek-v4-pro × deepseek 模板命中模板 × 模型规则 → 绿条
    expect(byTestId('model-catalog-matched')?.textContent).toContain('已匹配到智能配置')

    byTestId('model-config-save')!.click()
    await nextTick()
    expect(form.providers[0]!.models.map((model) => model.modelId)).toEqual(['deepseek-flash', 'deepseek-v4-pro'])
    expect(form.selection).toEqual({ providerId: 'deepseek', modelId: 'deepseek-v4-pro' })
    expect(panel.emitted('save-immediately')).toHaveLength(1)
    // 保存后弹窗关闭
    expect(byTestId('model-config-save')).toBeNull()
  })

  it('智能配置关闭时物化推荐值，空窗口被校验拦截文案生效', async () => {
    const form = formFixture([providerFixture()])
    await openDialog(form)
    // 关掉智能配置 → 物化当前生效值（窗口 1,000,000 出现在输入框）
    const switches = document.body.querySelectorAll<HTMLButtonElement>('button[role="switch"]')
    const smartSwitch = Array.from(switches).find((el) => el.getAttribute('aria-label') === '智能配置')!
    smartSwitch.click()
    await nextTick()
    expect((byTestId('model-config-window') as HTMLInputElement).value).toBe('1000000')
    // 手动清空窗口 → 校验文案「上下文窗口必须是正整数」
    const windowInput = byTestId('model-config-window') as HTMLInputElement
    windowInput.value = ''
    windowInput.dispatchEvent(new Event('input'))
    await nextTick()
    ;(byTestId('model-config-id') as HTMLInputElement).value = 'm-2'
    byTestId('model-config-id')!.dispatchEvent(new Event('input'))
    await nextTick()
    byTestId('model-config-save')!.click()
    await nextTick()
    expect(byTestId('model-config-errors')!.textContent).toContain('上下文窗口必须是正整数')
  })

  it('重置表单回到初始状态', async () => {
    const form = formFixture([providerFixture()])
    await openDialog(form)
    const idInput = byTestId('model-config-id') as HTMLInputElement
    idInput.value = 'some-model'
    idInput.dispatchEvent(new Event('input'))
    await nextTick()
    byTestId('model-config-reset')!.click()
    await nextTick()
    expect((byTestId('model-config-id') as HTMLInputElement).value).toBe('')
  })

  it('手填窗口 / 最大输出为手动值：存为稀疏覆盖，清空后恢复跟随推荐（A7）', async () => {
    const form = formFixture([providerFixture()])
    mountPanel(form)
    byTestId('models-provider-row-deepseek')!.click()
    await nextTick()
    byTestId('model-edit-deepseek-flash')!.click()
    await nextTick()

    // type="number" 的 v-model 把输入转成 number 交给 setter——真机输入链路（浏览器实测抓过 .trim 抛错）
    const windowInput = byTestId('model-config-window') as HTMLInputElement
    const maxOutputInput = byTestId('model-config-max-output') as HTMLInputElement
    windowInput.value = '200000'
    windowInput.dispatchEvent(new Event('input'))
    maxOutputInput.value = '50000'
    maxOutputInput.dispatchEvent(new Event('input'))
    await nextTick()
    byTestId('model-config-save')!.click()
    await nextTick()

    expect(form.providers[0]!.models[0]).toEqual({
      modelId: 'deepseek-flash',
      enabled: true,
      useRecommendedConfig: true,
      config: { contextWindow: 200000, maxOutputTokens: { max: 50000 } },
    })

    // 再开弹窗：手动值回显；清空两框保存 → 覆盖清空，回到跟随推荐
    byTestId('model-edit-deepseek-flash')!.click()
    await nextTick()
    expect((byTestId('model-config-window') as HTMLInputElement).value).toBe('200000')
    expect((byTestId('model-config-max-output') as HTMLInputElement).value).toBe('50000')
    for (const id of ['model-config-window', 'model-config-max-output']) {
      const input = byTestId(id) as HTMLInputElement
      input.value = ''
      input.dispatchEvent(new Event('input'))
    }
    await nextTick()
    byTestId('model-config-save')!.click()
    await nextTick()
    expect(form.providers[0]!.models[0]!.config).toEqual({})
  })

  it('编辑既有模型：预填模型 ID，改名后 selection 跟随', async () => {
    const form = formFixture([providerFixture()], { providerId: 'deepseek', modelId: 'deepseek-flash' })
    const panel = mountPanel(form)
    byTestId('models-provider-row-deepseek')!.click()
    await nextTick()
    byTestId('model-edit-deepseek-flash')!.click()
    await nextTick()
    expect((byTestId('model-config-id') as HTMLInputElement).value).toBe('deepseek-flash')

    ;(byTestId('model-config-id') as HTMLInputElement).value = 'deepseek-flash-2'
    byTestId('model-config-id')!.dispatchEvent(new Event('input'))
    await nextTick()
    byTestId('model-config-save')!.click()
    await nextTick()
    expect(form.providers[0]!.models[0]!.modelId).toBe('deepseek-flash-2')
    expect(form.selection).toEqual({ providerId: 'deepseek', modelId: 'deepseek-flash-2' })
    expect(panel.emitted('save-immediately')).toHaveLength(1)
  })
})
