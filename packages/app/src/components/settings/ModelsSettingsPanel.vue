<script setup lang="ts">
import { computed, ref } from 'vue'

import type { ProjectConfig } from '@novai/core/types/project'
import type { ProviderTemplateView } from '@novai/core/services/model-catalog-service'
import { resolveModelConfig } from '@novai/core/services/model-catalog-service'
import AppIcon from '../ui/AppIcon.vue'
import { TOUCH_MIN_HEIGHT } from '../ui/touch-target'
import { nextCustomProviderName, nextProviderId, providerBadgeChar, randomCustomProviderId } from '../../utils/model-catalog-ui'
import ProviderTemplatePicker from './ProviderTemplatePicker.vue'
import ProviderDetailCard from './ProviderDetailCard.vue'
import ModelConfigDialog from './ModelConfigDialog.vue'

/**
 * 「模型」页签（多模型接入 W2，D11/D21）：宽屏左右两栏（供应商列表、详情）；
 * 窄屏主从导航——先列表，点进详情，详情顶部有返回。
 * form 是 SettingsModal 持有的 models 工作副本（raw 形状）：字段编辑随其深度 watch
 * 走 600ms 自动保存；增删供应商 / 增删模型 / 弹窗保存 / 拖拽排序 emit('save-immediately') 立即落盘。
 */
const props = defineProps<{
  form: ProjectConfig['models']
}>()

const emit = defineEmits<{
  'save-immediately': []
}>()

const selectedProviderId = ref<string | null>(null)
/** 窄屏主从导航：是否显示详情侧（宽屏两栏恒显，此态只作用于 <md）。 */
const detailOpen = ref(false)
const templatePickerOpen = ref(false)

/** 模型配置弹窗：providerId + 条目下标（null = 新建）。 */
const dialogState = ref<{ providerId: string; entryIndex: number | null } | null>(null)

const selectedProvider = computed(
  () => props.form.providers.find((provider) => provider.providerId === selectedProviderId.value) ?? null,
)

/** 供应商列表行的轻量完整性提示（配置面问题；模型级问题在详情卡模型行下展示）。 */
function providerHint(providerId: string): string {
  const provider = props.form.providers.find((candidate) => candidate.providerId === providerId)
  if (!provider) return ''
  if (!provider.api.baseUrl.trim()) return '请填写服务地址'
  if (!provider.apiKey.trim()) return '未填写 API Key'
  if (provider.models.length === 0) return '还没有模型'
  return ''
}

// ---------- 供应商增删 ----------

function selectProvider(providerId: string) {
  selectedProviderId.value = providerId
  detailOpen.value = true
}

function openTemplatePicker() {
  templatePickerOpen.value = true
}

/** D20：从模板创建——带出地址与接口类型，按内置清单预填模型（目录标为停用的默认停用）。 */
function createFromTemplate(template: ProviderTemplateView) {
  const providerId = nextProviderId(template.templateId, props.form.providers.map((provider) => provider.providerId))
  props.form.providers.push({
    providerId,
    templateId: template.templateId,
    name: template.nameZhCN,
    enabled: true,
    api: { type: template.novaiApiType, baseUrl: template.baseUrl },
    apiKey: '',
    models: template.builtinModelIds.map((modelId) => ({
      modelId,
      enabled: templateModelEnabled(template, modelId),
      useRecommendedConfig: true,
      config: {},
    })),
  })
  templatePickerOpen.value = false
  selectedProviderId.value = providerId
  detailOpen.value = true
  emit('save-immediately')
}

/** 内置模型的启用状态取目录模板规则（目录标为停用的模型列出但默认停用，D20）。 */
function templateModelEnabled(template: ProviderTemplateView, modelId: string): boolean {
  return resolveModelConfig({
    templateId: template.templateId,
    modelId,
    apiType: template.novaiApiType,
    baseUrl: template.baseUrl,
    personalConfig: null,
  }).recommended.enabled !== false
}

