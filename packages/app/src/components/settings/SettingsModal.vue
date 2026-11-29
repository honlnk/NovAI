<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'

import type { ProjectConfigPatch, ProjectConfigView } from '@novai/core/services/types'
import BaseModal from '../ui/BaseModal.vue'
import CompletionSettingsPanel from './CompletionSettingsPanel.vue'
import EmbeddingSettingsPanel from './EmbeddingSettingsPanel.vue'
import ElementManagerSettingsPanel from './ElementManagerSettingsPanel.vue'
import LlmSettingsPanel from './LlmSettingsPanel.vue'
import ProjectSettingsPanel from './ProjectSettingsPanel.vue'
import RerankSettingsPanel from './RerankSettingsPanel.vue'
import SearchSettingsPanel from './SearchSettingsPanel.vue'
import { useProjectStore } from '../../stores/project'
import { useSettingsStore } from '../../stores/settings'
import type { SearchSettingsForm } from '../../utils/search-settings'
import AppIcon from '../ui/AppIcon.vue'
import Tooltip from '../ui/Tooltip.vue'
import { TOUCH_ICON_BUTTON_20, TOUCH_MIN_HEIGHT } from '../ui/touch-target'
import { revealActiveTab } from './settings-tab-scroll'

const props = defineProps<{
  projectId: string
  /** 外部指定初始 tab（如要素管理员弹窗空态「新建快捷选项」跳转要素管理 tab，要素整理参数化 W2）；
   *  仅首次挂载生效，组件 v-if 按需挂载、每次打开重读。 */
  initialTab?: SettingsTab
}>()

const emit = defineEmits<{
  close: []
}>()

const settingsStore = useSettingsStore()
const projectStore = useProjectStore()

type SettingsTab = 'llm' | 'embedding' | 'rerank' | 'completion' | 'search' | 'element-manager' | 'project'

const TABS: Array<{ key: SettingsTab; label: string }> = [
  { key: 'llm', label: 'LLM 配置' },
  { key: 'embedding', label: 'Embedding 配置' },
  { key: 'rerank', label: 'Rerank 配置' },
  { key: 'completion', label: '输入补全' },
  { key: 'search', label: '联网搜索' },
  { key: 'element-manager', label: '要素管理' },
  { key: 'project', label: '项目设置' },
]

const TAB_STORAGE_KEY = 'novai:settings-tab'
const AUTO_SAVE_DEBOUNCE_MS = 600

const activeTab = ref<SettingsTab>(props.initialTab ?? restoreTab())

/** 页签条（窄屏下横向排开、可横滑）；切页签与打开弹窗时把当前页签滚进可见范围 */
const tabBar = ref<HTMLElement | null>(null)

// 表单状态（reactive 引用直接传给面板，字段修改经 watch 触发自动保存）
const llmForm = reactive({
  baseUrl: '',
  apiKey: '',
  model: '',
  protocol: 'openai' as 'openai' | 'openai-responses' | 'anthropic' | 'gemini',
})

const embeddingForm = reactive({
  baseUrl: '',
  apiKey: '',
  model: '',
})

const rerankForm = reactive({
  enabled: false,
  baseUrl: '',
  apiKey: '',
  model: '',
  mode: 'text' as 'text',
  topN: 8,
})

const completionForm = reactive({
  enabled: false,
  baseUrl: 'https://api.deepseek.com/beta',
  apiKey: '',
  model: 'deepseek-chat',
  debounceMs: 600,
  maxTokens: 64,
})

const searchForm = reactive<SearchSettingsForm>({
  provider: 'linkseek-hosted',
  baseUrl: '',
  apiKey: '',
})

/** 要素管理员覆盖表单：开关只控制 UI 展开与覆盖是否写入；'' 思考档 = 跟随主 Agent。 */
const elementManagerForm = reactive({
  modelOverride: false,
  baseUrl: '',
  apiKey: '',
  model: '',
  protocol: 'openai' as 'openai' | 'openai-responses' | 'anthropic' | 'gemini',
  reasoningEffort: '' as '' | 'off' | 'low' | 'high' | 'max',
  permissionOverride: false,
  permissionPreset: 'material' as 'review' | 'material' | 'full',
  /** 整理提醒模板（入口重构 W3；'' = 默认模板），落 elementReminder 配置块 */
  reminderTemplate: '',
})

