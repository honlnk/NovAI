<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ProjectFileNodeView, SkillView } from '@novai/core/services/types'
import { imageInputToDataUrl } from '@novai/core/services/attachment-service'
import { checkElementReminder, markElementReminderShown } from '@novai/core/services/element-reminder-service'
import { useChatStore } from '../../stores/chat'
import {
  isTouchPrimaryInput,
  resolveSubmitMode,
  shouldBlockImeDefault,
  shouldConfirmPopupOnEnter,
} from '../../composables/keyboard'
import { useInlineCompletion } from '../../composables/useInlineCompletion'
import { useChatFollow } from '../../composables/useChatFollow'
import { useComposerBridge } from '../../composables/useComposerBridge'
import { attachmentInputs, useComposerAttachments, type ComposerAttachment } from '../../composables/useComposerAttachments'
import { useToast } from '../../composables/useToast'
import { useProjectStore } from '../../stores/project'
import AppIcon from '../ui/AppIcon.vue'
import { TOUCH_PRIMARY_BUTTON, TOUCH_ICON_BUTTON_20, TOUCH_MIN_HEIGHT } from '../ui/touch-target'
import Tooltip from '../ui/Tooltip.vue'
import MessageItem from '../chat/MessageItem.vue'
import ComposerAttachmentStrip from '../chat/ComposerAttachmentStrip.vue'
import ImageLightbox from '../chat/ImageLightbox.vue'
import type { LightboxImage } from '../chat/lightbox-image'
import PermissionPresetPicker from '../chat/PermissionPresetPicker.vue'
import QueueDock from '../chat/QueueDock.vue'
import SelectionChip from '../chat/SelectionChip.vue'
import OutlineCommandPopover from '../chat/OutlineCommandPopover.vue'
import SkillCommandPopover from '../chat/SkillCommandPopover.vue'
import {
  registerTextRefs,
  rescanTextRefs,
  TextRefNode,
  type TextRefLexicon,
} from '../chat/text-ref'
import GhostTextOverlay from '../chat/GhostTextOverlay.vue'
import { fitComposerHeight } from '../chat/composer-height'
import ToolCallRow from '../chat/ToolCallRow.vue'
import TurnProcessGroup from '../chat/TurnProcessGroup.vue'
import WriteActionTakeover from '../chat/WriteActionTakeover.vue'
import QuestionTakeover from '../chat/QuestionTakeover.vue'
import SlashCommandMenu from '../chat/SlashCommandMenu.vue'
import {
  bareSlashCommandHint,
  expandSlashCommand,
  matchLocalSlashCommand,
  matchLocalSlashCommandWithArgs,
  SLASH_COMMANDS,
  slashCommandDraftText,
  type SlashCommandId,
} from '../../constants/slash-commands'
import { expandSkillMentions } from '../../constants/skill-mention'
import type { ChatRenderItem } from '../../stores/chat-render'
import { AGENT_ROLE_META } from '../../constants/agent-roles'
import { composerPlaceholder } from '../../constants/composer-copy'
import { REPO_URL } from '../../constants/repo'
import { ATTACHMENT_ACCEPT, ATTACHMENT_COPY, rejectionSummary } from '../../utils/composer-attachments'
import type { PermissionPreset } from '@novai/core/types/project'
import type { ReasoningEffort } from '@novai/core/types/ai'
import type { FileAttachmentRef, ImageAttachmentRef } from '@novai/core/types/chat'

import ReasoningEffortPicker from '../chat/ReasoningEffortPicker.vue'
import { reasoningEffortLabel, reasoningEffortOptions } from '../../constants/reasoning-efforts'

/** 选中引用的数据结构，与 ContentPanel emit 的 selectQuote payload 一致 */
type SelectionQuote = {
  path: string
  name: string
  text: string
}

const props = defineProps<{
  projectId: string
  isSidebarOpen: boolean
  isContentPanelOpen: boolean
  quote: SelectionQuote | null
  /** 写作大纲列表（prompts/outlines/*.md），供 @ 指令选择 **/
  outlines: ProjectFileNodeView[]
  /** 当前激活的大纲路径，null 表示未激活 **/
  activeOutlinePath: string | null
  /** 合格技能列表（#点名弹层与发送展开用，broken 不参与；技能包 §3.3） */
  skills: SkillView[]
}>()

const emit = defineEmits<{
  toggleSidebar: []
  toggleContentPanel: []
  /** 展开右侧内容面板（只开不收；点气泡里的附件文件标签时用） */
  openContentPanel: []
  clearQuote: []
  /** 切换激活大纲，path 为 null 表示关闭 **/
  changeOutline: [path: string | null]
  /** 打开右侧内容面板的写入确认审阅（§8：聊天区只留标记与返回入口） */
  openConfirmReview: []
}>()

const chatStore = useChatStore()
const toast = useToast()
const projectStore = useProjectStore()
const messagesContainer = ref<HTMLDivElement | null>(null)

/** 会话角色展示元数据（直聊横幅 + 输入框 placeholder 用；主角色无特化展示） */
const roleMeta = computed(() =>
  chatStore.sessionView?.agent && chatStore.sessionView.agent !== 'main'
    ? AGENT_ROLE_META[chatStore.sessionView.agent]
    : null,
)
/** 输入框占位：按「空闲／运行中」与「鼠标键盘／触屏」切换文案（见 constants/composer-copy.ts） */
const inputPlaceholder = computed(() =>
  composerPlaceholder({
    running: chatStore.isRunning,
    touch: isTouchPrimaryInput(),
    rolePlaceholder: roleMeta.value?.inputPlaceholder,
  }),
)
/** Lexical 编辑器宿主（contenteditable 根元素；富文本化 W1 起 textarea 退役） */
const editorHostRef = ref<HTMLDivElement | null>(null)

// 编辑器桥：Lexical 是草稿唯一真值，draft 是纯文本投影（onTextChange 等价旧 @input 回调：
// 自适应高度 + 指令检测 + 补全调度；selection-only 更新不触发，与旧 textarea 行为一致）。
// 触屏（主输入设备为触摸，`(pointer: coarse)`，移动端 UI 适配计划 §1.1）上软键盘的回车是换行键：
// enterInsertsLineBreak 让命令层不再吞掉裸回车（否则换行键按了没反应），放行给编辑器插入换行；
// 发送、排队发送、插话、停止走工具行按钮，Ctrl/Cmd+Enter 仍是插话（外接键盘照常可用）。
const composer = useComposerBridge({
  nodes: [TextRefNode],
  enterInsertsLineBreak: isTouchPrimaryInput,
  onTextChange: () => {
    autoResizeEditor()
    detectCommands()
    scheduleInlineCompletion()
  },
  // 粘贴带文件（D15）：文件进预览条，同时有的文字照常插入编辑器
  onPasteFiles: (files) => {
    void handleFilesAdded(files)
  },
})
const { draft } = composer

// ===== 附件（图片与文件上传计划 §6.2）=====
/** 附件入口只给主智能体会话（D5），且要等附件策略取到（限额数值来自策略） */
const attachmentsEnabled = computed(() => roleMeta.value === null && chatStore.attachmentPolicy !== null)
const supportsImages = computed(() => chatStore.attachmentPolicy?.supportsImageInput ?? false)
const attachments = useComposerAttachments({
  limits: () => chatStore.attachmentPolicy?.limits,
  supportsImages: () => supportsImages.value,
})
/** 文件拖到输入卡片上（放下即添加） */
const isDraggingOver = ref(false)
const fileInputRef = ref<HTMLInputElement | null>(null)
/** 原图浮层正在看的图（气泡里的或预览条里的；null 关闭） */
const lightboxImage = ref<LightboxImage | null>(null)
/**
 * 发送条件：草稿非空，或预览条里有附件（D8 只有附件也能发）。
 * 有图片还在处理、或当前模型不支持图片而预览条里有图时不能发。
 */
