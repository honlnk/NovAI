<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

import { useProjectStore } from '../../stores/project'
import { findSelectedModelRef, listAvailableModelRefs } from '../../utils/model-availability'
import { reasoningLevelLabel } from '../../constants/reasoning-levels'
import AppIcon from '../ui/AppIcon.vue'
import { TOUCH_MIN_HEIGHT, TOUCH_PICKER_TRIGGER, TOUCH_PILL_TAB } from '../ui/touch-target'
import { PICKER_MENU_MAX_HEIGHT, pickerMenuMaxHeight } from './picker-menu-height'

/**
 * 模型菜单（多模型接入 §2.6/§6 W3，输入框三件套之二）：
 * 触发器显示当前模型名 + 当前思考档位 + 展开箭头（悬停提示「供应商/模型」）；
 * 一个下拉完成三件事——供应商切换行 → 模型列表（勾选、「视觉」徽标）→ 思考强度滑杆
 * → 「管理模型」。只列启用的供应商与模型（按配置顺序）。所选模型不可用时触发器显示
 * 「选择模型」；没有任何可用模型时触发器直接变成「管理模型」按钮。
 * 切换模型时档位回默认（D9，selection 不带 reasoningLevel）；档位写回 selection。
 * 供应商子菜单在 NovAI 落成菜单内的供应商筛选行（触屏友好的一层平面；ZCode 窄屏同款展开形态）。
 */
const emit = defineEmits<{
  'open-model-settings': []
}>()

const projectStore = useProjectStore()

const isOpen = ref(false)
const rootRef = ref<HTMLElement | null>(null)
const menuRef = ref<HTMLElement | null>(null)
const menuMaxHeight = ref(PICKER_MENU_MAX_HEIGHT)

const config = computed(() => projectStore.currentProject?.config ?? null)
const availableModels = computed(() => listAvailableModelRefs(config.value))
/** 菜单里正在浏览的供应商（打开时初始化为当前选择的供应商，否则第一个）。 */
const browsingProviderId = ref<string | null>(null)

const selection = computed(() => config.value?.models.selection ?? null)
/** 当前选择的可用模型引用；不可用（停用/Key 空/残缺）时为 null → 触发器显示「选择模型」。 */
const selectedRef = computed(() => findSelectedModelRef(config.value))

const browsingModels = computed(() =>
  availableModels.value.filter((ref) => ref.providerId === browsingProviderId.value),
)

/** 当前模型档位列表（从低到高）与当前生效档位（selection 覆盖或第一档）。 */
const currentLevels = computed(() => selectedRef.value?.reasoningLevels ?? [])
const currentLevel = computed(() => {
  const levels = currentLevels.value
  if (levels.length === 0) return ''
  const explicit = selection.value?.reasoningLevel
  if (explicit && levels.includes(explicit)) return explicit
  return levels[0]!
})
const currentLevelIndex = computed(() => Math.max(currentLevels.value.indexOf(currentLevel.value), 0))

const selectedByName = computed(() =>
  selectedRef.value ? `${selectedRef.value.providerName} / ${selectedRef.value.modelId}` : '',
)

async function toggle() {
  if (isOpen.value) {
    isOpen.value = false
    return
  }
  // 打开时把浏览位定位到当前选择（或第一个可用供应商）
  browsingProviderId.value = selection.value?.providerId
    ?? availableModels.value[0]?.providerId
    ?? null
  menuMaxHeight.value = PICKER_MENU_MAX_HEIGHT
  isOpen.value = true
  await nextTick()
  menuMaxHeight.value = pickerMenuMaxHeight(menuRef.value)
}

/** Ctrl/Cmd+M 入口（ChatPanel 键盘监听转发）。 */
async function openFromShortcut() {
  if (isOpen.value) return
  await toggle()
}

function browseProvider(providerId: string) {
  browsingProviderId.value = providerId
}

async function pickModel(providerId: string, modelId: string) {
  isOpen.value = false
  const current = selection.value
  if (current?.providerId === providerId && current.modelId === modelId) {
    return
  }
  await projectStore.changeModelSelection(projectId(), { providerId, modelId })
}

/** 档位滑杆：change（拖动结束）才写回，避免拖动过程连发配置保存。 */
async function onLevelChange(event: Event) {
  const index = Number((event.target as HTMLInputElement).value)
  const level = currentLevels.value[index]
  if (!level || level === currentLevel.value) return
  await projectStore.changeReasoningLevel(projectId(), level)
}

