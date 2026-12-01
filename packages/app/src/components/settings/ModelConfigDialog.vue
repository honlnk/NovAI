<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'

import type { ProviderConfig, ProviderModelEntry, ProviderModelManualConfig } from '@novai/core/types/project'
import {
  isRecommendedFromCatalog,
  resolveModelConfig,
  type ModelConfigData,
} from '@novai/core/services/model-catalog-service'
import { listModels, validateModelOptionMap } from '@novai/core/services/settings-service'
import type { ListModelsResultView } from '@novai/core/services/types'
import BaseModal from '../ui/BaseModal.vue'
import AppIcon from '../ui/AppIcon.vue'
import ToggleSwitch from '../ui/ToggleSwitch.vue'
import { TOUCH_GLYPH_BUTTON, TOUCH_MIN_HEIGHT, TOUCH_SWITCH } from '../ui/touch-target'

/**
 * 「添加模型 / 编辑模型配置」弹窗（多模型接入 D12，交互照搬 ZCode 弹窗）：
 * - 智能配置开：表单显示生效值，数值框留空 = 跟随推荐（占位符显示推荐值）；
 *   用户改过的项写入稀疏覆盖（draft.config）。
 * - 智能配置关：当前生效值整体物化为手动值（此后不跟随目录更新）；开回去 = 清空覆盖。
 * - 「高级配置」折叠区：输入类型（图片/视频/PDF，视觉徽标）+ 推理等级（低→高）+ 推理参数映射。
 * - 校验文案与 ZCode 同款（输入类型必含文本一条不适用：文本恒支持、不可编辑，D12 裁剪）。
 * 弹窗只产出条目数据（emits save），写回 provider.models 由父级执行。
 */
const props = defineProps<{
  provider: ProviderConfig
  /** 编辑目标；null = 新建。 */
  entry: ProviderModelEntry | null
}>()

const emit = defineEmits<{
  close: []
  save: [payload: { modelId: string; enabled: boolean; useRecommendedConfig: boolean; config: ProviderModelManualConfig }]
}>()

const PROTOCOL_LABELS: Record<ProviderConfig['api']['type'], string> = {
  openai: 'OpenAI 兼容',
  'openai-responses': 'OpenAI Responses',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
}

/** 稀疏覆盖工作副本：智能配置开 = 用户改过的字段；关 = 完整手动值。 */
const draft = reactive({
  modelId: '',
  useRecommendedConfig: true,
  config: {} as ProviderModelManualConfig,
})
const advancedOpen = ref(false)
const validationErrors = ref<string[]>([])

/** 目录推荐配置随身份（模型 ID / 地址 / 接口类型）实时解析；弹窗内所有「跟随值」都从这来。 */
const resolution = computed(() =>
  resolveModelConfig({
    templateId: props.provider.templateId ?? null,
    modelId: draft.modelId.trim() || props.entry?.modelId || '',
    apiType: props.provider.api.type,
    baseUrl: props.provider.api.baseUrl,
    personalConfig: null,
  }),
)
const recommended = computed<ModelConfigData>(() => resolution.value.recommended)

const recommendedContextWindow = computed(() => recommended.value.properties?.contextWindow)
const recommendedMaxOutput = computed(() => recommended.value.optionSpecs?.maxOutputTokens?.max)
const recommendedLevels = computed(() => recommended.value.optionSpecs?.reasoningLevel?.values ?? [])
const recommendedMap = computed(() => recommended.value.optionSpecs?.reasoningLevel?.map ?? '')

/**
 * 数值框文本 → 正整数；空串或非法返回 undefined（= 跟随推荐）。
 * Vue 对 `type="number"` 的 v-model 会先经 looseToNumber 转成 number 再交给 setter，
 * 这里统一按文本处理（按字符串调 .trim() 会在真机输入时抛 TypeError、值被静默丢弃）。
 */
function parsePositiveInt(value: string | number): number | undefined {
  const text = String(value ?? '').trim()
  const parsed = Number.parseInt(text, 10)
  return text !== '' && Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}

