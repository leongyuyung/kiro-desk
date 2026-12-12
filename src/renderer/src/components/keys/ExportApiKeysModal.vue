<script setup lang="ts">
import { computed, ref, watch, type Component } from 'vue'
import { message } from 'ant-design-vue'
import {
  CopyOutlined,
  UploadOutlined,
  GlobalOutlined,
  KeyOutlined
} from '@ant-design/icons-vue'
import { useKeysStore } from '@/stores/keys'
import {
  apiKeyExportFilename,
  buildApiKeyExportContent,
  type ApiKeyExportFormat
} from '@/utils/transfer'
import { copyText } from '@/utils/ui'

/**
 * selectedIds 为列表当前勾选的 Key。
 * 与账号导出同一条规则：有勾选就导出勾选的，没勾选就导出全部，不给用户选范围。
 */
const props = defineProps<{ open: boolean; selectedIds?: string[] }>()
const emit = defineEmits<{ 'update:open': [boolean] }>()

const keysStore = useKeysStore()

const format = ref<ApiKeyExportFormat>('keyRegion')

const allKeys = computed(() => keysStore.data.keys)

/** 勾选集合，Key 多时用 Set 过滤 */
const selectedSet = computed(() => new Set(props.selectedIds ?? []))

/** 勾选可能包含已被删除的 id，按现有 Key 过滤后才是真实要导出的那批 */
const selected = computed(() => allKeys.value.filter((entry) => selectedSet.value.has(entry.id)))

const targets = computed(() => (selected.value.length ? selected.value : allKeys.value))

const scopeText = computed(
  () => `${selected.value.length ? 'Selected' : 'All'} ${targets.value.length} keys`
)

/** 按钮上的数量：多个时显示「（x个）」，单个导出不显示 */
const countSuffix = computed(() => (targets.value.length > 1 ? ` (${targets.value.length})` : ''))

const formats = computed<
  { value: ApiKeyExportFormat; label: string; icon: Component; desc: string }[]
>(() => [
  {
    value: 'keyRegion',
    label: 'API key and region',
    icon: GlobalOutlined,
    desc: 'Use API key----region on each line. Reimporting restores the region.'
  },
  {
    value: 'key',
    label: 'APIKey',
    icon: KeyOutlined,
    desc: 'One full API key per line.'
  }
])

watch(
  () => props.open,
  (open) => {
    if (open) format.value = 'keyRegion'
  }
)

function content(): string {
  return buildApiKeyExportContent(format.value, targets.value)
}

function close(): void {
  emit('update:open', false)
}

function copy(): void {
  if (!targets.value.length) return void message.warning('No API keys to export')
  copyText(content(), `Copied API keys (${targets.value.length})`)
  close()
}

async function saveFile(): Promise<void> {
  if (!targets.value.length) return void message.warning('No API keys to export')
  const res = await window.api.exportToFile(content(), apiKeyExportFilename())
  if (!res.success) return void message.error(res.error || 'Export failed')
  if (!res.data?.saved) return
  message.success(`Exported API keys (${targets.value.length})`)
  close()
}
</script>

<template>
  <a-modal :open="props.open" width="560px" :footer="null" @cancel="close">
    <template #title>
      <span class="kal-export-title">
        <UploadOutlined />
        Export API keys
        <a-tag style="margin: 0">{{ scopeText }}</a-tag>
      </span>
    </template>

    <div class="kal-export-formats">
      <button
        v-for="item in formats"
        :key="item.value"
        class="kal-export-format"
        :class="{ selected: format === item.value }"
        @click="format = item.value"
      >
        <span class="kal-export-format-head">
          <component :is="item.icon" />
          {{ item.label }}
        </span>
        <span class="kal-export-format-desc muted">{{ item.desc }}</span>
      </button>
    </div>

    <div class="kal-export-credential muted" style="font-size: 12px">
      Both formats include full, usable API keys. Keep exports private.
    </div>

    <a-space style="width: 100%; justify-content: flex-end; margin-top: 16px">
      <a-button @click="close">Cancel</a-button>
      <a-button @click="copy">
        <template #icon><CopyOutlined /></template>
        Copy to clipboard{{ countSuffix }}
      </a-button>
      <a-button type="primary" @click="saveFile">
        <template #icon><UploadOutlined /></template>
        Export{{ countSuffix }}
      </a-button>
    </a-space>
  </a-modal>
</template>

<!-- 格式卡片、说明块等与导出账号共用的样式在 assets/styles.css 的 .kal-export-* 段 -->
<style scoped>
.kal-export-format.selected {
  border-color: var(--kal-primary);
  background: var(--kal-block-bg);
}
</style>
