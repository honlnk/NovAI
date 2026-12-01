<script setup lang="ts">
import { reactive, ref } from 'vue'

import type { ProviderConfig } from '@novai/core/types/project'
import type { ConnectionTestResultView } from '@novai/core/services/types'
import { resolveProviderModelEntryView } from '@novai/core/services/mappers'
import { listProviderTemplates } from '@novai/core/services/model-catalog-service'
import { useSettingsStore } from '../../stores/settings'
import AppIcon from '../ui/AppIcon.vue'
import PasswordInput from '../ui/PasswordInput.vue'
import ToggleSwitch from '../ui/ToggleSwitch.vue'
import { TOUCH_GLYPH_BUTTON, TOUCH_MIN_HEIGHT, TOUCH_PASSWORD_FIELD, TOUCH_SWITCH } from '../ui/touch-target'
import { formatContextWindow, providerBadgeChar } from '../../utils/model-catalog-ui'

/**
 * 供应商详情卡（多模型接入 W2，结构照搬 ZCode 供应商卡片）：
 * 头部（文字徽标、名称可重命名、启用开关、更多菜单：重命名/删除）→ 连接区（服务地址、
 * 接口类型，改动后规则按新身份重新解析）→ 密钥区 → 模型列表（拖拽排序、启用、编辑、
 * 删除、测试连接；内置模型不可删除只能停用，D20；配置不完整行下红字提示）。
 * 连接/密钥/名称等字段编辑由父级 600ms 自动保存落盘；结构性变更 emit('save-immediately')。
 */
const props = defineProps<{
  provider: ProviderConfig
  /** 该供应商是否包含当前主模型（selection 指向）。 */
  holdsSelection: boolean
}>()

const emit = defineEmits<{
  'save-immediately': []
  /** 更多菜单「删除」：供应商删除由父级执行（清选择、收起详情）。 */
  delete: []
  'add-model': []
  'edit-model': [index: number]
}>()

const settingsStore = useSettingsStore()

const PROTOCOL_OPTIONS = [
  { value: 'openai' as const, label: 'OpenAI 兼容' },
  { value: 'openai-responses' as const, label: 'OpenAI Responses' },
  { value: 'anthropic' as const, label: 'Anthropic' },
  { value: 'gemini' as const, label: 'Gemini' },
]

// ---------- 头部：重命名 / 删除 ----------

const isRenaming = ref(false)
const renamingText = ref('')
const renameInput = ref<HTMLInputElement | null>(null)

function startRename() {
  isRenaming.value = true
  renamingText.value = props.provider.name
  requestAnimationFrame(() => renameInput.value?.focus())
}

function commitRename() {
  const name = renamingText.value.trim()
  if (name) {
    props.provider.name = name
  }
  isRenaming.value = false
}

function cancelRename() {
  isRenaming.value = false
}

const isMenuOpen = ref(false)
const confirmingDelete = ref(false)

function toggleMenu() {
  isMenuOpen.value = !isMenuOpen.value
  if (!isMenuOpen.value) confirmingDelete.value = false
}

function requestDelete() {
  isMenuOpen.value = false
  confirmingDelete.value = true
}

function confirmDelete() {
  confirmingDelete.value = false
  emit('delete')
}

// ---------- 模型列表：测试连接 / 拖拽排序 ----------

type RowTestState = { status: 'running' | 'ok' | 'fail'; message: string }
const rowTestStates = reactive(new Map<string, RowTestState>())

async function testModel(modelId: string) {
  rowTestStates.set(modelId, { status: 'running', message: '正在测试连接…' })
  let result: ConnectionTestResultView | null
  try {
    result = await settingsStore.testLlmConfig({
      baseUrl: props.provider.api.baseUrl,
      apiKey: props.provider.apiKey,
      model: modelId,
      protocol: props.provider.api.type,
    })
  } catch (error) {
    result = { ok: false, message: error instanceof Error ? error.message : '连接失败' }
  }
  if (!result) {
    rowTestStates.set(modelId, { status: 'fail', message: '连接失败' })
    return
  }
  rowTestStates.set(modelId, { status: result.ok ? 'ok' : 'fail', message: result.message })
}