const canSend = computed(() => draft.value.trim() !== '' || !attachments.isEmpty.value)
const sendBlocked = computed(() => !canSend.value || attachments.isProcessing.value || attachments.imageUnsupported.value)
const sendButtonTitle = computed(() => {
  if (attachments.imageUnsupported.value) return ATTACHMENT_COPY.removeImageHint
  if (attachments.isProcessing.value) return ATTACHMENT_COPY.processing
  if (chatStore.isRunning) return '排队发送：当前任务跑完后作为新一轮执行（Ctrl/Cmd+Enter 插话）'
  return '发送'
})

function openFilePicker() {
  fileInputRef.value?.click()
}

/** 三个入口（按钮、粘贴、拖放）收到的文件都走这里：添加，没添加成功的汇总成一条提示 */
async function handleFilesAdded(files: File[]) {
  if (!attachmentsEnabled.value || files.length === 0) return
  const summary = rejectionSummary(await attachments.addFiles(files))
  if (summary) {
    showLocalCommandNotice(summary)
  }
}

async function handleFileInputChange(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  // 清掉选择：同一个文件再选一次仍会触发 change
  input.value = ''
  await handleFilesAdded(files)
}

function isFileDrag(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes('Files') ?? false
}

function handleDragEnter(event: DragEvent) {
  if (!isFileDrag(event)) return
  event.preventDefault()
  if (attachmentsEnabled.value) isDraggingOver.value = true
}

function handleDragOver(event: DragEvent) {
  if (!isFileDrag(event)) return
  // 不阻止默认行为，浏览器会打开放下的文件（离开应用）；能收附件的会话才高亮
  event.preventDefault()
  if (attachmentsEnabled.value) isDraggingOver.value = true
}

/** 在卡片内部子元素之间移动时也会触发 dragleave：只有真正离开卡片才取消高亮 */
function handleDragLeave(event: DragEvent) {
  const card = event.currentTarget as HTMLElement | null
  if (card && event.relatedTarget instanceof Node && card.contains(event.relatedTarget)) return
  isDraggingOver.value = false
}

async function handleDrop(event: DragEvent) {
  isDraggingOver.value = false
  if (!isFileDrag(event)) return
  event.preventDefault()
  await handleFilesAdded(Array.from(event.dataTransfer?.files ?? []))
}

/**
 * 点气泡里的文件标签：在右侧内容面板里以只读方式打开（D13）。
 * 面板收起时先展开——打开文件只换内容，不管面板可见性；只读由面板判定（参考文件不在可编辑范围）。
 */
function handleOpenAttachmentFile(file: FileAttachmentRef) {
  emit('openContentPanel')
  void projectStore.openFile(file.path)
}

/** 点气泡里的缩略图（D13）：图已经落盘，浮层按会话读原图 */
function openSentImage(image: ImageAttachmentRef) {
  lightboxImage.value = { kind: 'sent', image }
}

/** 点预览条里的缩略图：图还没落盘（D12），浮层直接显示内存里的内容，不用先发送 */
function previewComposerImage(item: ComposerAttachment) {
  if (item.type !== 'image' || !item.input || item.input.type !== 'image') return
  lightboxImage.value = { kind: 'composer', fileName: item.fileName, dataUrl: imageInputToDataUrl(item.input) }
}

// token 高亮词表（W3）：斜杠命令取 labels（含 '/' 前缀），大纲取 '@' + 展示名（与弹层查询口径一致），
// 技能取 '#' + 文件夹名（#点名，技能包 §3.3）
const textRefLexicon = computed<TextRefLexicon>(() => ({
  slash: SLASH_COMMANDS.map((entry) => entry.label),
  outline: props.outlines.map((node) => `@${node.name.replace(/\.md$/i, '')}`),
  skill: skillNames.value.map((name) => `#${name}`),
}))
/** registerTextRefs 注销句柄（onMounted 注册，onBeforeUnmount 注销） */
let unregisterTextRefs: (() => void) | null = null

// 用户已请求停止、正在等待当前工具完成
const isStopping = computed(() => chatStore.isStopping)

/** 当前写工具权限档位（输入区入口显示 + 选择器勾选） */
const currentPermissionPreset = computed(
  () => projectStore.currentProject?.config.settings.permissionPreset ?? 'chapter-material',
)

/** 切换权限档位：与设置页同一条 updateConfig 写回链路，下一轮起按新档判定 */
function handlePermissionPresetSelect(preset: PermissionPreset) {
  void projectStore.changePermissionPreset(props.projectId, preset)
}

/** 当前思考强度档位与可选档位（按协议 × 方言过滤，思考强度计划 D3；未配置按 off 显示） */
const currentReasoningEffort = computed(
  () => projectStore.currentProject?.config.llm.reasoningEffort ?? 'off',
)
const reasoningEffortOptionList = computed(() => {
  const llm = projectStore.currentProject?.config.llm
  return reasoningEffortOptions(llm?.protocol ?? 'openai', llm?.baseUrl ?? '')
})
const currentReasoningEffortLabel = computed(() => reasoningEffortLabel(currentReasoningEffort.value))

/** 切换思考档位：updateConfig 写回，下一轮请求起生效 */
function handleReasoningEffortSelect(effort: ReasoningEffort) {
  void projectStore.changeReasoningEffort(props.projectId, effort)
}

// 最新一条 change-summary 的 id（该面板默认展开文件列表，历史轮折叠成标题行）
const lastChangeSummaryId = computed(() => {
  for (let index = chatStore.messages.length - 1; index >= 0; index -= 1) {
    const message = chatStore.messages[index]
    if (message.role === 'system' && message.kind === 'change-summary') {
      return message.id
    }
  }
  return null
})

/** QueueDock 空草稿 + Ctrl/Cmd+Enter：把全部排队消息逐条升级为插话（dsh 增强项） */
async function steerAllQueued() {
  for (const message of chatStore.queue) {
    if (message.placement === 'queued') {
      try {
        await chatStore.steerQueuedMessage(message.id)
      } catch (error) {
        // 首条失败即停：剩余排队项原样保留（§5 失败保留原文），原因就地报出
        toast.error(`插话失败：${error instanceof Error ? error.message : '未知错误'}`)
        return
      }
    }
  }
}

/* ---------- 本地命令反馈（§3.2）：压缩防重复 + 行内提示（草稿保留在输入框） ---------- */

/** 压缩在途标记（本地命令独立防重复）：在途再发不重复执行，仅提示 */
const compactInFlight = ref(false)
/** 输入区附近的行内提示（非法命令/参数、压缩在途等）；草稿不动 */
const localCommandNotice = ref<string | null>(null)
let localCommandNoticeTimer: ReturnType<typeof setTimeout> | null = null