const projectForm = reactive({
  ragCandidateLimit: 20,
  ragContextMaxItems: 8,
  conversationTokenLimit: 12000,
  compressionKeepRecentTurns: 5,
  agentMaxTurns: 0,
  permissionPreset: 'chapter-material' as 'review' | 'chapter' | 'material' | 'chapter-material' | 'full',
  enableDebugLogging: false,
  foreshadowingStatusMode: 'default' as 'default' | 'full',
  rhythmDeviationThreshold: 3,
})

/** 自动保存状态，聚合展示在 footer 左侧。 */
type SaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error'
const saveState = ref<SaveState>('idle')

/** 回填表单期间挂起自动保存，避免磁盘数据回写触发一轮无意义保存。 */
let isInitializing = false
let saveTimer: ReturnType<typeof setTimeout> | undefined
let pendingPatch: ProjectConfigPatch | null = null

/**
 * 模态框采用 v-if 按需挂载，每次打开都会重新触发 onMounted，
 * 从而保证配置始终从磁盘读取最新值；关闭前 flush 未落盘的修改。
 */
onMounted(async () => {
  isInitializing = true
  // 带着上次记住的（或外部指定的）靠后页签打开：页签条先滚到它可见（移动端 UI 适配计划 §5.3）
  revealActiveTab(tabBar.value)
  await settingsStore.loadSettings(props.projectId)

  const config = settingsStore.config
  if (config) {
    Object.assign(llmForm, {
      baseUrl: config.llm?.baseUrl ?? '',
      apiKey: config.llm?.apiKey ?? '',
      model: config.llm?.model ?? '',
      protocol: config.llm?.protocol ?? 'openai',
    })
    Object.assign(embeddingForm, {
      baseUrl: config.embedding?.baseUrl ?? '',
      apiKey: config.embedding?.apiKey ?? '',
      model: config.embedding?.model ?? '',
    })
    Object.assign(rerankForm, {
      enabled: config.rerank?.enabled ?? false,
      baseUrl: config.rerank?.baseUrl ?? '',
      apiKey: config.rerank?.apiKey ?? '',
      model: config.rerank?.model ?? '',
      mode: config.rerank?.mode ?? 'text',
      topN: config.rerank?.topN ?? 8,
    })
    Object.assign(completionForm, {
      enabled: config.completion?.enabled ?? false,
      baseUrl: config.completion?.baseUrl ?? 'https://api.deepseek.com/beta',
      apiKey: config.completion?.apiKey ?? '',
      model: config.completion?.model ?? 'deepseek-chat',
      debounceMs: config.completion?.debounceMs ?? 600,
      maxTokens: config.completion?.maxTokens ?? 64,
    })
    Object.assign(searchForm, {
      provider: config.search?.provider ?? 'linkseek-hosted',
      baseUrl: config.search?.baseUrl ?? '',
      apiKey: config.search?.apiKey ?? '',
    })
    const elementManager = config.elementManager
    Object.assign(elementManagerForm, {
      modelOverride: Boolean(elementManager?.llm),
      baseUrl: elementManager?.llm?.baseUrl ?? '',
      apiKey: elementManager?.llm?.apiKey ?? '',
      model: elementManager?.llm?.model ?? '',
      protocol: elementManager?.llm?.protocol ?? 'openai',
      reasoningEffort: elementManager?.llm?.reasoningEffort ?? '',
      permissionOverride: Boolean(elementManager?.permissionPreset),
      permissionPreset: elementManager?.permissionPreset ?? 'material',
      reminderTemplate: config.elementReminder?.template ?? '',
    })
    const settings = config.settings
    if (settings) {
      Object.assign(projectForm, {
        ragCandidateLimit: settings.ragCandidateLimit ?? 20,
        ragContextMaxItems: settings.ragContextMaxItems ?? 8,
        conversationTokenLimit: settings.conversationTokenLimit ?? 12000,
        compressionKeepRecentTurns: settings.compressionKeepRecentTurns ?? 5,
        agentMaxTurns: settings.agentMaxTurns ?? 0,
        permissionPreset: settings.permissionPreset ?? 'chapter-material',
        enableDebugLogging: settings.enableDebugLogging ?? false,
        foreshadowingStatusMode: settings.foreshadowingStatusMode ?? 'default',
        rhythmDeviationThreshold: settings.rhythmDeviationThreshold ?? 3,
      })
    }
  }

  await nextTick()
  isInitializing = false
})

