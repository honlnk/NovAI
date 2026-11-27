<script setup lang="ts">
import ToggleSwitch from '../ui/ToggleSwitch.vue'
import { TOUCH_SWITCH } from '../ui/touch-target'
import { PERMISSION_PRESET_OPTIONS } from '../../constants/permission-presets'

/**
 * 项目设置面板：RAG / 对话的数值参数、写工具权限档位与调试开关。
 * 分组间用 border-t 分隔（照抄 gpt-image-studio 的面板内二级分区规范）。
 */
defineProps<{
  form: {
    ragCandidateLimit: number
    ragContextMaxItems: number
    conversationTokenLimit: number
    compressionKeepRecentTurns: number
    agentMaxTurns: number
    permissionPreset: 'review' | 'chapter' | 'material' | 'chapter-material' | 'full'
    enableDebugLogging: boolean
    foreshadowingStatusMode: 'default' | 'full'
    rhythmDeviationThreshold: number
  }
}>()

</script>

<template>
  <section aria-labelledby="project-settings-title">
    <h3 id="project-settings-title" class="text-base font-semibold text-gray-900">项目设置</h3>
    <p class="mt-1 text-sm leading-relaxed text-gray-500">
      生成上下文、RAG 检索与对话行为的项目级参数。更改会自动保存。
    </p>

    <div class="mt-4 space-y-4">
      <!-- RAG 设置 -->
      <div>
        <h4 class="text-sm font-semibold text-gray-900">RAG 设置</h4>
        <div class="mt-3 space-y-4">
          <div>
            <label class="mb-1 block text-sm font-medium text-gray-700">粗检索返回条数</label>
            <input
              v-model.number="form.ragCandidateLimit"
              type="number"
              min="1"
              max="100"
              class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11"
            />
            <p class="mt-1.5 text-xs text-gray-500">粗检索阶段返回的候选要素数量</p>
          </div>
          <div>
            <label class="mb-1 block text-sm font-medium text-gray-700">上下文最大条数</label>
            <input
              v-model.number="form.ragContextMaxItems"
              type="number"
              min="1"
              max="50"
              class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11"
            />
            <p class="mt-1.5 text-xs text-gray-500">最终拼入生成上下文的最大要素数量</p>
          </div>
        </div>
      </div>

      <!-- 对话设置 -->
      <div class="border-t border-gray-200 pt-5">
        <h4 class="text-sm font-semibold text-gray-900">对话设置</h4>
        <div class="mt-3 space-y-4">
          <div>
            <label class="mb-1 block text-sm font-medium text-gray-700">对话上下文 Token 阈值</label>
            <input
              v-model.number="form.conversationTokenLimit"
              type="number"
              min="1000"
              max="200000"
              step="1000"
              class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11"
            />
            <p class="mt-1.5 text-xs text-gray-500">对话历史接近此 token 量时自动压缩：早期消息浓缩为检查点摘要，近期原文保留</p>
          </div>
          <div>
            <label class="mb-1 block text-sm font-medium text-gray-700">压缩保留轮数</label>
            <input
              v-model.number="form.compressionKeepRecentTurns"
              type="number"
              min="1"
              max="20"
              class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11"
            />
            <p class="mt-1.5 text-xs text-gray-500">自动压缩时至少保留最近 N 轮对话的原文不进摘要</p>
          </div>
          <div>
            <label class="mb-1 block text-sm font-medium text-gray-700">Agent 单轮最大循环次数</label>
            <input
              v-model.number="form.agentMaxTurns"
              type="number"
              min="0"
              max="50"
              class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11"
            />
            <p class="mt-1.5 text-xs text-gray-500">0 表示不限制（推荐默认）；仅当模型反复打转时用它兜底。达到上限会优雅停下，继续发消息可续接</p>
          </div>
          <div>
            <label class="mb-1 block text-sm font-medium text-gray-700">写工具权限档位</label>
            <select
              v-model="form.permissionPreset"
              class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11"
            >
              <option
                v-for="option in PERMISSION_PRESET_OPTIONS"
                :key="option.value"
                :value="option.value"
              >
                {{ option.label }}
              </option>
            </select>
            <p class="mt-1.5 text-xs text-gray-500">
              {{ PERMISSION_PRESET_OPTIONS.find((o) => o.value === form.permissionPreset)?.hint }}
            </p>
          </div>
          <div class="flex items-start justify-between gap-4 rounded-lg border border-gray-200 px-3 py-2.5">
            <div>
              <span class="block text-sm font-medium text-gray-900">开发调试日志</span>
              <p class="mt-0.5 text-xs text-gray-500">记录模型配置、请求摘要和工具调用解析诊断；正式使用建议关闭</p>
            </div>
            <ToggleSwitch :class="TOUCH_SWITCH" v-model="form.enableDebugLogging" label="开发调试日志" />
          </div>
          <div>
            <label class="mb-1 block text-sm font-medium text-gray-700">伏笔看板列模式</label>
            <select
              v-model="form.foreshadowingStatusMode"
              class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11"
            >
              <option value="default">默认 4 列（已埋 / 推进中 / 已收 / 已放弃）</option>
              <option value="full">完整 6 列（埋入 / 暗示 / 发展 / 揭晓 / 解决 / 放弃）</option>
            </select>
            <p class="mt-1.5 text-xs text-gray-500">
              伏笔文件始终按 6 状态存储，这里只切换看板的展示口径；4 列模式下「推进中」合并暗示与发展
            </p>
          </div>
          <div>
            <label class="mb-1 block text-sm font-medium text-gray-700">节奏偏差阈值（冲突强度）</label>
            <input
              v-model.number="form.rhythmDeviationThreshold"
              type="number"
              min="1"
              max="10"
              class="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 pointer-coarse:min-h-11"
            />
            <p class="mt-1.5 text-xs text-gray-500">
              |计划冲突强度 - 实际| ≥ 阈值判偏差（1~10，默认 3）；写后回写实际值时系统自动按此判定并把卡片落「偏差」列
            </p>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