/* ---------- 写入确认分流（§8） ---------- */
// 队首为 create/edit → 右侧内容面板审阅，聊天区只留等待标记与返回入口；
// 队首为 rename/delete → 原输入卡片位置紧凑接管（编辑器隐藏但挂载，草稿保留）
const structureConfirmation = computed(() => {
  const head = chatStore.pendingConfirmation
  if (!head) return null
  return head.confirmation.kind === 'rename' || head.confirmation.kind === 'delete' ? head : null
})
const confirmFileName = computed(() => {
  const head = chatStore.activeWriteConfirmation
  const kind = head?.confirmation.kind
  if (!head || (kind !== 'create' && kind !== 'edit')) return ''
  const path = head.confirmation.path
  return path.split('/').pop() ?? path
})
const confirmKindLabel = computed(() => {
  const kind = chatStore.activeWriteConfirmation?.confirmation.kind
  return kind === 'create' ? '新建' : '编辑'
})

function showLocalCommandNotice(message: string) {
  localCommandNotice.value = message
  if (localCommandNoticeTimer) {
    clearTimeout(localCommandNoticeTimer)
  }
  // 提示 5 秒后自动淡出（草稿仍保留在输入框，用户可直接修改重发）
  localCommandNoticeTimer = setTimeout(() => {
    localCommandNotice.value = null
    localCommandNoticeTimer = null
  }, 5000)
}

/* ---------- QueueDock 操作失败反馈（§5：队列行就地区分失败，原文保留） ---------- */async function handleQueueEdit(id: string, text: string, displayLabel?: string) {  try {
    await chatStore.editQueuedMessage(id, text, displayLabel)
  } catch (error) {
    toast.error(`排队消息编辑失败：${error instanceof Error ? error.message : '未知错误'}`)
  }
}

async function handleQueueRemove(id: string) {
  try {
    await chatStore.removeQueuedMessage(id)
  } catch (error) {
    toast.error(`排队消息撤回失败：${error instanceof Error ? error.message : '未知错误'}`)
  }
}

async function handleQueueSteer(id: string) {
  try {
    await chatStore.steerQueuedMessage(id)
  } catch (error) {
    toast.error(`升级插话失败：${error instanceof Error ? error.message : '未知错误'}`)
  }
}

/** v-for key 统一入口（vue-tsc 对 :key 内联三元 narrowing 不稳，收在函数里） */
function renderItemKey(item: ChatRenderItem): string {
  if (item.kind === 'process-group') {
    return `group-${item.id}`
  }
  if (item.kind === 'tool-row') {
    return `tool-${item.id}`
  }
  return item.message.id
}

// ===== 输入框 AI 补全（FIM ghost text） =====
const completionConfig = computed(() => projectStore.currentProject?.config.completion)
const { suggestion: completionSuggestion, scheduleCompletion, acceptNextSegment, clearSuggestion } = useInlineCompletion()
/** 补全是否处于可显示状态（开启 + 有建议 + 非运行中） */
const isCompletionVisible = computed(
  () => !!completionConfig.value?.enabled && completionSuggestion.value.length > 0 && !chatStore.isRunning,
)

/**
 * 行内建议合流（入口重构 W1）：斜杠裸发提示优先于 FIM 补全——命令刚落下、
 * 参数未补时给确定性引导，用户开始补参数后裸发形态不再匹配，FIM 自然接管。
 * Tab 采纳 / Esc 丢弃交互仍只属于 FIM（isCompletionVisible），裸发提示纯展示。
 */
const inlineSuggestion = computed(
  () => bareSlashCommandHint(draft.value) || (isCompletionVisible.value ? completionSuggestion.value : ''),
)

// ===== 跟随语义：仅当用户停留在底部时才自动吸底；上翻读历史即退出跟随，此后新输出不再拽人。
// 贴底判定的容差、挂载后回到底部都收在 useChatFollow =====
const { isFollowing, hasNewBelow, syncFollowState, scrollToBottom, followAndScrollToBottom } =
  useChatFollow(messagesContainer)

// ===== 历史翻页（借鉴 dsh：滚动到顶自动加载 + 位置锚定） =====
/** 距顶多少 px 内触发向前翻页 */
const OLDER_LOAD_THRESHOLD_PX = 200
/** prepend 在途标志：阻止尾部签名 watch 把翻页误判为新消息而吸底 */
const isPrepending = ref(false)

/**
 * 滚动监听：先如实刷新跟随状态，再做翻页判定——
 * 距顶 200px 内且还有更早历史时自动向前翻一页。
 * 锚定用 scrollHeight 差值法：prepend 后内容整体下移，按新增高度回推 scrollTop，
 * 阅读位置不跳动。loadingOlder 与 isPrepending 双重防重入；恢复后仍在阈值内时
 * scroll 事件会自然再触发（逐页连续上翻），不会失控级联——一页 100 条的高度
 * 通常远超阈值，恢复后的位置已在阈值之外。
 */
async function handleMessagesScroll() {
  const container = messagesContainer.value
  if (!container) return
  syncFollowState()
  if (container.scrollTop >= OLDER_LOAD_THRESHOLD_PX) return
  if (!chatStore.hasMoreHistory || chatStore.loadingOlder || isPrepending.value) return

  const previousHeight = container.scrollHeight
  const previousTop = container.scrollTop
  isPrepending.value = true
  try {
    const loaded = await chatStore.loadOlderHistory()
    if (!loaded) return
    await nextTick()
    if (messagesContainer.value) {
      messagesContainer.value.scrollTop =
        messagesContainer.value.scrollHeight - previousHeight + previousTop
    }
  } finally {
    isPrepending.value = false
  }
}

/**
 * 尾部签名：条数 + 末条文本长度。流式 delta 只长文本不改条数，
 * 单靠 length 观察不到「尾部还在长」，签名把两类变化合并成一个标量。
 */
const tailSignature = computed(() => {
  const messages = chatStore.messages
  const last = messages[messages.length - 1]
  const lastTextLength = last && last.kind === 'text' ? last.text.length : 0
  return `${messages.length}:${lastTextLength}`
})

// 新内容到达（新消息/流式增长）：仅跟随中吸底，用户上翻读历史时不拽人
watch(tailSignature, () => {
  // prepend 旧历史不是新消息：位置由 handleMessagesScroll 锚定，不吸底
  if (isPrepending.value) return
  if (!isFollowing.value) {
    hasNewBelow.value = true
    return
  }
  scrollToBottom()
})

// 切换会话也吸底：窗口化后两个长会话的窗口等长（都恰好 100 条），
// 只靠尾部签名区分不出切换，会停留在上一个会话的阅读位置；
// 同时重置跟随，避免上个会话「上翻读历史」的状态泄漏到新会话
watch(
  () => chatStore.activeSessionId,
  () => {
    followAndScrollToBottom()
  },
)


/**
 * 发送（输入框运行中解禁，dsh 风）：mode 'queue' = Enter 语义（空闲直接发送 / 运行中排队），
 * 'steer' = Ctrl/Cmd+Enter 插话。失败时草稿填回输入框。
 */
