<script setup lang="ts">
import { computed } from 'vue'

import { DEFAULT_ELEMENT_REMINDER_TEMPLATE } from '@novai/core/services/element-reminder-service'
import type { ProviderConfig } from '@novai/core/types/project'
import { resolveProviderModelEntryView } from '@novai/core/services/mappers'
import { ELEMENT_MANAGER_PRESET_OPTIONS } from '../../constants/permission-presets'
import { reasoningLevelLabel } from '../../constants/reasoning-levels'
import ToggleSwitch from '../ui/ToggleSwitch.vue'
import { TOUCH_SWITCH } from '../ui/touch-target'

/**
 * 要素管理员（要素管理子代理）配置面板（Phase 2 计划 W1；多模型接入 D14 改引用模型）。
 *
 * 两项独立覆盖，缺省全部动态继承主 Agent 当前配置（每次委派时取值）：
 * - 模型覆盖：从已配置的供应商/模型里选（不再单独填地址与 Key）；整理是高认知负荷任务
 *   （语义合并/去重/归位），常需要配比主对话更强的模型；
 * - 确认档位：裁剪三档（仅审阅/素材静默/完全静默，要素管理员只能写 elements/）。
 * 开关关闭 = 删除对应覆盖回退继承；模型引用残缺（供应商/模型没选全）不写入补丁
 * （core normalize 对残缺引用整组剔除，等于删覆盖）。
 */
const props = defineProps<{
  form: {
    modelOverride: boolean
    providerId: string
    modelId: string
    /** '' = 跟随主 Agent（缺省）；否则固定所选模型档位列表中的一档。 */
    reasoningLevel: string
    permissionOverride: boolean
    permissionPreset: 'review' | 'material' | 'full'
    /** 整理提醒模板（入口重构 W3）；'' = 默认模板 */
    reminderTemplate: string
  }
  /** 已配置的供应商列表（models 工作副本，raw 形状）；模型档位表从生效配置实时解析。 */
  providers: ProviderConfig[]
}>()

const emit = defineEmits<{ 'save-immediately': [] }>()

const selectedProvider = computed(
  () => props.providers.find((provider) => provider.providerId === props.form.providerId) ?? null,
)

const selectedModel = computed(
  () => selectedProvider.value?.models.find((model) => model.modelId === props.form.modelId) ?? null,
)

/** 所选模型的思考档位（从低到高，取生效配置；档位表缺失时为空列表）。 */
const levelOptions = computed(() => {
  if (!selectedProvider.value || !selectedModel.value) return []
  return resolveProviderModelEntryView(selectedProvider.value, selectedModel.value)
    .effectiveConfig.optionSpecs?.reasoningLevel?.values ?? []
})

/** 换供应商时清掉不属于它的模型选择；换模型时清掉不属于它的档位（回「跟随主 Agent」）。 */
function onProviderChange() {
  if (!props.providers.some((provider) => provider.providerId === props.form.providerId)) {
    props.form.providerId = ''
  }
  if (!selectedModel.value) {
    props.form.modelId = ''
  }
  props.form.reasoningLevel = ''
}

function onModelChange() {
  if (!selectedModel.value) {
    props.form.modelId = ''
  }
  props.form.reasoningLevel = ''
}
</script>