function openSettings() {
  isOpen.value = false
  emit('open-model-settings')
}

function projectId(): string {
  return projectStore.currentProject?.id ?? ''
}

/** 点击组件外部 / Esc 关闭弹层 */
function handlePointerDown(event: PointerEvent) {
  if (isOpen.value && rootRef.value && !rootRef.value.contains(event.target as Node)) {
    isOpen.value = false
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && isOpen.value) {
    isOpen.value = false
  }
}

function remeasureMenu() {
  if (isOpen.value) {
    menuMaxHeight.value = pickerMenuMaxHeight(menuRef.value)
  }
}

function handleShortcutKeydown(event: KeyboardEvent) {
  // Ctrl/Cmd+M 打开模型菜单（D10）；macOS 浏览器可能把 Cmd+M 保留给窗口最小化（§11 已知风险）
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'm' && !event.altKey && !event.shiftKey) {
    event.preventDefault()
    void openFromShortcut()
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', handlePointerDown)
  document.addEventListener('keydown', handleKeydown)
  window.addEventListener('keydown', handleShortcutKeydown)
  window.addEventListener('resize', remeasureMenu)
  window.visualViewport?.addEventListener('resize', remeasureMenu)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handlePointerDown)
  document.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('keydown', handleShortcutKeydown)
  window.removeEventListener('resize', remeasureMenu)
  window.visualViewport?.removeEventListener('resize', remeasureMenu)
})

defineExpose({ toggle, openFromShortcut })
</script>