watch(llmForm, () => scheduleSave({ llm: { ...llmForm } }))
watch(embeddingForm, () => scheduleSave({ embedding: { ...embeddingForm } }))
watch(rerankForm, () => scheduleSave({ rerank: { ...rerankForm } }))
watch(completionForm, () => scheduleSave({ completion: { ...completionForm } }))
watch(searchForm, () => scheduleSave({ search: { ...searchForm } }))
watch(projectForm, () => scheduleSave({ settings: { ...projectForm } }))
watch(elementManagerForm, () =>
  scheduleSave({
    elementManager: buildElementManagerPatch(),
    // 整理提醒模板在独立配置块（浅合并组）；'' 经 core normalize 落盘时剔除 = 回退默认模板
    elementReminder: { template: elementManagerForm.reminderTemplate },
  }),
)

watch(activeTab, (tab) => {
  try {
    window.localStorage.setItem(TAB_STORAGE_KEY, tab)
  } catch {
    // localStorage 不可用（隐私模式等）时静默降级，仅影响 tab 记忆
  }
})

// DOM 更新后再量（flush: 'post'）：当前页签的标记已经落到新页签上
watch(activeTab, () => revealActiveTab(tabBar.value), { flush: 'post' })

/**
 * 要素管理员表单 → 配置覆盖块。开关关闭或模型覆盖残缺（地址/模型未填全）→ 该项不写入
 * （core normalize 对残缺 llm 块也会整组剔除，此处不写等于直接删覆盖）；两项皆空 →
 * 写空对象（patch 带 elementManager 键 = 整组替换语义，空对象落盘时删除块、回退全继承）。
 */
function buildElementManagerPatch(): ProjectConfigPatch['elementManager'] {
  const llmComplete = elementManagerForm.modelOverride && elementManagerForm.baseUrl.trim() && elementManagerForm.model.trim()
  const llm = llmComplete
    ? {
      baseUrl: elementManagerForm.baseUrl.trim(),
      apiKey: elementManagerForm.apiKey,
      model: elementManagerForm.model.trim(),
      protocol: elementManagerForm.protocol,
      ...(elementManagerForm.reasoningEffort ? { reasoningEffort: elementManagerForm.reasoningEffort } : {}),
    }
    : undefined
  const permissionPreset = elementManagerForm.permissionOverride
    ? elementManagerForm.permissionPreset
    : undefined
  return {
    ...(llm ? { llm } : {}),
    ...(permissionPreset ? { permissionPreset } : {}),
  }
}

/**
 * 表单变化进入自动保存队列：防抖 600ms 后整组落盘。
 * 开关类字段的立即保存由面板 emit('save-immediately') 触发 flushSave。
 */function scheduleSave(patch: ProjectConfigPatch) {
  if (isInitializing) {
    return
  }

  pendingPatch = mergePendingPatch(pendingPatch, patch)
  // 防抖窗口内是「待保存」而非「保存中」：请求尚未发出，不伪造进度（§5）
  saveState.value = 'pending'

  if (saveTimer) {
    clearTimeout(saveTimer)
  }

  saveTimer = setTimeout(() => {
    void flushSave()
  }, AUTO_SAVE_DEBOUNCE_MS)
}

/**
 * 立即落盘当前队列中的修改。保存成功才清空队列，失败保留供重试。
 */