/** 显示值 = 覆盖优先，缺省跟随推荐（数值框留空即跟随）。 */
const contextWindowText = computed({
  get: () => (draft.config.contextWindow !== undefined ? String(draft.config.contextWindow) : ''),
  set: (value: string | number) => {
    const parsed = parsePositiveInt(value)
    if (parsed !== undefined) {
      draft.config.contextWindow = parsed
    } else {
      delete draft.config.contextWindow
    }
  },
})
const maxOutputText = computed({
  get: () => (draft.config.maxOutputTokens?.max !== undefined ? String(draft.config.maxOutputTokens.max) : ''),
  set: (value: string | number) => {
    const parsed = parsePositiveInt(value)
    if (parsed !== undefined) {
      draft.config.maxOutputTokens = { max: parsed }
    } else {
      delete draft.config.maxOutputTokens
    }
  },
})
const supportsImage = computed({
  get: () => draft.config.inputFormat?.supportsImage ?? recommended.value.properties?.inputFormat?.supportsImage === true,
  set: (value: boolean) => setInputFormat('supportsImage', value),
})
const supportsVideo = computed({
  get: () => draft.config.inputFormat?.supportsVideo ?? recommended.value.properties?.inputFormat?.supportsVideo === true,
  set: (value: boolean) => setInputFormat('supportsVideo', value),
})
const supportsPdf = computed({
  get: () => draft.config.inputFormat?.supportsPdf ?? recommended.value.properties?.inputFormat?.supportsPdf === true,
  set: (value: boolean) => setInputFormat('supportsPdf', value),
})
function setInputFormat(field: 'supportsImage' | 'supportsVideo' | 'supportsPdf', value: boolean) {
  const next = {
    supportsImage: supportsImage.value,
    supportsVideo: supportsVideo.value,
    supportsPdf: supportsPdf.value,
    [field]: value,
  }
  // 与推荐值全一致时写覆盖没有信息量，保持稀疏（null 子块会清空推荐，这里不会走到）
  if (
    next.supportsImage === (recommended.value.properties?.inputFormat?.supportsImage === true)
    && next.supportsVideo === (recommended.value.properties?.inputFormat?.supportsVideo === true)
    && next.supportsPdf === (recommended.value.properties?.inputFormat?.supportsPdf === true)
  ) {
    delete draft.config.inputFormat
    return
  }
  draft.config.inputFormat = {
    supportsImage: next.supportsImage,
    supportsVideo: next.supportsVideo,
    supportsPdf: next.supportsPdf,
  }
}

/** 推理档位 chips：显示 = 覆盖优先，缺省显示推荐；增删改写覆盖（map 保留已写值）。 */
const levelChips = computed(() => draft.config.reasoningLevel?.values ?? [...recommendedLevels.value])
function writeReasoningLevels(values: string[]) {
  draft.config.reasoningLevel = {
    ...(draft.config.reasoningLevel?.map ? { map: draft.config.reasoningLevel.map } : {}),
    values: [...values],
  }
}
function removeLevel(index: number) {
  const next = levelChips.value.filter((_, i) => i !== index)
  writeReasoningLevels(next)
}
function addLevel() {
  const value = newLevelText.value.trim()
  if (!value) return
  newLevelText.value = ''
  writeReasoningLevels([...levelChips.value, value])
}
const newLevelText = ref('')

const reasoningMapText = computed({
  get: () => draft.config.reasoningLevel?.map ?? '',
  set: (value: string) => {
    draft.config.reasoningLevel = {
      ...(value.trim() ? { map: value } : {}),
      ...(draft.config.reasoningLevel?.values ? { values: [...draft.config.reasoningLevel.values] } : {}),
    }
  },
})

/** 已匹配到智能配置：模型身份在目录里有专属规则（非纯兜底）。 */
const catalogMatched = computed(() =>
  draft.useRecommendedConfig
  && draft.modelId.trim() !== ''
  && isRecommendedFromCatalog({
    templateId: props.provider.templateId ?? null,
    modelId: draft.modelId.trim(),
    apiType: props.provider.api.type,
    baseUrl: props.provider.api.baseUrl,
  }),
)

// ---------- 「获取列表」辅助入口（D19） ----------
const isLoadingModels = ref(false)
const modelsResult = ref<ListModelsResultView | null>(null)
const listError = ref('')
const isListOpen = ref(false)