async function handleSend(mode: 'queue' | 'steer' = 'queue') {
  // 组字期（含 Safari 尾窗）不抢键：此刻清空编辑器会与未提交的组字 DOM 文本竞态，
  // 产生残行/丢字；组字提交后用户再次发送即可（键盘路径已在 handleKeydown 拦截）
  if (composer.isCompositionActive() || attachments.isProcessing.value || attachments.imageUnsupported.value) return

  // 失败回填用未 trim 的原文（§3.1：失败保留用户原文）；发送内容仍取 trim 后文本
  const rawDraft = draft.value
  const draftText = rawDraft.trim()
  // 草稿非空，或预览条里有附件才能发（只有附件没写字时正文是空的，D8）
  if (!draftText && attachments.isEmpty.value) return

  clearSuggestion()
  // 本地斜杠命令拦截（最优先，先于提问改道）：/压缩上下文 等客户端动作是显式操作，
  // 不会是对提问卡的自由文本回答；不发送消息，失败时草稿填回供稍后重试
  const localAction = matchLocalSlashCommand(draftText)
  if (localAction === 'compact-context') {
    // 本地命令独立防重复（§3.2）：压缩在途时不重复执行，草稿保留供重试
    if (compactInFlight.value) {
      showLocalCommandNotice('正在压缩上下文，请等当前压缩完成')
      return
    }
    composer.setDraft('')
    compactInFlight.value = true
    try {
      await chatStore.compactActiveSession()
    } finally {
      compactInFlight.value = false
    }
    return
  }
  // 本地命令带参数（§3.2「非法命令或参数」）：不静默退化为普通长提示——
  // 在输入区附近说明原因并保留草稿
  const localCommandWithArgs = matchLocalSlashCommandWithArgs(draftText)
  if (localCommandWithArgs) {
    showLocalCommandNotice(`${localCommandWithArgs.label} 不接受参数，请去掉命令后的文字后直接发送`)
    return
  }
  // 等待提问期间输入区已整体被提问接管（§8），普通发送路径不可达：
  // 回答只在提问接管面板里显式提交，普通输入不再隐式把发送当成答案
  // 斜杠命令前缀拦截（W3 D6）：行首命中的命令文本替换为驱动 prompt 全文，
  // 其后参数原样保留；不在行首的命令文本视作正文，不替换。
  // #技能 点名（技能包 §3.3）：命中的 #技能名 汇总为一句追加在斜杠展开结果之后，
  // 要求模型先 LoadSkill 再完成请求——提示式，core 不改。
  // 显示/指令分离（§3.2）：实际发生任一展开时把用户原草稿作为 displayLabel 随消息
  // 入队——气泡、队列与自动标题显示原草稿，内部 prompt 与点名句不外露。
  const message = expandSkillMentions(expandSlashCommand(draftText), skillNames.value)
  const displayLabel = message === draftText ? undefined : draftText
  // 发送前快照引用文本（发送过程中 chip 可能被清除）
  const quoteText = props.quote?.text
  // 清空走桥（onTextChange 会顺带重置高度与指令状态）
  composer.setDraft('')
  // 附件整条拿走（预览条清空）；发送失败时原样放回（D12）
  const sending = attachments.takeAll()

  // 自己发消息恒吸底：发送即「要看最新输出」的显式意图
  followAndScrollToBottom()
  const ok = await chatStore.sendMessage(message, quoteText, mode, displayLabel, attachmentInputs(sending))
  if (ok) {
    // 发送成功后清除引用 chip
    emit('clearQuote')
  } else {
    // 发送失败草稿恢复：填回未 trim 的用户原草稿（dsh restoreFailedDrafts 简化版；
    // 填回的是用户输入的草稿而非替换后的 prompt 全文）
    composer.setDraft(rawDraft)
    attachments.restore(sending)
  }
}

function handleStop() {
  chatStore.abortRun()
}

function handleKeydown(event: KeyboardEvent) {
  // IME 组字期（含 Safari compositionend 后 10ms 尾窗，dsh keymap 三条件）一切按键
  // 放行给输入法/浏览器——补全采纳、菜单导航、发送均不抢键；但 Enter 的
  // contenteditable 默认行为（插入新段落）必须吞掉，否则组字期/尾窗的 Enter 会在
  // 编辑器里留下游离空段（「发送残行」根因，交互优化计划 §3.1）
  if (composer.isComposing(event)) {
    if (shouldBlockImeDefault(event)) {
      event.preventDefault()
    }
    return
  }
  // 输入框 AI 补全交互（最高优先级，贴近光标）：
  // - Tab 接受建议的首个分词单位；Esc 丢弃剩余建议
  // - 仅当 ghost text 可见时拦截，避免吞掉其他场景的 Tab/Esc
  if (isCompletionVisible.value) {
    if (event.key === 'Tab') {
      event.preventDefault()
      acceptCompletionSegment()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      clearSuggestion()
      return
    }
  }
  // 斜杠命令菜单 / @大纲 / #技能 弹层打开时：拦截导航键交给菜单。
  // 回车确认只在鼠标键盘下生效——触屏上这些菜单用点按选择，回车仍是换行键（shouldConfirmPopupOnEnter）
  const submitOptions = { touch: isTouchPrimaryInput() }
  if (isSlashMenuOpen.value && slashMenuRef.value) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      slashMenuRef.value.moveDown()
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      slashMenuRef.value.moveUp()
      return
    }
    if (shouldConfirmPopupOnEnter(event, submitOptions)) {
      event.preventDefault()
      slashMenuRef.value.confirm()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      isSlashMenuOpen.value = false
      return
    }
  }
  // @大纲 弹层打开时：拦截导航键交给弹层
  if (isOutlineCommandOpen.value && outlinePopoverRef.value) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      outlinePopoverRef.value.moveDown()
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      outlinePopoverRef.value.moveUp()
      return
    }
    if (shouldConfirmPopupOnEnter(event, submitOptions)) {
      event.preventDefault()
      outlinePopoverRef.value.confirm()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      handleCloseOutlineCommand()
      return
    }
  }
  // #技能 弹层打开时：拦截导航键交给弹层
  if (isSkillCommandOpen.value && skillPopoverRef.value) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      skillPopoverRef.value.moveDown()
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      skillPopoverRef.value.moveUp()
      return
    }
    if (shouldConfirmPopupOnEnter(event, submitOptions)) {
      event.preventDefault()
      skillPopoverRef.value.confirm()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      handleCloseSkillCommand()
      return
    }
  }
  // 发送模式（dsh resolveSubmitMode）：Enter = 发送/排队，Ctrl/Cmd+Enter = 插话，
  // Shift+Enter 换行（contenteditable 的默认行为是产生段落，交给 Lexical）；
  // 触屏上裸 Enter 同样换行（不发送、不排队），Ctrl/Cmd+Enter 仍是插话；
  // 空草稿 + Ctrl/Cmd+Enter = 全部排队消息逐条插话
  const submitMode = resolveSubmitMode(event, submitOptions)
  if (submitMode) {
    event.preventDefault()
    if (submitMode === 'steer' && !canSend.value) {
      void steerAllQueued()
      return
    }
    handleSend(submitMode === 'steer' ? 'steer' : 'queue')
    return
  }
  // Shift+Enter 换行：默认行为即可（Lexical insertParagraph），无需处理
}

/** 编辑区自适应高度：与旧 textarea 同语义（auto → scrollHeight 钳上限），量完保住滚动位置 */
function autoResizeEditor() {
  const host = editorHostRef.value
  if (host) fitComposerHeight(host)
}

/**
 * 调度输入补全。命令菜单 / @大纲 / #技能弹层打开时不调度，避免与这些交互冲突。
 */
function scheduleInlineCompletion() {
  if (isSlashMenuOpen.value || isOutlineCommandOpen.value || isSkillCommandOpen.value) {
    clearSuggestion()
    return
  }
  const cursor = composer.caretOffset() ?? draft.value.length
  scheduleCompletion(draft.value, cursor, completionConfig.value)
}

/**
 * 接受建议的首个分词单位：在光标处插入（ghost 场景光标恒在末尾），
 * 光标随插入后移；插入触发 onTextChange → 高度重置 + 补全重调度由桥接管。
 */