async function flushSave() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = undefined
  }

  if (!pendingPatch) {
    return
  }

  const patch = pendingPatch
  saveState.value = 'saving'
  const saved = await settingsStore.saveConfig(props.projectId, patch)

  if (saved) {
    pendingPatch = null
    syncCurrentProjectConfig(saved)
    saveState.value = 'saved'
    scheduleSavedReset()
    return
  }

  // 失败反馈就地收敛在底栏状态位（红色可点重试），不再叠加 toast 双通道报错
  saveState.value = 'error'
}

/** 「已自动保存」停留 2 秒后回到 idle，绿灯不长期驻留 */
const SAVED_RESET_MS = 2000
let savedResetTimer: ReturnType<typeof setTimeout> | undefined

function scheduleSavedReset() {
  if (savedResetTimer) {
    clearTimeout(savedResetTimer)
  }
  savedResetTimer = setTimeout(() => {
    savedResetTimer = undefined
    if (saveState.value === 'saved') {
      saveState.value = 'idle'
    }
  }, SAVED_RESET_MS)
}

onBeforeUnmount(() => {
  if (savedResetTimer) {
    clearTimeout(savedResetTimer)
    savedResetTimer = undefined
  }
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = undefined
  }
})

/**
 * 关闭前先落盘队列中的修改（设置页优化计划定式）。保存失败时不静默关闭——
 * 队列与表单随组件卸载会丢失未保存更改（§5：失败保留现场、原因和重试），
 * 保持打开，由用户重试或显式「放弃更改并关闭」。
 */
async function handleClose() {
  await flushSave()
  if (pendingPatch) {
    return
  }
  emit('close')
}

/**
 * 开关切换需要立即生效（如关闭输入补全后 ChatPanel 立即停用），
 * 延后一个宏任务等 watch 先把本次修改并入队列，再整体 flush。
 */
function handleSaveImmediately() {
  setTimeout(() => {
    void flushSave()
  }, 0)
}

/** 显式放弃未保存的更改并关闭：保存失败被拦截时的逃生口 */
function discardAndClose() {
  pendingPatch = null
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = undefined
  }
  emit('close')
}

function retrySave() {
  if (saveState.value === 'error') {
    void flushSave()
  }
}

/**
 * 保存配置后同步到 projectStore.currentProject.config。
 *
 * settingsStore 与 projectStore 各持有一份配置副本，若不同步，ChatPanel 读 projectStore 侧
 * 会拿到过期数据（如输入补全开关刚打开，ChatPanel 却读不到 enabled）。
 */
function syncCurrentProjectConfig(saved: ProjectConfigView | null) {
  if (saved) {
    projectStore.updateCurrentProjectConfig(saved)
  }
}

function mergePendingPatch(
  current: ProjectConfigPatch | null,
  next: ProjectConfigPatch,
): ProjectConfigPatch {
  if (!current) {
    return next
  }

  const merged: ProjectConfigPatch = { ...current }

  for (const key of Object.keys(next) as Array<keyof ProjectConfigPatch>) {
    const nextGroup = next[key]
    if (nextGroup === undefined) {
      continue
    }

    const currentGroup = current[key]
    merged[key] =
      currentGroup && typeof currentGroup === 'object'
        ? ({ ...(currentGroup as object), ...(nextGroup as object) } as never)
        : (nextGroup as never)
  }

  return merged
}

function restoreTab(): SettingsTab {
  try {
    const stored = window.localStorage.getItem(TAB_STORAGE_KEY)
    if (stored && TABS.some((tab) => tab.key === stored)) {
      return stored as SettingsTab
    }
  } catch {
    // localStorage 不可用时回退默认 tab
  }

  return 'llm'
}
</script>