async function loadModelList() {
  listError.value = ''
  if (!props.provider.api.baseUrl.trim()) {
    listError.value = '请先填写服务地址'
    return
  }
  isLoadingModels.value = true
  modelsResult.value = null
  try {
    const result = await listModels({
      baseUrl: props.provider.api.baseUrl,
      apiKey: props.provider.apiKey,
      protocol: props.provider.api.type,
      purpose: 'llm',
    })
    modelsResult.value = result
    isListOpen.value = true
    if (result.models.length === 0) {
      listError.value = '上游未返回任何模型'
    }
  } catch (error) {
    listError.value = error instanceof Error ? error.message : '拉取模型列表失败'
  } finally {
    isLoadingModels.value = false
  }
}

function pickModel(model: string) {
  draft.modelId = model
  isListOpen.value = false
}

// ---------- 草稿生命周期 ----------

watch(
  () => [props.entry, props.provider.providerId] as const,
  () => initDraft(),
  { immediate: true },
)

function initDraft() {
  draft.modelId = props.entry?.modelId ?? ''
  draft.useRecommendedConfig = props.entry?.useRecommendedConfig ?? true
  // 覆盖层从既有条目深拷贝；新建为空（全部跟随推荐）
  draft.config = props.entry ? JSON.parse(JSON.stringify(props.entry.config)) as ProviderModelManualConfig : {}
  validationErrors.value = []
  advancedOpen.value = false
  modelsResult.value = null
  listError.value = ''
  isListOpen.value = false
}

/** 智能配置切换（ZCode 同款语义）：开 = 清空覆盖恢复推荐；关 = 当前生效值物化为手动值。 */
function toggleRecommended(next: boolean) {
  draft.useRecommendedConfig = next
  if (!next) {
    draft.config = {
      contextWindow: draft.config.contextWindow ?? recommendedContextWindow.value,
      // 最大输出映射随生效值一并固化（W3）：手动模式没有目录参与，缺映射的模型不可执行
      maxOutputTokens: {
        max: draft.config.maxOutputTokens?.max ?? recommendedMaxOutput.value ?? 0,
        map: draft.config.maxOutputTokens?.map ?? resolution.value.recommended.optionSpecs?.maxOutputTokens?.map,
      },
      reasoningLevel: {
        values: [...(draft.config.reasoningLevel?.values ?? recommendedLevels.value)],
        map: draft.config.reasoningLevel?.map ?? recommendedMap.value,
      },
      inputFormat: {
        supportsImage: supportsImage.value,
        supportsVideo: supportsVideo.value,
        supportsPdf: supportsPdf.value,
      },
    }
  } else {
    draft.config = {}
  }
}

function resetForm() {
  initDraft()
}

// ---------- 校验与保存 ----------

function validate(): string[] {
  const errors: string[] = []
  const modelId = draft.modelId.trim()
  if (!modelId) {
    errors.push('模型 ID 不能为空')
  } else if (props.provider.models.some((candidate) => candidate.modelId === modelId && candidate !== props.entry)) {
    errors.push('模型 ID 与已有模型重复')
  }
  const manual = !draft.useRecommendedConfig
  const contextWindow = draft.config.contextWindow
  if (contextWindow !== undefined && (!Number.isInteger(contextWindow) || contextWindow <= 0)) {
    errors.push('上下文窗口必须是正整数')
  } else if (manual && contextWindow === undefined) {
    errors.push('上下文窗口必须是正整数')
  }
  const maxOutput = draft.config.maxOutputTokens?.max
  if (maxOutput !== undefined && (!Number.isInteger(maxOutput) || maxOutput <= 0)) {
    errors.push('最大输出 Token 必须是正整数')
  } else if (manual && maxOutput === undefined) {
    errors.push('最大输出 Token 必须是正整数')
  }
  const levels = draft.config.reasoningLevel?.values
  if (levels) {
    if (levels.length === 0 || new Set(levels).size !== levels.length || levels.some((level) => !level.trim())) {
      errors.push('推理档位不能为空或重复')
    }
  } else if (manual) {
    errors.push('推理档位不能为空或重复')
  }
  const map = draft.config.reasoningLevel?.map
  if (map !== undefined) {
    if (map.trim()) {
      const result = validateModelOptionMap(map, 'reasoningLevel')
      if (!result.ok) errors.push('推理参数映射无效')
    } else if (manual) {
      errors.push('推理参数映射无效')
    }
  } else if (manual) {
    errors.push('推理参数映射无效')
  }
  return errors
}