function acceptCompletionSegment() {
  const { accepted, hasMore } = acceptNextSegment()
  if (accepted) {
    composer.insertAtCaret(accepted)
  }
  if (!hasMore) {
    // 建议已吃完，基于新内容重新调度一次（可能续出下一段）
    scheduleInlineCompletion()
  }
}

// ===== R4：@大纲 指令检测 =====

/** @大纲 弹层是否打开 */
const isOutlineCommandOpen = ref(false)
/** @ 后的筛选词 */
const outlineQuery = ref('')
/** 弹层组件引用（键盘导航用） */
const outlinePopoverRef = ref<InstanceType<typeof OutlineCommandPopover> | null>(null)

/**
 * 匹配光标前最近的 @ 指令。
 * 规则：@ 前是行首或空白，@ 后到光标间不含空格/换行/@。
 * 捕获组即筛选词（可能为空字符串）。
 */
const OUTLINE_COMMAND_RE = /(?:^|\s)@([^\s@]*)$/

/**
 * 选中大纲后：清除输入框里的 @token（含筛选词），激活大纲，关闭弹层。
 * token 清除走桥的 replaceTokenBeforeCaret（边界空白保留、光标落替换处并聚焦）。
 */
function handleSelectOutline(path: string) {
  composer.replaceTokenBeforeCaret(OUTLINE_COMMAND_RE)
  isOutlineCommandOpen.value = false
  outlineQuery.value = ''
  emit('changeOutline', path)
}

function handleCloseOutlineCommand() {
  isOutlineCommandOpen.value = false
}

// ===== #技能 点名弹层（技能包 UI/UX 施工计划 §3.3） =====

/** #技能 弹层是否打开（无技能时也弹——弹层内显示「还没有技能」引导去左侧获取） */
const isSkillCommandOpen = ref(false)
/** # 后的筛选词 */
const skillQuery = ref('')
/** 弹层组件引用（键盘导航用） */
const skillPopoverRef = ref<InstanceType<typeof SkillCommandPopover> | null>(null)

/** 技能名单（发送展开、QueueDock 重推导与词表共用同一投影） */
const skillNames = computed(() => props.skills.map((skill) => skill.name))

/**
 * 匹配光标前最近的 # 点名前缀。规则与 @大纲/斜杠同构：# 前是行首或空白，
 * # 后到光标间不含空格/换行/#（`##` Markdown 标题因 # 紧跟 # 不误触；
 * `# 标题` 因 # 后紧跟空格天然不匹配）。
 */
const SKILL_COMMAND_RE = /(?:^|\s)#([^\s#]*)$/

/**
 * 选中技能后（§3.3）：把光标前的 `#筛选词` 替换为 `#技能名 `（尾随空格收口
 * token，弹层随之关闭），用户可继续补需求；发送链路的 expandSkillMentions
 * 负责 #标签 的点名句展开。
 */
function handleSelectSkill(name: string) {
  composer.replaceTokenBeforeCaret(SKILL_COMMAND_RE, `#${name} `)
  isSkillCommandOpen.value = false
  skillQuery.value = ''
}

function handleCloseSkillCommand() {
  isSkillCommandOpen.value = false
}

// ===== 斜杠命令菜单 =====

/** 斜杠命令菜单是否打开（输入 / 后弹出命令列表） */
const isSlashMenuOpen = ref(false)
/** / 后的筛选词 */
const slashQuery = ref('')
/** 斜杠命令菜单组件引用（键盘导航用） */
const slashMenuRef = ref<InstanceType<typeof SlashCommandMenu> | null>(null)

/**
 * 匹配光标前最近的 / 命令前缀。
 * 规则与 @大纲 同构：/ 前是行首或空白，/ 后到光标间不含空格/换行/。
 * 捕获组即筛选词（可能为空）。
 */
const SLASH_COMMAND_RE = /(?:^|\s)\/([^\s/]*)$/

/** 指令检测入口：编辑器文本变化回调统一调用 */
function detectCommands() {
  if (!composer.isMounted()) {
    isOutlineCommandOpen.value = false
    isSlashMenuOpen.value = false
    isSkillCommandOpen.value = false
    return
  }
  const cursor = composer.caretOffset() ?? draft.value.length
  const beforeCursor = draft.value.slice(0, cursor)

  // @大纲、/ 命令、#技能 三层互斥（触发符不同天然不重叠），同一时刻只开一个
  const outlineMatch = OUTLINE_COMMAND_RE.exec(beforeCursor)
  const slashMatch = SLASH_COMMAND_RE.exec(beforeCursor)
  const skillMatch = SKILL_COMMAND_RE.exec(beforeCursor)

  if (slashMatch) {
    slashQuery.value = slashMatch[1]
    isSlashMenuOpen.value = true
    isOutlineCommandOpen.value = false
    isSkillCommandOpen.value = false
  } else if (outlineMatch) {
    outlineQuery.value = outlineMatch[1]
    isOutlineCommandOpen.value = props.outlines.length > 0
    isSlashMenuOpen.value = false
    isSkillCommandOpen.value = false
  } else if (skillMatch) {
    // 技能弹层恒开（含空技能引导），空态由弹层自身区分展示
    skillQuery.value = skillMatch[1]
    isSkillCommandOpen.value = true
    isSlashMenuOpen.value = false
    isOutlineCommandOpen.value = false
  } else {
    isOutlineCommandOpen.value = false
    isSlashMenuOpen.value = false
    isSkillCommandOpen.value = false
  }
}

/**
 * 选中斜杠命令后（W3 新范式）：清除 / token，把命令文本落进输入框（尾部带空格、
 * 光标置后），命令是纯文本——用户可在其后补参数、可编辑可删除。所有命令一视同仁，
 * 不开任何弹窗；参数弹窗只属于工具栏按钮入口（发送链路的前缀拦截负责替换为驱动
 * prompt 全文，裸命令文本不构成有效指令）。
 */
function handleSlashCommandSelect(id: SlashCommandId) {
  isSlashMenuOpen.value = false
  slashQuery.value = ''

  const command = SLASH_COMMANDS.find((entry) => entry.id === id)
  if (!command) return
  composer.replaceTokenBeforeCaret(SLASH_COMMAND_RE, slashCommandDraftText(command.label))

  // 落文本后不自动发送：elementManager / init 用户均可补参数后 Enter；
  // 发送链路的前缀拦截分别替换为 ELEMENT_MANAGER_TASK_PROMPT（W1 起为一句委派指令）/ INIT_NOVEL_PROMPT
}

/**
 * 一键管理要素快捷入口已删（入口重构 W2：Ctrl/Cmd+Shift+G 退役）；
 * 输入框上方按钮位由 W3 滑入式整理提醒接管，侧栏单击由 W4 直聊会话接管。
 */

// ===== 要素整理提醒（入口重构 W3：距上次整理新增 ≥ 2 章时滑入） =====

/** 提醒按钮是否滑入显示 */
const isReminderVisible = ref(false)
/** 点击提醒落输入框的完整草稿（模板已填充真实章节名） */
const reminderDraft = ref('')
let reminderCheckTimer: ReturnType<typeof setTimeout> | null = null

/**
 * 阈值检测（防抖 500ms）：文件树变化或 Agent 运行结束时复查。运行中不弹——
 * 批量写文件会让 mtime 抖动产生误判，且提醒也打断不了正在跑的任务。
 * 检测失败静默：提醒是增值功能，不阻塞主链路。
 */