<template>
  <!-- 没有任何可用模型：触发器直接是「管理模型」按钮（§2.6） -->
  <button
    v-if="availableModels.length === 0"
    type="button"
    class="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-50 hover:text-gray-800"
    :class="TOUCH_PICKER_TRIGGER"
    title="添加供应商和模型后再在聊天中切换"
    data-testid="model-menu-manage-only"
    @click="openSettings"
  >
    <AppIcon name="settings" :size="14" class="h-3.5 w-3.5 text-gray-400" />
    <span>管理模型</span>
  </button>

  <!-- 根节点可收缩（min-w-0）：窄屏工具行放不下时模型 ID 按省略号截断，不换行、不伸出卡片。
       sm 及以上 relative，菜单锚在触发器上；窄屏改 static，菜单挂到最近的定位祖先（输入区外壳）上铺满一行 -->
  <div v-else ref="rootRef" class="relative min-w-0 max-sm:static" data-testid="model-menu">
    <button
      type="button"
      class="flex max-w-full items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-gray-50"
      :class="[selectedRef ? 'text-gray-600 hover:text-gray-800' : 'text-amber-700 hover:text-amber-800', TOUCH_PICKER_TRIGGER]"
      :title="selectedRef ? selectedByName : '当前所选模型不可用，点击另选'"
      data-testid="model-menu-trigger"
      @click="toggle"
    >
      <AppIcon :name="selectedRef ? 'sparkles' : 'circle-alert'" :size="14" class="h-3.5 w-3.5 shrink-0" :class="selectedRef ? 'text-gray-400' : 'text-amber-500'" />
      <span class="min-w-0 max-w-40 truncate whitespace-nowrap font-mono">{{ selectedRef ? selectedRef.modelId : '选择模型' }}</span>
      <!-- 档位徽标定宽（容纳两个汉字）：窄屏下触发器是否换行不随档位名宽度变——否则切档位时菜单会跟着跳一行 -->
      <span
        v-if="selectedRef && currentLevel"
        class="max-w-20 min-w-8 truncate whitespace-nowrap rounded bg-gray-100 px-1 py-0.5 text-center text-xs text-gray-500"
      >{{ reasoningLevelLabel(currentLevel) }}</span>
      <AppIcon name="chevron-down" :size="12" class="h-3 w-3 text-gray-400 transition-transform" :class="isOpen ? 'rotate-180' : ''" />
    </button>

    <div
      v-if="isOpen"
      ref="menuRef"
      class="absolute bottom-full left-0 z-20 mb-1.5 w-72 overflow-y-auto overscroll-contain rounded-xl border border-gray-200 bg-white shadow-lg max-sm:inset-x-0 max-sm:z-50 max-sm:mb-2 max-sm:w-auto"
      :style="{ maxHeight: `${menuMaxHeight}px` }"
      role="menu"
      aria-label="模型菜单"
      data-testid="model-menu-popover"
    >
      <!-- 供应商切换行（D21 触屏友好的平面化「供应商子菜单」） -->
      <div class="border-b border-gray-100 px-2 pt-2 pb-1">
        <p class="px-1 pb-1 text-xs font-medium text-gray-400">供应商</p>
        <!-- chip 行（触屏下命中区上下外扩到 44px，行上下留出外扩的量；换行时行距拉开到 44px，外扩区互不重叠） -->
        <div class="flex flex-wrap gap-1 pointer-coarse:gap-y-5 pointer-coarse:pt-0.5 pointer-coarse:pb-2.5">
          <button
            v-for="providerId in [...new Set(availableModels.map((ref) => ref.providerId))]"
            :key="providerId"
            type="button"
            class="max-w-full truncate rounded-lg px-2 py-1 text-xs font-medium transition-colors"
            :class="[TOUCH_PILL_TAB, browsingProviderId === providerId ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-100']"
            :data-testid="`model-menu-provider-${providerId}`"
            @click="browseProvider(providerId)"
          >
            {{ availableModels.find((ref) => ref.providerId === providerId)?.providerName }}
          </button>
        </div>
      </div>

      <!-- 模型列表（勾选 + 视觉徽标） -->
      <div class="px-2 py-2" data-testid="model-menu-models">
        <p class="px-1 pb-1 text-xs font-medium text-gray-400">模型</p>
        <button
          v-for="model in browsingModels"
          :key="`${model.providerId}-${model.modelId}`"
          type="button"
          role="menuitemradio"
          :aria-checked="selectedRef?.providerId === model.providerId && selectedRef?.modelId === model.modelId"
          :class="[TOUCH_MIN_HEIGHT, 'flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left transition-colors hover:bg-gray-50']"
          :data-testid="`model-menu-model-${model.modelId}`"
          @click="pickModel(model.providerId, model.modelId)"
        >
          <AppIcon
            name="check"
            :size="16"
            class="h-4 w-4 shrink-0"
            :class="selectedRef?.providerId === model.providerId && selectedRef?.modelId === model.modelId ? 'text-blue-600' : 'text-transparent'"
          />
          <span class="min-w-0 flex-1 truncate font-mono text-sm text-gray-800">{{ model.modelId }}</span>
          <span v-if="model.supportsImage" class="shrink-0 rounded-md bg-gray-100 px-1.5 py-0.5 text-xs text-gray-500">视觉</span>
        </button>
        <p v-if="browsingModels.length === 0" class="px-2 py-2 text-xs text-gray-400">该供应商没有可用模型</p>
      </div>

      <!-- 思考强度滑杆（不足两档时只显示标题，§2.6） -->
      <div class="border-t border-gray-100 px-3 py-2.5" data-testid="model-menu-efforts">
        <div class="flex items-center justify-between">
          <p class="text-xs font-medium text-gray-400">思考强度</p>
          <span v-if="currentLevel" class="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">
            {{ reasoningLevelLabel(currentLevel) }}
          </span>
        </div>
        <!-- 滑杆：触屏下盒子拉高到 44px（轨道仍居中，点盒子上下沿也能改值） -->
        <input
          v-if="currentLevels.length > 1"
          type="range"
          class="mt-2 w-full accent-gray-900 pointer-coarse:h-11"
          :min="0"
          :max="currentLevels.length - 1"
          :step="1"
          :value="currentLevelIndex"
          :aria-label="`思考强度：${reasoningLevelLabel(currentLevel)}`"
          :data-testid="`model-menu-slider`"
          @change="onLevelChange"
        />
        <div v-if="currentLevels.length > 1" class="mt-1 flex justify-between text-xs text-gray-400">
          <span>{{ reasoningLevelLabel(currentLevels[0]!) }}</span>
          <span>{{ reasoningLevelLabel(currentLevels[currentLevels.length - 1]!) }}</span>
        </div>
        <p v-if="selectedRef && currentLevels.length <= 1" class="mt-1 text-xs text-gray-400">
          {{ currentLevels.length === 1 ? `该模型仅一档（${reasoningLevelLabel(currentLevels[0]!)}）` : '该模型没有可选档位' }}
        </p>
      </div>

      <!-- 管理模型入口 -->
      <div class="border-t border-gray-100 p-1">
        <button
          type="button"
          :class="[TOUCH_MIN_HEIGHT, 'flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-gray-600 transition-colors hover:bg-gray-50']"
          data-testid="model-menu-manage"
          @click="openSettings"
        >
          <AppIcon name="settings" :size="14" class="h-3.5 w-3.5 text-gray-400" />
          管理模型
        </button>
      </div>
    </div>
  </div>
</template>