function handleSave() {
  const errors = validate()
  validationErrors.value = errors
  if (errors.length > 0) {
    // 校验错误落在高级配置里时展开折叠区，让错误可见（ZCode 同款）
    if (errors.some((message) => message.includes('推理'))) {
      advancedOpen.value = true
    }
    return
  }
  const config = manualNormalize(draft.config)
  emit('save', {
    modelId: draft.modelId.trim(),
    enabled: props.entry?.enabled ?? true,
    useRecommendedConfig: draft.useRecommendedConfig,
    config,
  })
}

/** 落盘前的稀疏清洗：剔除空壳字段（空 values、空 map、空 inputFormat 等）。 */
function manualNormalize(config: ProviderModelManualConfig): ProviderModelManualConfig {
  const result: ProviderModelManualConfig = {}
  if (config.contextWindow !== undefined) result.contextWindow = config.contextWindow
  if (config.maxOutputTokens?.max !== undefined) {
    const map = config.maxOutputTokens.map?.trim()
    result.maxOutputTokens = { max: config.maxOutputTokens.max, ...(map ? { map } : {}) }
  }
  const reasoning = config.reasoningLevel
  if (reasoning) {
    const values = reasoning.values?.filter((level) => level.trim())
    const map = reasoning.map?.trim()
    if (values && values.length > 0) result.reasoningLevel = { values: [...values], ...(map ? { map } : {}) }
    else if (map) result.reasoningLevel = { map }
  }
  const inputFormat = config.inputFormat
  if (inputFormat && Object.values(inputFormat).some((flag) => flag !== undefined)) {
    result.inputFormat = {}
    if (inputFormat.supportsImage !== undefined) result.inputFormat.supportsImage = inputFormat.supportsImage
    if (inputFormat.supportsVideo !== undefined) result.inputFormat.supportsVideo = inputFormat.supportsVideo
    if (inputFormat.supportsPdf !== undefined) result.inputFormat.supportsPdf = inputFormat.supportsPdf
  }
  if (config.enabled !== undefined) result.enabled = config.enabled
  return result
}
</script>