function scheduleReminderCheck() {
  if (reminderCheckTimer) {
    clearTimeout(reminderCheckTimer)
  }
  reminderCheckTimer = setTimeout(() => {
    reminderCheckTimer = null
    void checkElementReminder(props.projectId)
      .then((check) => {
        if (check.due && !chatStore.isRunning) {
          reminderDraft.value = check.draft
          isReminderVisible.value = true
        }
      })
      .catch(() => {})
  }, 500)
}

watch(() => projectStore.currentProject?.files, scheduleReminderCheck)
watch(
  () => chatStore.isRunning,
  (running) => {
    if (!running) {
      scheduleReminderCheck()
    }
  },
)

/** 点击提醒：模板落光标处，可继续编辑后发送（发送链路前缀拦截替换为委派指令，W1） */
function handleReminderApply() {
  if (reminderDraft.value) {
    composer.insertAtCaret(reminderDraft.value)
  }
  dismissReminder()
}

/** 收起提醒并落「已提醒」标记：同一批新增不再弹，之后有新章节会再提醒 */
function dismissReminder() {
  isReminderVisible.value = false
  reminderDraft.value = ''
  void markElementReminderShown(props.projectId)
}

onMounted(() => {
  // 编辑器挂载 + 初始高度（空态两行的 min-height 由 CSS 提供，此处量一次收口）
  if (editorHostRef.value) {
    composer.mount(editorHostRef.value)
    autoResizeEditor()
  }
  // token 高亮注册（挂载后编辑器实例就绪；词表经 getter 每次取最新）
  unregisterTextRefs = registerTextRefs(composer.editor, () => textRefLexicon.value)
})

// 大纲列表变化（增删/改名）时全量重扫：已输入的 @token 命中/失效都要跟着变
watch(
  () => props.outlines,
  () => {
    if (composer.isMounted()) rescanTextRefs(composer.editor)
  },
)

// 技能列表变化（新建/导入/删除后 store 刷新）时同样重扫 #token
watch(
  () => props.skills,
  () => {
    if (composer.isMounted()) rescanTextRefs(composer.editor)
  },
)

onBeforeUnmount(() => {
  if (reminderCheckTimer) {
    clearTimeout(reminderCheckTimer)
    reminderCheckTimer = null
  }
  unregisterTextRefs?.()
  unregisterTextRefs = null
  composer.unmount()
})

/**
 * 预填草稿（「让 AI 写技能」等外部入口，§3.5）：插入当前光标处并聚焦，
 * 不自动发送——作者补充需求后自行 Enter。
 */
function prefillDraft(text: string) {
  composer.insertAtCaret(text)
  composer.focus()
}

defineExpose({ prefillDraft })
</script>

