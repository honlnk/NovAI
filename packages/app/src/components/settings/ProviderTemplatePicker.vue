<script setup lang="ts">
import { computed } from 'vue'

import { listProviderTemplates, type ProviderTemplateView } from '@novai/core/services/model-catalog-service'
import AppIcon from '../ui/AppIcon.vue'
import { providerBadgeChar } from '../../utils/model-catalog-ui'
import { TOUCH_GLYPH_BUTTON, TOUCH_MIN_HEIGHT } from '../ui/touch-target'

/**
 * 「添加供应商」模板选择页（多模型接入 D13）：目录单一列表（按目录顺序）+「创建自定义供应商」卡片。
 * ZCode 的智谱分组与厂商位（§2.7）不搬；徽标用名称首字文字徽标（不随包分发厂商 SVG）。
 */
const emit = defineEmits<{
  'select-template': [template: ProviderTemplateView]
  'select-custom': []
  back: []
}>()

const templates = computed(() => listProviderTemplates())
</script>

<template>
  <section aria-label="添加供应商">
    <div class="flex items-center gap-2">
      <button
        type="button"
        :class="[TOUCH_GLYPH_BUTTON, 'flex cursor-pointer items-center rounded-lg px-2 py-2 text-sm font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-800']"
        aria-label="返回供应商列表"
        data-testid="template-picker-back"
        @click="emit('back')"
      >
        <AppIcon name="chevrons-left" :size="16" class="h-4 w-4" />
      </button>
      <h4 class="text-sm font-semibold text-gray-900">添加供应商</h4>
    </div>

    <div class="mt-3 max-h-[min(24rem,40dvh)] overflow-y-auto overscroll-contain pr-1">
      <!-- 创建自定义供应商卡片（置顶，D13） -->
      <button
        type="button"
        :class="[TOUCH_MIN_HEIGHT, 'flex w-full cursor-pointer items-center gap-3 rounded-lg border border-gray-200 bg-white px-4 py-3 text-left transition-colors hover:border-gray-300 hover:bg-gray-50']"
        data-testid="template-picker-custom"
        @click="emit('select-custom')"
      >
        <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-dashed border-gray-300 text-gray-400">
          <AppIcon name="plus" :size="16" class="h-4 w-4" />
        </span>
        <span class="flex-1 text-sm font-medium text-gray-900">创建自定义供应商</span>
        <AppIcon name="chevron-right" :size="16" class="h-4 w-4 shrink-0 text-gray-300" />
      </button>

      <button
        v-for="template in templates"
        :key="template.templateId"
        type="button"
        :class="[TOUCH_MIN_HEIGHT, 'mt-2 flex w-full cursor-pointer items-center gap-3 rounded-lg border border-gray-200 bg-white px-4 py-3 text-left transition-colors hover:border-gray-300 hover:bg-gray-50']"
        :data-testid="`template-picker-${template.templateId}`"
        @click="emit('select-template', template)"
      >
        <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-sm font-semibold text-gray-600">
          {{ providerBadgeChar(template.nameZhCN) }}
        </span>
        <span class="flex-1 truncate text-sm font-medium text-gray-900">{{ template.nameZhCN }}</span>
        <AppIcon name="chevron-right" :size="16" class="h-4 w-4 shrink-0 text-gray-300" />
      </button>
    </div>
    <p class="mt-2 text-xs text-gray-400">
      共 {{ templates.length }} 个供应商模板；从模板创建会带出服务地址、接口类型与内置模型清单。
    </p>
  </section>
</template>