<template>
  <section aria-labelledby="element-manager-settings-title">
    <h3 id="element-manager-settings-title" class="text-base font-semibold text-gray-900">要素管理</h3>
    <p class="mt-1 text-sm leading-relaxed text-gray-500">
      要素管理是一个专用子智能体：由主 Agent 委派，专门负责管理 elements/ 要素库；运行时自动注入
      prompts/ELEMENT.md 要素规范，无需手动配置提示词。
    </p>
    <p class="mt-1 text-xs text-gray-400">
      此处配置它的独立模型与确认档位；未开启的覆盖项自动跟随主 Agent 当前配置。更改会自动保存。
    </p>

    <div class="mt-4 space-y-4">
      <!-- 模型覆盖（D14：引用已配置模型） -->
      <div class="border-t border-gray-100 pt-4">
        <div class="flex items-start justify-between gap-4">
          <div>
            <span class="block text-sm font-medium text-gray-900">独立模型配置</span>
            <p class="mt-0.5 text-xs text-gray-500">
              整理是高认知负荷任务，常需配更强的模型；关闭则跟随主 Agent 当前模型
            </p>
          </div>
          <ToggleSwitch
            :class="TOUCH_SWITCH"
            v-model="form.modelOverride"
            label="独立模型配置"
            @update:model-value="emit('save-immediately')"
          />
        </div>

        <div v-if="form.modelOverride" class="mt-4 space-y-4">
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label for="element-manager-provider" class="mb-1 block text-sm font-medium text-gray-700">供应商</label>
              <select
                id="element-manager-provider"
                v-model="form.providerId"
                class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11"
                data-testid="element-manager-provider"
                @change="onProviderChange"
              >
                <option value="">未选择</option>
                <option v-for="provider in providers" :key="provider.providerId" :value="provider.providerId">
                  {{ provider.name }}{{ provider.enabled ? '' : '（已停用）' }}
                </option>
              </select>
            </div>
            <div>
              <label for="element-manager-model" class="mb-1 block text-sm font-medium text-gray-700">模型</label>
              <select
                id="element-manager-model"
                v-model="form.modelId"
                class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11 disabled:bg-gray-50 disabled:text-gray-400"
                :disabled="!selectedProvider"
                data-testid="element-manager-model"
                @change="onModelChange"
              >
                <option value="">未选择</option>
                <option v-for="model in selectedProvider?.models ?? []" :key="model.modelId" :value="model.modelId">
                  {{ model.modelId }}{{ model.enabled ? '' : '（已停用）' }}
                </option>
              </select>
            </div>
          </div>
          <p v-if="form.modelOverride && !form.providerId" class="text-xs text-amber-600">
            请在「模型」页签添加供应商后回来选择；未选全时覆盖不生效。
          </p>

          <!-- 思考档（独立于主 Agent 思考档；缺省跟随） -->
          <div>
            <label for="element-manager-level" class="mb-1 block text-sm font-medium text-gray-700">思考强度</label>
            <select
              id="element-manager-level"
              v-model="form.reasoningLevel"
              class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11 disabled:bg-gray-50 disabled:text-gray-400"
              :disabled="!selectedModel"
              data-testid="element-manager-level"
            >
              <option value="">跟随主 Agent</option>
              <option v-for="level in levelOptions" :key="level" :value="level">
                {{ reasoningLevelLabel(level) }}（{{ level }}）
              </option>
            </select>
            <p class="mt-1.5 text-xs text-gray-500">
              {{ form.reasoningLevel ? `委派时固定为「${reasoningLevelLabel(form.reasoningLevel)}」档` : '沿用主对话模型委派当时的思考档位' }}
            </p>
          </div>
        </div>
      </div>

      <!-- 确认档位覆盖 -->
      <div class="border-t border-gray-100 pt-4">
        <div class="flex items-start justify-between gap-4">
          <div>
            <span class="block text-sm font-medium text-gray-900">独立确认档位</span>
            <p class="mt-0.5 text-xs text-gray-500">
              要素管理子智能体写文件时的确认策略；关闭则跟随主 Agent 档位
            </p>
          </div>
          <ToggleSwitch
            :class="TOUCH_SWITCH"
            v-model="form.permissionOverride"
            label="独立确认档位"
            @update:model-value="emit('save-immediately')"
          />
        </div>

        <div v-if="form.permissionOverride" class="mt-3">
          <select
            v-model="form.permissionPreset"
            class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11"
          >
            <option
              v-for="option in ELEMENT_MANAGER_PRESET_OPTIONS"
              :key="option.value"
              :value="option.value"
            >
              {{ option.label }}
            </option>
          </select>
          <p class="mt-1.5 text-xs text-gray-500">
            {{ ELEMENT_MANAGER_PRESET_OPTIONS.find((option) => option.value === form.permissionPreset)?.hint }}
          </p>
        </div>
      </div>

      <!-- 整理提醒模板（入口重构 W3）：新增 ≥ 2 章未整理时输入框上方滑入提醒，点击落本模板 -->
      <div class="border-t border-gray-100 pt-4">
        <label for="element-reminder-template" class="block text-sm font-medium text-gray-900">整理提醒模板</label>
        <p class="mt-0.5 text-xs text-gray-500">
          距上次整理新增 2 章及以上时，输入框上方滑入提醒按钮；点击后模板落入输入框，
          <code class="rounded bg-gray-100 px-1 py-0.5 text-xs">{章节名列表}</code> 由代码替换为新增章节名。留空使用默认模板
        </p>
        <textarea
          id="element-reminder-template"
          v-model="form.reminderTemplate"
          rows="2"
          :placeholder="DEFAULT_ELEMENT_REMINDER_TEMPLATE"
          class="mt-2 w-full resize-none rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11"
          @update:model-value="emit('save-immediately')"
        />
      </div>
    </div>
  </section>
</template>