function createCustomProvider() {
  const name = nextCustomProviderName(props.form.providers.map((provider) => provider.name))
  props.form.providers.push({
    providerId: randomCustomProviderId(props.form.providers.map((provider) => provider.providerId)),
    name,
    enabled: true,
    api: { type: 'openai', baseUrl: '' },
    apiKey: '',
    models: [],
  })
  templatePickerOpen.value = false
  selectedProviderId.value = props.form.providers[props.form.providers.length - 1]!.providerId
  detailOpen.value = true
  emit('save-immediately')
}

function deleteProvider(providerId: string) {
  const index = props.form.providers.findIndex((provider) => provider.providerId === providerId)
  if (index === -1) return
  props.form.providers.splice(index, 1)
  // 删除当前选中的供应商或模型时清空选择（计划 W2 保存语义）
  if (props.form.selection && !providerModelExists(props.form.selection.providerId, props.form.selection.modelId)) {
    props.form.selection = null
  }
  if (selectedProviderId.value === providerId) {
    selectedProviderId.value = null
    detailOpen.value = false
  }
  emit('save-immediately')
}

function providerModelExists(providerId: string, modelId: string): boolean {
  return props.form.providers.some(
    (provider) => provider.providerId === providerId && provider.models.some((model) => model.modelId === modelId),
  )
}

// ---------- 模型配置弹窗 ----------

function openAddModel() {
  if (!selectedProvider.value) return
  dialogState.value = { providerId: selectedProvider.value.providerId, entryIndex: null }
}

function openEditModel(index: number) {
  if (!selectedProvider.value) return
  dialogState.value = { providerId: selectedProvider.value.providerId, entryIndex: index }
}

const dialogProvider = computed(
  () => (dialogState.value ? props.form.providers.find((provider) => provider.providerId === dialogState.value!.providerId) ?? null : null),
)
const dialogEntry = computed(() => {
  if (!dialogProvider.value || dialogState.value?.entryIndex === null || dialogState.value === null) return null
  return dialogProvider.value.models[dialogState.value.entryIndex] ?? null
})

function handleDialogSave(payload: { modelId: string; enabled: boolean; useRecommendedConfig: boolean; config: ProjectConfig['models']['providers'][number]['models'][number]['config'] }) {
  const provider = dialogProvider.value
  const state = dialogState.value
  if (!provider || !state) return
  const entry = {
    modelId: payload.modelId,
    enabled: payload.enabled,
    useRecommendedConfig: payload.useRecommendedConfig,
    config: payload.config,
  }
  if (state.entryIndex === null) {
    provider.models.push(entry)
    // 首个可用模型自动设为主模型，避免「配完还得去别处选一次」
    if (!props.form.selection) {
      props.form.selection = { providerId: provider.providerId, modelId: entry.modelId }
    }
  } else {
    const previous = provider.models[state.entryIndex]
    provider.models.splice(state.entryIndex, 1, entry)
    // 编辑换名时保持 selection 指向（同一条目的 modelId 变更）
    if (props.form.selection
      && props.form.selection.providerId === provider.providerId
      && previous && props.form.selection.modelId === previous.modelId) {
      props.form.selection.modelId = entry.modelId
    }
  }
  dialogState.value = null
  emit('save-immediately')
}
</script>