<template>
  <BaseModal
    :is-open="true"
    content-class="flex h-[min(88dvh,44rem)] w-full max-w-4xl flex-col overflow-hidden rounded-lg bg-white shadow-xl"
    aria-labelledby="settings-title"
    @close="handleClose"
  >
    <!-- 顶栏：标题 + 关闭 -->
    <header class="flex shrink-0 items-center justify-between border-b border-gray-200 px-5 py-4 pointer-coarse:py-3">
      <h2 id="settings-title" class="text-lg font-semibold text-gray-900">项目设置</h2>
      <Tooltip text="关闭">
        <button
          type="button"
          aria-label="关闭"
          :class="[TOUCH_ICON_BUTTON_20, 'cursor-pointer rounded-lg p-1 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-700']"
          @click="handleClose"
        >
          <AppIcon name="x" :size="20" class="h-5 w-5" />
        </button>
      </Tooltip>
    </header>

    <!-- 主体：左侧竖排导航 + 右侧滚动内容 -->
    <div class="flex min-h-0 flex-1 flex-col md:flex-row">
      <!-- 窄屏：横向页签条，超出屏宽可横滑，切页签时自动滚到当前页签（移动端 UI 适配计划 §5.3）；
           触屏下页签行高 44px（TOUCH_MIN_HEIGHT）。宽屏：左侧竖排 -->
      <nav
        ref="tabBar"
        class="flex shrink-0 gap-1 overflow-x-auto overscroll-contain border-b border-gray-200 bg-gray-50 p-2 md:w-44 md:flex-col md:border-r md:border-b-0"
        aria-label="设置分类"
      >
        <button
          v-for="tab in TABS"
          :key="tab.key"
          type="button"
          :class="[
            TOUCH_MIN_HEIGHT,
            'shrink-0 cursor-pointer rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors',
            activeTab === tab.key
              ? 'bg-white text-gray-900 shadow-sm'
              : 'text-gray-500 hover:bg-white hover:text-gray-800',
          ]"
          :aria-current="activeTab === tab.key ? 'true' : undefined"
          @click="activeTab = tab.key"
        >
          {{ tab.label }}
        </button>
      </nav>

      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5">
        <LlmSettingsPanel v-if="activeTab === 'llm'" :form="llmForm" />
        <EmbeddingSettingsPanel v-else-if="activeTab === 'embedding'" :form="embeddingForm" />
        <RerankSettingsPanel
          v-else-if="activeTab === 'rerank'"
          :form="rerankForm"
          @save-immediately="handleSaveImmediately"
        />
        <CompletionSettingsPanel
          v-else-if="activeTab === 'completion'"
          :form="completionForm"
          @save-immediately="handleSaveImmediately"
        />
        <SearchSettingsPanel v-else-if="activeTab === 'search'" :form="searchForm" />
        <ElementManagerSettingsPanel
          v-else-if="activeTab === 'element-manager'"
          :form="elementManagerForm"
          :project-id="projectId"
          @save-immediately="handleSaveImmediately"
        />
        <ProjectSettingsPanel v-else :form="projectForm" />
      </div>
    </div>

    <!-- 底栏：自动保存状态（待保存/保存中/已保存/失败可重试）+ 关闭 -->
    <footer class="flex shrink-0 items-center justify-between border-t border-gray-200 px-5 py-4">
      <p
        class="text-xs"
        :class="{
          'text-gray-400': saveState === 'idle',
          'text-gray-500': saveState === 'pending' || saveState === 'saving',
          'text-green-600': saveState === 'saved',
          'cursor-pointer font-medium text-red-600 hover:text-red-700': saveState === 'error',
          TOUCH_MIN_HEIGHT: saveState === 'error',
        }"
        :role="saveState === 'error' ? 'button' : undefined"
        @click="retrySave"
      >
        <span v-if="saveState === 'idle'">更改会自动保存</span>
        <span v-else-if="saveState === 'pending'">更改待保存…</span>
        <span v-else-if="saveState === 'saving'">保存中…</span>
        <span v-else-if="saveState === 'saved'">已自动保存</span>
        <span v-else>自动保存失败，点击重试</span>
      </p>
      <div class="flex items-center gap-3">
        <button
          v-if="saveState === 'error'"
          type="button"
          :class="[
            TOUCH_MIN_HEIGHT,
            'cursor-pointer rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50',
          ]"
          data-testid="settings-discard-close"
          @click="discardAndClose"
        >
          放弃更改并关闭
        </button>
        <button
          type="button"
          :class="[
            TOUCH_MIN_HEIGHT,
            'cursor-pointer rounded-lg bg-black px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-800',
          ]"
          @click="handleClose"
        >
          关闭
        </button>
      </div>
    </footer>
  </BaseModal>
</template>