const draggingIndex = ref<number | null>(null)

function onDragStart(index: number) {
  draggingIndex.value = index
}

function onDrop(index: number) {
  const from = draggingIndex.value
  draggingIndex.value = null
  if (from === null || from === index) return
  const models = props.provider.models
  const [moved] = models.splice(from, 1)
  models.splice(index, 0, moved!)
  // 列表顺序是配置的一部分（有序模型列表），排序后立即落盘
  emit('save-immediately')
}

/** 内置模型（D20 派生概念）：模型 ID 在该供应商模板的内置清单里 → 不可删除只能停用。 */
function isBuiltinModel(modelId: string): boolean {
  const templateId = props.provider.templateId
  if (!templateId) return false
  return listProviderTemplates().some(
    (template) => template.templateId === templateId && template.builtinModelIds.includes(modelId),
  )
}

function removeModel(index: number) {
  props.provider.models.splice(index, 1)
  emit('save-immediately')
}
</script>

<template>
  <section class="space-y-5" :aria-label="`供应商 ${provider.name}`">
    <!-- 头部 -->
    <div class="flex items-center gap-2.5">
      <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-sm font-semibold text-gray-600">
        {{ providerBadgeChar(provider.name) }}
      </span>
      <template v-if="isRenaming">
        <input
          ref="renameInput"
          v-model="renamingText"
          type="text"
          class="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-2 py-1 text-sm text-gray-900 outline-none focus:border-gray-500"
          aria-label="供应商名称"
          data-testid="provider-rename-input"
          @keydown.enter.prevent="commitRename"
          @keydown.escape="cancelRename"
          @blur="commitRename"
        />
      </template>
      <div v-else class="flex min-w-0 flex-1 items-center gap-2">
        <h4 class="truncate text-sm font-semibold text-gray-900" data-testid="provider-name">{{ provider.name }}</h4>
        <span
          v-if="holdsSelection"
          class="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-500"
          title="当前主模型在此供应商下"
        >主模型</span>
        <span v-if="!provider.enabled" class="shrink-0 text-xs text-gray-400">已停用</span>
      </div>
      <ToggleSwitch
        :model-value="provider.enabled"
        :label="provider.enabled ? '停用供应商' : '启用供应商'"
        :class="TOUCH_SWITCH"
        data-testid="provider-enabled"
        @update:model-value="provider.enabled = $event"
      />
      <div class="relative">
        <button
          type="button"
          :class="[TOUCH_GLYPH_BUTTON, 'cursor-pointer rounded-lg p-1.5 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-700']"
          aria-label="更多操作"
          data-testid="provider-more"
          @click="toggleMenu"
        >
          <AppIcon name="dots-vertical" :size="18" class="h-4.5 w-4.5" />
        </button>
        <div
          v-if="isMenuOpen"
          class="absolute right-0 top-full z-10 mt-1 w-32 overflow-hidden rounded-lg border border-gray-200 bg-white shadow-lg"
          role="menu"
        >
          <button
            type="button"
            role="menuitem"
            :class="[TOUCH_MIN_HEIGHT, 'block w-full cursor-pointer px-3 py-2 text-left text-sm text-gray-700 transition-colors hover:bg-gray-50']"
            @click="isMenuOpen = false; startRename()"
          >
            重命名
          </button>
          <button
            type="button"
            role="menuitem"
            :class="[TOUCH_MIN_HEIGHT, 'block w-full cursor-pointer px-3 py-2 text-left text-sm text-red-600 transition-colors hover:bg-red-50']"
            data-testid="provider-delete"
            @click="requestDelete"
          >
            删除
          </button>
        </div>
      </div>
    </div>

    <!-- 删除二步确认（inline，防误触） -->
    <div v-if="confirmingDelete" class="rounded-lg bg-red-50 px-3 py-2.5" data-testid="provider-delete-confirm">
      <p class="text-sm text-red-700">
        确认删除供应商「{{ provider.name }}」？其连接信息与模型列表会一并删除。
      </p>
      <div class="mt-2 flex gap-2">
        <button
          type="button"
          :class="[TOUCH_MIN_HEIGHT, 'cursor-pointer rounded-lg bg-red-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-red-700']"
          @click="confirmDelete"
        >
          确认删除
        </button>
        <button
          type="button"
          :class="[TOUCH_MIN_HEIGHT, 'cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50']"
          @click="confirmingDelete = false"
        >
          取消
        </button>
      </div>
    </div>

    <!-- 连接区 -->
    <div class="space-y-3 border-t border-gray-100 pt-4">
      <h5 class="text-xs font-medium uppercase tracking-wide text-gray-400">连接</h5>
      <div>
        <label :for="`provider-base-url-${provider.providerId}`" class="mb-1 block text-sm font-medium text-gray-700">服务地址</label>
        <input
          :id="`provider-base-url-${provider.providerId}`"
          v-model="provider.api.baseUrl"
          type="text"
          class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11"
          placeholder="https://api.example.com/v1"
          data-testid="provider-base-url"
        />
        <p v-if="!provider.api.baseUrl.trim()" class="mt-1.5 text-xs text-red-600">服务地址不能为空，否则该供应商无法保存</p>
      </div>
      <div>
        <label :for="`provider-api-type-${provider.providerId}`" class="mb-1 block text-sm font-medium text-gray-700">接口类型</label>
        <select
          :id="`provider-api-type-${provider.providerId}`"
          v-model="provider.api.type"
          class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11"
          data-testid="provider-api-type"
        >
          <option v-for="option in PROTOCOL_OPTIONS" :key="option.value" :value="option.value">{{ option.label }}</option>
        </select>
        <p class="mt-1.5 text-xs text-gray-500">推荐配置按「模板 + 模型 ID + 接口类型 + 服务地址」重新解析</p>
      </div>
    </div>

    <!-- 密钥区 -->
    <div class="space-y-3 border-t border-gray-100 pt-4">
      <h5 class="text-xs font-medium uppercase tracking-wide text-gray-400">密钥</h5>
      <PasswordInput
        v-model="provider.apiKey"
        placeholder="sk-..."
        :class="TOUCH_PASSWORD_FIELD"
      />
      <p v-if="!provider.apiKey.trim()" class="text-xs text-red-600">未填写 API Key，该供应商下的模型无法发起请求</p>
    </div>

    <!-- 模型列表 -->
    <div class="space-y-3 border-t border-gray-100 pt-4">
      <div class="flex items-center justify-between">
        <h5 class="text-xs font-medium uppercase tracking-wide text-gray-400">模型列表</h5>
        <button
          type="button"
          :class="[TOUCH_MIN_HEIGHT, 'cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50']"
          data-testid="provider-add-model"
          @click="emit('add-model')"
        >
          <AppIcon name="plus" :size="14" class="mr-1 inline-block h-3.5 w-3.5" />添加模型
        </button>
      </div>

      <!-- 空态（§2.6 文案照搬 ZCode） -->
      <div
        v-if="provider.models.length === 0"
        class="flex h-12 items-center justify-center gap-2 rounded-lg border border-dashed border-gray-200 text-sm text-gray-400"
        data-testid="provider-models-empty"
      >
        <AppIcon name="info" :size="14" class="h-3.5 w-3.5" />
        当前没有配置模型，添加模型后可在聊天中使用。
      </div>

      <ul v-else class="divide-y divide-gray-100 rounded-lg border border-gray-200" data-testid="provider-model-list">
        <li
          v-for="(entry, index) in provider.models"
          :key="entry.modelId"
          class="px-3 py-2.5"
          draggable="true"
          @dragstart="onDragStart(index)"
          @dragover.prevent
          @drop.prevent="onDrop(index)"
          @dragend="draggingIndex = null"
        >
          <div class="flex items-center gap-2">
            <span class="shrink-0 cursor-grab text-gray-300" aria-hidden="true">
              <AppIcon name="menu" :size="14" class="h-3.5 w-3.5" />
            </span>
            <span class="min-w-0 flex-1 truncate font-mono text-sm text-gray-900">{{ entry.modelId }}</span>
            <span
              v-if="resolveProviderModelEntryView(provider, entry).effectiveConfig.properties?.contextWindow !== undefined"
              class="shrink-0 rounded-md border border-gray-200 px-1.5 py-0.5 font-mono text-xs text-gray-500"
            >
              {{ formatContextWindow(resolveProviderModelEntryView(provider, entry).effectiveConfig.properties?.contextWindow) }}
            </span>
            <span
              v-if="resolveProviderModelEntryView(provider, entry).effectiveConfig.properties?.inputFormat?.supportsImage === true"
              class="shrink-0 rounded-md bg-gray-100 px-1.5 py-0.5 text-xs text-gray-500"
            >
              视觉
            </span>
            <button
              type="button"
              :class="[TOUCH_MIN_HEIGHT, 'pointer-coarse:min-w-11 shrink-0 cursor-pointer rounded-lg px-2 py-1 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-800 disabled:cursor-not-allowed disabled:opacity-50']"
              :disabled="rowTestStates.get(entry.modelId)?.status === 'running'"
              :data-testid="`model-test-${entry.modelId}`"
              @click="testModel(entry.modelId)"
            >
              <AppIcon v-if="rowTestStates.get(entry.modelId)?.status === 'running'" name="loader-circle" :size="12" class="mr-1 inline-block h-3 w-3 animate-spin" />
              测试
            </button>
            <button
              type="button"
              :class="[TOUCH_GLYPH_BUTTON, 'shrink-0 cursor-pointer rounded-lg p-1 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-700']"
              :aria-label="`编辑模型 ${entry.modelId}`"
              :data-testid="`model-edit-${entry.modelId}`"
              @click="emit('edit-model', index)"
            >
              <AppIcon name="square-pen" :size="14" class="h-3.5 w-3.5" />
            </button>
            <button
              v-if="!isBuiltinModel(entry.modelId)"
              type="button"
              :class="[TOUCH_GLYPH_BUTTON, 'shrink-0 cursor-pointer rounded-lg p-1 text-gray-400 transition-colors hover:bg-red-50 hover:text-red-600']"
              :aria-label="`删除模型 ${entry.modelId}`"
              :data-testid="`model-delete-${entry.modelId}`"
              @click="removeModel(index)"
            >
              <AppIcon name="trash" :size="14" class="h-3.5 w-3.5" />
            </button>
            <ToggleSwitch
              :model-value="entry.enabled"
              :label="entry.enabled ? `停用模型 ${entry.modelId}` : `启用模型 ${entry.modelId}`"
              :class="TOUCH_SWITCH"
              @update:model-value="entry.enabled = $event"
            />
          </div>
          <!-- 配置不完整提示（取生效配置完整性问题的首条） -->
          <p
            v-if="resolveProviderModelEntryView(provider, entry).issues.length > 0"
            class="mt-1.5 text-xs text-red-600"
          >
            {{ resolveProviderModelEntryView(provider, entry).issues[0]!.message }}
          </p>
          <p
            v-else-if="rowTestStates.get(entry.modelId)"
            class="mt-1.5 text-xs"
            :class="rowTestStates.get(entry.modelId)!.status === 'ok' ? 'text-green-700' : 'text-red-600'"
          >
            {{ rowTestStates.get(entry.modelId)!.message }}
          </p>
        </li>
      </ul>
    </div>
  </section>
</template>