<template>
  <section aria-labelledby="models-settings-title">
    <h3 id="models-settings-title" class="text-base font-semibold text-gray-900">模型</h3>
    <p class="mt-1 text-sm leading-relaxed text-gray-500">
      管理本项目可用的模型供应商与模型；聊天输入框可随时切换。推荐配置按内置模型目录自动带出，改动会自动保存。
    </p>

    <!-- 模板选择页（覆盖整个页签内容区；返回按钮回到列表） -->
    <div v-if="templatePickerOpen" class="mt-4">
      <ProviderTemplatePicker
        @select-template="createFromTemplate"
        @select-custom="createCustomProvider"
        @back="templatePickerOpen = false"
      />
    </div>

    <div v-else class="mt-4 flex min-h-80 flex-col rounded-lg border border-gray-200 md:min-h-96 md:flex-row">
      <!-- 供应商列表列（窄屏主从：详情打开时隐藏） -->
      <div
        class="shrink-0 border-b border-gray-100 p-3 md:w-52 md:border-b-0 md:border-r"
        :class="detailOpen ? 'max-md:hidden' : ''"
        data-testid="models-provider-list"
      >
        <button
          type="button"
          :class="[TOUCH_MIN_HEIGHT, 'w-full cursor-pointer rounded-lg border border-dashed border-gray-300 px-3 py-2 text-sm font-medium text-gray-600 transition-colors hover:bg-gray-50']"
          data-testid="models-add-provider"
          @click="openTemplatePicker"
        >
          <AppIcon name="plus" :size="14" class="mr-1 inline-block h-3.5 w-3.5" />添加供应商
        </button>
        <ul class="mt-2 space-y-1">
          <li v-for="provider in form.providers" :key="provider.providerId">
            <button
              type="button"
              :class="[TOUCH_MIN_HEIGHT, 'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors', selectedProviderId === provider.providerId ? 'bg-gray-100' : 'hover:bg-gray-50']"
              :data-testid="`models-provider-row-${provider.providerId}`"
              @click="selectProvider(provider.providerId)"
            >
              <span class="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-gray-100 text-xs font-semibold text-gray-600">
                {{ providerBadgeChar(provider.name) }}
              </span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-sm font-medium text-gray-900">{{ provider.name }}</span>
                <span v-if="providerHint(provider.providerId)" class="block truncate text-xs text-red-600">
                  {{ providerHint(provider.providerId) }}
                </span>
              </span>
              <span
                v-if="form.selection && form.selection.providerId === provider.providerId"
                class="h-1.5 w-1.5 shrink-0 rounded-full bg-gray-900"
                title="当前主模型在此供应商下"
              />
            </button>
          </li>
        </ul>
        <p v-if="form.providers.length === 0" class="mt-3 px-1 text-xs leading-relaxed text-gray-400" data-testid="models-providers-empty">
          还没有供应商。从模板添加可自动带出地址与内置模型，也可以创建自定义供应商。
        </p>
      </div>

      <!-- 详情列（窄屏主从：未选中时隐藏；选中后顶部带返回） -->
      <div class="min-w-0 flex-1 p-4" :class="detailOpen && selectedProvider ? '' : 'max-md:hidden'">
        <button
          type="button"
          :class="[TOUCH_MIN_HEIGHT, 'mb-3 flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1.5 text-sm font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-800 md:hidden']"
          data-testid="models-detail-back"
          @click="detailOpen = false"
        >
          <AppIcon name="chevrons-left" :size="16" class="h-4 w-4" />供应商列表
        </button>

        <ProviderDetailCard
          v-if="selectedProvider"
          :key="selectedProvider.providerId"
          :provider="selectedProvider"
          :holds-selection="Boolean(form.selection && form.selection.providerId === selectedProvider.providerId)"
          @save-immediately="emit('save-immediately')"
          @delete="deleteProvider(selectedProvider.providerId)"
          @add-model="openAddModel"
          @edit-model="openEditModel"
        />
        <div v-else class="flex h-full min-h-56 items-center justify-center text-sm text-gray-400">
          左侧选择供应商，或点「添加供应商」新建。
        </div>
      </div>
    </div>

    <!-- 模型配置弹窗（按需挂载） -->
    <ModelConfigDialog
      v-if="dialogState && dialogProvider"
      :key="`${dialogState.providerId}-${dialogState.entryIndex ?? 'new'}`"
      :provider="dialogProvider"
      :entry="dialogEntry"
      @close="dialogState = null"
      @save="handleDialogSave"
    />
  </section>
</template>