<template>
  <BaseModal
    :is-open="true"
    content-class="flex h-[min(85dvh,40rem)] w-full max-w-2xl flex-col overflow-hidden rounded-lg bg-white shadow-xl"
    aria-labelledby="model-config-title"
    @close="emit('close')"
  >
    <header class="flex shrink-0 items-center justify-between gap-3 border-b border-gray-200 px-5 py-4">
      <h3 id="model-config-title" class="text-base font-semibold text-gray-900">
        {{ entry ? '编辑模型配置' : '添加模型' }}
      </h3>
      <label class="flex cursor-pointer items-center gap-2" :class="TOUCH_MIN_HEIGHT">
        <span class="text-sm text-gray-600">智能配置</span>
        <ToggleSwitch
          :model-value="draft.useRecommendedConfig"
          label="智能配置"
          :class="TOUCH_SWITCH"
          @update:model-value="toggleRecommended"
        />
      </label>
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
      <!-- 已匹配到智能配置（ZCode 绿条同款） -->
      <p
        v-if="catalogMatched"
        class="mb-4 flex items-center gap-2 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-700"
        data-testid="model-catalog-matched"
      >
        <AppIcon name="circle-check" :size="16" class="h-4 w-4 shrink-0" />
        已匹配到智能配置
      </p>

      <!-- 模型 ID + 获取列表（D19） -->
      <div>
        <div class="mb-1 flex items-center justify-between">
          <label for="model-config-id" class="block text-sm font-medium text-gray-700">模型 ID</label>
          <button
            type="button"
            :class="[TOUCH_MIN_HEIGHT, 'rounded-lg px-2 py-1 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-800 disabled:cursor-not-allowed disabled:opacity-50']"
            :disabled="isLoadingModels"
            data-testid="model-config-fetch-list"
            @click="loadModelList"
          >
            <AppIcon v-if="isLoadingModels" name="loader-circle" :size="14" class="mr-1 inline-block h-3.5 w-3.5 animate-spin" />
            {{ isLoadingModels ? '获取中…' : '获取列表' }}
          </button>
        </div>
        <input
          id="model-config-id"
          v-model="draft.modelId"
          type="text"
          class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 font-mono text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11"
          placeholder="模型 ID"
          data-testid="model-config-id"
        />
        <p v-if="listError" class="mt-1.5 text-xs text-red-600">{{ listError }}</p>
        <div
          v-if="isListOpen && modelsResult && modelsResult.models.length > 0"
          class="mt-1 max-h-48 overflow-y-auto overscroll-contain rounded-lg border border-gray-200 bg-white shadow-lg"
        >
          <button
            v-for="model in modelsResult.models"
            :key="model"
            type="button"
            :class="[TOUCH_MIN_HEIGHT, 'block w-full cursor-pointer px-3 py-2 text-left font-mono text-sm text-gray-700 transition-colors hover:bg-gray-50']"
            @click="pickModel(model)"
          >
            {{ model }}
          </button>
        </div>
      </div>

      <!-- 上下文窗口 / 最大输出 -->
      <div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label for="model-config-window" class="mb-1 block text-sm font-medium text-gray-700">上下文窗口</label>
          <input
            id="model-config-window"
            v-model="contextWindowText"
            type="number" min="1" step="1"
            class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 placeholder:text-gray-300 pointer-coarse:min-h-11"
            :placeholder="recommendedContextWindow !== undefined ? `跟随推荐 ${recommendedContextWindow}` : '正整数 Token'"
            data-testid="model-config-window"
          />
        </div>
        <div>
          <label for="model-config-max-output" class="mb-1 block text-sm font-medium text-gray-700">最大输出 Token</label>
          <input
            id="model-config-max-output"
            v-model="maxOutputText"
            type="number" min="1" step="1"
            class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 placeholder:text-gray-300 pointer-coarse:min-h-11"
            :placeholder="recommendedMaxOutput !== undefined ? `跟随推荐 ${recommendedMaxOutput}` : '正整数 Token'"
            data-testid="model-config-max-output"
          />
        </div>
      </div>

      <!-- 高级配置（折叠区，D12：输入类型 + 推理等级与映射） -->
      <div class="mt-4 rounded-lg border border-gray-200">
        <button
          type="button"
          :class="[TOUCH_MIN_HEIGHT, 'flex w-full cursor-pointer items-center justify-between px-3 py-2.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50']"
          :aria-expanded="advancedOpen"
          data-testid="model-config-advanced-toggle"
          @click="advancedOpen = !advancedOpen"
        >
          高级配置
          <AppIcon name="chevron-down" :size="16" class="h-4 w-4 text-gray-400 transition-transform" :class="advancedOpen ? 'rotate-180' : ''" />
        </button>
        <div v-if="advancedOpen" class="space-y-4 border-t border-gray-100 px-3 py-3">
          <div>
            <span class="mb-1.5 block text-sm font-medium text-gray-700">输入类型</span>
            <div class="flex flex-wrap gap-2">
              <label class="flex items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-sm text-gray-400" :class="TOUCH_MIN_HEIGHT">
                <AppIcon name="check" :size="14" class="h-3.5 w-3.5 text-gray-300" />
                文本（恒支持）
              </label>
              <label class="flex cursor-pointer items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-sm text-gray-700 transition-colors hover:bg-gray-50" :class="TOUCH_MIN_HEIGHT">
                <input v-model="supportsImage" type="checkbox" class="accent-gray-900" data-testid="model-config-image" />
                图片
              </label>
              <label class="flex cursor-pointer items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-sm text-gray-700 transition-colors hover:bg-gray-50" :class="TOUCH_MIN_HEIGHT">
                <input v-model="supportsVideo" type="checkbox" class="accent-gray-900" />
                视频
              </label>
              <label class="flex cursor-pointer items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-sm text-gray-700 transition-colors hover:bg-gray-50" :class="TOUCH_MIN_HEIGHT">
                <input v-model="supportsPdf" type="checkbox" class="accent-gray-900" />
                PDF
              </label>
            </div>
          </div>

          <div>
            <span class="mb-1.5 block text-sm font-medium text-gray-700">推理等级（从低到高）</span>
            <div class="flex flex-wrap items-center gap-1.5" data-testid="model-config-levels">
              <span
                v-for="(level, index) in levelChips"
                :key="`${level}-${index}`"
                class="flex items-center gap-1 rounded-lg bg-gray-100 py-1 pl-2.5 pr-1 font-mono text-xs text-gray-700"
              >
                {{ level }}
                <button
                  type="button"
                  :aria-label="`删除档位 ${level}`"
                  :class="[TOUCH_GLYPH_BUTTON, 'cursor-pointer rounded p-0.5 text-gray-400 transition-colors hover:bg-gray-200 hover:text-gray-600']"
                  @click="removeLevel(index)"
                >
                  <AppIcon name="x" :size="12" class="h-3 w-3" />
                </button>
              </span>
              <input
                v-model="newLevelText"
                type="text"
                class="w-24 rounded-lg border border-gray-200 px-2 py-1 font-mono text-xs text-gray-900 outline-none focus:border-gray-400 pointer-coarse:min-h-11"
                placeholder="添加档位"
                @keydown.enter.prevent="addLevel"
              />
              <button
                type="button"
                :class="[TOUCH_GLYPH_BUTTON, 'cursor-pointer rounded-lg p-1 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600']"
                aria-label="添加档位"
                @click="addLevel"
              >
                <AppIcon name="plus" :size="14" class="h-3.5 w-3.5" />
              </button>
            </div>
            <p v-if="!draft.useRecommendedConfig" class="mt-1 text-xs text-gray-400">
              智能配置已关闭：档位与映射为完整手动值，不再跟随目录更新。
            </p>
          </div>

          <div>
            <label for="model-config-map" class="mb-1 block text-sm font-medium text-gray-700">推理参数映射</label>
            <textarea
              id="model-config-map"
              v-model="reasoningMapText"
              rows="4"
              class="w-full resize-y rounded-lg border border-gray-300 bg-white px-3 py-2 font-mono text-xs text-gray-900 outline-none focus:border-gray-500 placeholder:text-gray-300"
              :placeholder="recommendedMap || '档位 → 请求字段的映射表达式'"
              data-testid="model-config-map"
            />
            <p class="mt-1 text-xs text-gray-400">留空跟随推荐；当前接口类型：{{ PROTOCOL_LABELS[provider.api.type] }}</p>
          </div>
        </div>
      </div>

      <!-- 校验错误（红条） -->
      <div v-if="validationErrors.length > 0" class="mt-4 rounded-lg bg-red-50 px-3 py-2" data-testid="model-config-errors">
        <p v-for="error in validationErrors" :key="error" class="text-sm text-red-700">{{ error }}</p>
      </div>
    </div>

    <footer class="flex shrink-0 items-center justify-between border-t border-gray-200 px-5 py-4">
      <button
        type="button"
        :class="[TOUCH_MIN_HEIGHT, 'cursor-pointer rounded-lg px-3 py-2 text-sm font-medium text-gray-500 underline-offset-2 transition-colors hover:bg-gray-50 hover:text-gray-700 hover:underline']"
        data-testid="model-config-reset"
        @click="resetForm"
      >
        重置表单
      </button>
      <div class="flex items-center gap-3">
        <button
          type="button"
          :class="[TOUCH_MIN_HEIGHT, 'cursor-pointer rounded-lg px-4 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-100']"
          data-testid="model-config-cancel"
          @click="emit('close')"
        >
          取消
        </button>
        <button
          type="button"
          :class="[TOUCH_MIN_HEIGHT, 'cursor-pointer rounded-lg bg-black px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-800']"
          data-testid="model-config-save"
          @click="handleSave"
        >
          保存
        </button>
      </div>
    </footer>
  </BaseModal>
</template>