<template>
  <!-- 安全区（移动端 UI 适配计划 §6.2）：顶部与右侧（刘海机全屏或横屏时）垫成内边距，
       头部与消息右缘不上到刘海下面；左侧由工具栏自己让开。安全区为 0 时无变化 -->
  <section
    class="relative flex min-w-0 flex-1 flex-col pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)]"
  >
    <!-- 头部 -->
    <!-- 触屏下图标按钮放大到 44px，上下内边距收一收，头部不至于被撑高 -->
    <header class="flex items-center justify-between border-b border-gray-200 px-4 py-3 pointer-coarse:py-2">
      <div class="flex items-center gap-2">
        <button
          :aria-label="isSidebarOpen ? '收起侧边栏' : '展开侧边栏'"
          class="hidden rounded-lg p-1.5 text-gray-600 transition-colors hover:bg-gray-100 lg:block"
          @click="emit('toggleSidebar')"
        >
          <!-- 收起状态：显示汉堡菜单（暗示可以展开侧边栏） -->
          <AppIcon name="menu" :size="20" class="h-5 w-5" v-if="!isSidebarOpen" />
          <!-- 展开状态：显示侧边栏收起图标 -->
          <AppIcon name="chevrons-left" :size="20" class="h-5 w-5" v-else />
        </button>
        <h1 class="text-base font-semibold text-gray-800">AI 对话</h1>
      </div>
      <div class="flex items-center gap-1">
        <Tooltip text="GitHub 仓库">
          <a
            :href="REPO_URL"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="GitHub 仓库"
            :class="[TOUCH_ICON_BUTTON_20, 'rounded-lg p-1.5 text-gray-600 transition-colors hover:bg-gray-100']"
          >
            <svg class="h-5 w-5" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
            </svg>
          </a>
        </Tooltip>
        <Tooltip :text="isContentPanelOpen ? '收起内容面板' : '展开内容面板'">
          <button
            :aria-label="isContentPanelOpen ? '收起内容面板' : '展开内容面板'"
            :class="TOUCH_ICON_BUTTON_20"
            class="rounded-lg p-1.5 text-gray-600 transition-colors hover:bg-gray-100"
            @click="emit('toggleContentPanel')"
          >
            <AppIcon name="chevron-right" :size="20" class="h-5 w-5 transition-transform duration-200" :class="isContentPanelOpen ? '' : 'rotate-180'" />
          </button>
        </Tooltip>
      </div>
    </header>

    <!-- 直聊会话角色横幅：非主角色会话显示（与谁对话、边界是什么） -->
    <div
      v-if="roleMeta"
      class="flex items-center justify-center gap-1.5 border-b border-amber-200/60 bg-amber-50 px-4 py-1 text-xs text-amber-700"
    >
      <AppIcon name="library" :size="14" class="h-3.5 w-3.5 shrink-0" />
      <span>正在与{{ roleMeta.label }}对话{{ roleMeta.scopeNote ? ` · ${roleMeta.scopeNote}` : '' }}</span>
    </div>

    <!-- 消息列表区（relative 包裹：「回到底部」浮钮的定位父级；浮钮放进滚动容器会随内容滚走） -->
    <div class="relative flex min-h-0 flex-1 flex-col">
      <div
        ref="messagesContainer"
        class="flex-1 overflow-y-auto overscroll-contain"
        @scroll="handleMessagesScroll"
      >
        <div class="mx-auto max-w-3xl px-4 py-6">
          <!-- 首次使用引导插槽 -->
          <slot name="guide" />

          <!-- 空状态 -->
          <div
            v-if="chatStore.messages.length === 0"
            class="flex flex-col items-center justify-center py-16"
          >
            <AppIcon name="message-circle-more" :size="48" class="mb-4 h-12 w-12 text-gray-300" />
            <p class="mb-1 text-lg font-medium text-gray-400">开始创作</p>
            <p class="text-sm text-gray-400">输入你的创作指令，AI 会帮你完成</p>
          </div>

          <!-- 消息列表：渲染序列（配对 + 分组预处理后的渲染树） -->
          <div v-else class="space-y-4">
            <!-- 向前翻页加载态（滚动到顶自动触发；无更多历史时不显示任何入口） -->
            <div
              v-if="chatStore.loadingOlder"
              class="flex items-center justify-center gap-2 py-1 text-xs text-gray-400"
            >
              <AppIcon name="loader-circle" :size="14" class="h-3.5 w-3.5 animate-spin" />
              正在加载更早消息…
            </div>
            <template v-for="item in chatStore.renderItems" :key="renderItemKey(item)">
              <!-- 任务过程折叠组：组头 + 包裹容器（子项经插槽注入） -->
              <TurnProcessGroup
                v-if="item.kind === 'process-group'"
                :group="item"
                @toggle="chatStore.toggleProcessGroup"
              >
                <template v-for="child in item.items" :key="renderItemKey(child)">
                  <ToolCallRow v-if="child.kind === 'tool-row'" :item="child" />
                  <MessageItem
                    v-else-if="child.kind === 'message'"
                    :message="child.message"
                    :streaming="child.message.id === chatStore.streamingMessageId"
                    :newest-change-summary="child.message.id === lastChangeSummaryId"
                    @open-image="openSentImage"
                    @open-file="handleOpenAttachmentFile"
                  />
                </template>
              </TurnProcessGroup>

              <!-- 工具行（调用/结果合一） -->
              <ToolCallRow v-else-if="item.kind === 'tool-row'" :item="item" />

              <!-- 普通消息 -->
              <MessageItem
                v-else-if="item.kind === 'message'"
                :message="item.message"
                :streaming="item.message.id === chatStore.streamingMessageId"
                :newest-change-summary="item.message.id === lastChangeSummaryId"
                @open-image="openSentImage"
                @open-file="handleOpenAttachmentFile"
              />
            </template>
          </div>
        </div>
      </div>

      <!-- 回到底部浮钮：退出跟随后出现；未跟随期间来过新内容时换文案提示。
           浮钮本来就盖在消息上方（可滚动避开），触屏体检时不按「压到相邻目标」计 -->
      <button
        v-if="!isFollowing && chatStore.messages.length > 0"
        data-audit-exempt
        class="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-600 shadow-md transition-colors hover:bg-gray-50"
        :class="TOUCH_MIN_HEIGHT"
        @click="followAndScrollToBottom"
      >
        <AppIcon name="arrow-down" :size="14" class="h-3.5 w-3.5" />
        {{ hasNewBelow ? '有新内容' : '回到底部' }}
      </button>
    </div>

    <!-- 写入确认分流（§8）：create/edit 确认迁入右侧内容面板，聊天区只留「等待审阅」标记与返回入口。
         宽度钉在所在列上：只靠自动外边距居中时它按内容撑开，长文件名会把消息列撑破（移动端 UI 适配
         计划阶段 2 的 360 宽体检发现）。窄屏下说明文字换行显示，文件名不被省略 -->
    <div
      v-if="chatStore.activeWriteConfirmation"
      class="mx-auto mb-2 flex w-full min-w-0 max-w-3xl items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600 pointer-coarse:py-0"
    >
      <AppIcon name="file-text" :size="14" class="h-3.5 w-3.5 shrink-0 text-gray-400" />
      <span class="min-w-0 flex-1 truncate max-sm:whitespace-normal max-sm:break-words">
        等待你审阅「{{ confirmFileName }}」的{{ confirmKindLabel }}请求（待确认 {{ chatStore.pendingConfirmationCount }} 项）
      </span>
      <button
        type="button"
        class="shrink-0 rounded-md bg-gray-900 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-gray-700"
        :class="TOUCH_MIN_HEIGHT"
        @click="emit('openConfirmReview')"
      >去审阅</button>
    </div>

    <!-- 输入区域 -->
    <div class="border-t border-gray-200 bg-white px-4 py-3">
      <div class="mx-auto max-w-3xl">
        <!-- 本地命令行内提示（§3.2）：输入区附近说明原因，草稿保留在输入框不动 -->
        <div
          v-if="localCommandNotice"
          class="mb-2 flex items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800"
          role="status"
        >
          <AppIcon name="triangle-alert" :size="14" class="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
          <span>{{ localCommandNotice }}</span>
        </div>
        <!-- QueueDock：输入框正上方，渲染排队/插话队列（空队列不渲染） -->
        <QueueDock
          :queue="chatStore.queue"
          :running="chatStore.isRunning"
          :skill-names="skillNames"
          @edit="handleQueueEdit"
          @remove="handleQueueRemove"
          @steer="handleQueueSteer"
        />
        <!-- chip 区：引用 chip（大纲 chip 已移至底部状态栏） -->
        <div v-if="quote" class="mb-2 flex flex-wrap items-center gap-2">
          <SelectionChip
            v-if="quote"
            :file-name="quote.name"
            :text="quote.text"
            @remove="emit('clearQuote')"
          />
        </div>
        <div class="relative">
          <!-- @大纲 指令弹层（R4） -->
          <OutlineCommandPopover
            v-if="isOutlineCommandOpen"
            ref="outlinePopoverRef"
            :outlines="outlines"
            :active-outline-path="activeOutlinePath"
            :query="outlineQuery"
            @select="handleSelectOutline"
            @close="handleCloseOutlineCommand"
          />
          <!-- #技能 点名弹层（技能包 §3.3） -->
          <SkillCommandPopover
            v-if="isSkillCommandOpen"
            ref="skillPopoverRef"
            :skills="skills"
            :query="skillQuery"
            @select="handleSelectSkill"
            @close="handleCloseSkillCommand"
          />
          <!-- 斜杠命令菜单（R6） -->
          <SlashCommandMenu
            v-if="isSlashMenuOpen"
            ref="slashMenuRef"
            :query="slashQuery"
            @select="handleSlashCommandSelect"
            @close="isSlashMenuOpen = false"
          />
          <!-- 输入区接管（§8，互斥链）：Agent 提问优先于结构写操作，二者都不在时才是普通编辑器。
               编辑器隐藏但保持挂载（草稿保留），队列/停止/会话切换不受影响 -->
          <QuestionTakeover
            v-if="chatStore.pendingQuestion"
            :question="chatStore.pendingQuestion"
          />
          <WriteActionTakeover
            v-else-if="structureConfirmation"
            :confirmation="structureConfirmation"
            @confirm="chatStore.confirmWriteTool()"
            @reject="chatStore.rejectWriteTool()"
          />
          <!-- 卡片式输入框：Lexical 编辑器 + ghost text 覆盖层 + 工具行（发送按钮） -->
          <div
            v-show="!chatStore.pendingQuestion && !structureConfirmation"
            class="chat-input-card"
            :style="isDraggingOver ? { borderColor: '#3b82f6', boxShadow: '0 0 0 2px rgb(191 219 254)' } : undefined"
            @dragenter="handleDragEnter"
            @dragover="handleDragOver"
            @dragleave="handleDragLeave"
            @drop="handleDrop"
          >
            <!-- 预览条（图片与文件上传计划 §6.2）：编辑器上方，列出这条消息要带的附件；
                 点图片缩略图在浮层里看大图（图还没落盘，直接显示内存里的内容）。
                 删除按钮比缩略图高出 6px，卡片上内边距只有 8px，补一点上边距 -->
            <ComposerAttachmentStrip
              class="mt-1.5"
              :items="attachments.items.value"
              :processing="attachments.isProcessing.value"
              :image-unsupported="attachments.imageUnsupported.value"
              @remove="attachments.remove"
              @preview="previewComposerImage"
            />
            <!-- 编辑器 + ghost text 覆盖层（斜杠裸发提示或 FIM 补全建议，二者合流）。
                 宿主与占位层叠在同一个网格单元里、谁高谁撑开这一格：占位文字不会被裁掉
                 （窄屏 16px 下带按键说明的占位要占三行，见移动端 UI 适配计划 §3.3） -->
            <div class="relative grid">
              <GhostTextOverlay
                v-if="inlineSuggestion.length > 0"
                :input-text="draft"
                :suggestion="inlineSuggestion"
                :host="editorHostRef"
              />
              <!-- 占位符：空草稿时显示（Lexical 根节点恒有段落元素，CSS :empty 不可用） -->
              <div
                v-if="draft === ''"
                class="chat-input-base pointer-events-none col-start-1 row-start-1 whitespace-pre-wrap break-words text-gray-400"
                aria-hidden="true"
              >{{ inputPlaceholder }}</div>
              <!-- Lexical 编辑器宿主：contenteditable 由 setRootElement 接管，键入与选区归编辑器管。
                   enterkeyhint="enter"：软键盘的回车键显示成换行样式（触屏下回车就是换行，见 §1.1）。
                   self-start：宿主高度只跟自己的内容走，不被同一格里的占位层撑高 -->
              <div
                ref="editorHostRef"
                class="chat-input-base chat-input-editable col-start-1 row-start-1 self-start text-gray-800 outline-none"
                role="textbox"
                aria-multiline="true"
                aria-label="聊天输入框"
                enterkeyhint="enter"
                @keydown="handleKeydown"
              />
            </div>
            <!-- 工具行：左侧权限档位，右侧发送（模式感知文案）/ 停止按钮（独立位置，仅运行中显示）。
                 思考强度入口紧贴发送按钮左侧（各家 agent 产品的习惯位），弹层右锚向上弹出。
                 行可换行（移动适配）：左组 mr-auto 吃掉本行余量，其余动作靠右；宽度不够时放不下的动作换到
                 下一行右对齐——按钮不压窄（标签是 CJK，压窄会一字一行），也不伸出卡片（工具行超出视口时
                 手机浏览器会把整页缩小以塞进屏幕）。思考强度与发送绑成一组不拆开，保持「紧贴发送按钮左侧」 -->
            <div class="mt-1 flex flex-wrap items-center justify-end gap-2">
              <div class="mr-auto flex items-center gap-2">
                <!-- 附件按钮（图片与文件上传计划 D10）：工具行左组最前面；只给主智能体会话（D5）。
                     文件选择框放行图片与参考文件；当前模型不支持图片时按钮仍在（参考文件不受影响） -->
                <Tooltip
                  v-if="attachmentsEnabled"
                  :text="supportsImages ? ATTACHMENT_COPY.addButton : ATTACHMENT_COPY.addButtonNoImage"
                >
                  <button
                    type="button"
                    class="rounded-lg p-1.5 text-gray-600 transition-colors hover:bg-gray-100"
                    :class="TOUCH_ICON_BUTTON_20"
                    :aria-label="supportsImages ? ATTACHMENT_COPY.addButton : ATTACHMENT_COPY.addButtonNoImage"
                    data-testid="composer-attach-button"
                    @click="openFilePicker"
                  >
                    <AppIcon name="paperclip" :size="20" class="h-5 w-5" />
                  </button>
                </Tooltip>
                <input
                  ref="fileInputRef"
                  type="file"
                  multiple
                  :accept="ATTACHMENT_ACCEPT"
                  class="hidden"
                  data-testid="composer-file-input"
                  @change="handleFileInputChange"
                >
                <PermissionPresetPicker
                  :preset="currentPermissionPreset"
                  @select="handlePermissionPresetSelect"
                />
                <!-- 整理提醒（入口重构 W3）：阈值触发从左滑入，非常驻；点击落模板退回，
                     × 忽略（同一批新增不再弹，之后有新章节会再提醒）。
                     提醒与 × 是并排的两个目标（外壳出边框与底色）：触屏下各自占 44 档（移动端 UI 适配计划 §4.3）。
                     鼠标环境照拆分前的尺寸排：提醒右侧留 6px，× 是垂直居中的 16×16（外边距让出间距），
                     右缘到边框 12px -->
                <Transition
                  enter-active-class="transition duration-300 ease-out"
                  enter-from-class="-translate-x-3 opacity-0"
                  enter-to-class="translate-x-0 opacity-100"
                  leave-active-class="transition duration-200 ease-in"
                  leave-from-class="translate-x-0 opacity-100"
                  leave-to-class="-translate-x-3 opacity-0"
                >
                  <div
                    v-if="isReminderVisible"
                    class="flex shrink-0 items-stretch rounded-lg border border-amber-300 bg-amber-50 text-amber-700 pointer-coarse:min-h-12"
                  >
                    <button
                      type="button"
                      class="flex items-center gap-1.5 py-1.5 pl-2.5 pr-1.5 text-xs font-medium transition-colors hover:bg-amber-100 pointer-coarse:pr-0"
                      title="距上次整理已新增多章；点击把整理任务模板落入输入框，可编辑后发送"
                      @click="handleReminderApply"
                    >
                      <AppIcon name="bell" :size="14" class="h-3.5 w-3.5" />
                      <span>整理提醒</span>
                    </button>
                    <span
                      role="button"
                      aria-label="忽略本次提醒"
                      class="flex cursor-pointer items-center justify-center rounded p-0.5 text-amber-400 transition-colors hover:bg-amber-200 hover:text-amber-700 self-center ml-0.5 mr-2.5 pointer-coarse:self-stretch pointer-coarse:ml-0 pointer-coarse:mr-0 pointer-coarse:px-4 pointer-coarse:py-0"
                      @click.stop="dismissReminder"
                    ><AppIcon name="x" :size="12" /></span>
                  </div>
                </Transition>
              </div>
              <!-- 停止：纯图标按钮，原生悬停提示改挂通用提示（触屏长按看，移动端 UI 适配计划 §4.2） -->
              <Tooltip v-if="isStopping" text="正在停止…" trigger-class="shrink-0">
                <button
                  class="rounded-lg border border-gray-200 bg-gray-100 px-3 py-1.5 text-sm font-medium text-gray-400"
                  :class="TOUCH_PRIMARY_BUTTON"
                  aria-label="正在停止…"
                  disabled
                >
                  <AppIcon name="loader-circle" :size="20" class="h-5 w-5 animate-spin" />
                </button>
              </Tooltip>
              <Tooltip v-else-if="chatStore.isRunning" text="停止运行" trigger-class="shrink-0">
                <button
                  class="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-100"
                  :class="TOUCH_PRIMARY_BUTTON"
                  aria-label="停止运行"
                  @click="handleStop"
                >
                  <svg class="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none" />
                  </svg>
                </button>
              </Tooltip>
              <!-- 插话鼠标入口（与 Ctrl/Cmd+Enter 同一条 handleSend('steer') 链路）：运行中才显示；
                   等待提问期间输入区整体被提问接管，本就不可见 -->
              <button
                v-if="chatStore.isRunning && !chatStore.pendingQuestion"
                class="shrink-0 cursor-pointer rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-sm font-medium text-amber-700 transition-colors hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-30"
                :class="TOUCH_PRIMARY_BUTTON"
                :disabled="sendBlocked"
                title="插话：下一个工具边界生效，不打断当前任务（等同 Ctrl/Cmd+Enter）"
                @click="handleSend('steer')"
              >
                插话
              </button>
              <div class="flex items-center gap-2">
                <ReasoningEffortPicker
                  :effort="currentReasoningEffort"
                  :options="reasoningEffortOptionList"
                  :label="currentReasoningEffortLabel"
                  @select="handleReasoningEffortSelect"
                />
                <button
                  class="shrink-0 cursor-pointer rounded-lg bg-black px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-30"
                  :class="TOUCH_PRIMARY_BUTTON"
                  :disabled="sendBlocked"
                  :title="sendButtonTitle"
                  @click="handleSend('queue')"
                >
                  {{ chatStore.isRunning ? '排队发送' : '发送' }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 原图浮层（D13）：点气泡里或预览条里的缩略图打开 -->
    <ImageLightbox
      :project-id="projectId"
      :session-id="chatStore.activeSessionId ?? ''"
      :image="lightboxImage"
      @close="lightboxImage = null"
    />
  </section>
</template>
