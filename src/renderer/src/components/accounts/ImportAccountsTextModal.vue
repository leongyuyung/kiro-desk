<script setup lang="ts">
/**
 * 粘贴文本导入账号：JSON / 卡密 / CSV / TXT 任选一种，格式自动识别。
 * 从文件导入走 ImportAccountsFileModal，两者共用 parseImportContent 与 store 的导入 action。
 */
import { computed, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import {
  CodeOutlined,
  CopyOutlined,
  DownOutlined,
  ExportOutlined,
  ImportOutlined,
  RedoOutlined
} from '@ant-design/icons-vue'
import { useAccountsStore } from '@/stores/accounts'
import { useSettingsStore } from '@/stores/settings'
import { copyText } from '@/utils/ui'
import { buildImportItemsJson, failedItemsFilename, parseImportContent } from '@/utils/transfer'
import { DEFAULT_SETTINGS } from '@shared/types'
import type { AccountImportItem, BatchResult } from '@shared/types'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ 'update:open': [boolean] }>()

const accountsStore = useAccountsStore()
const settingsStore = useSettingsStore()

const text = ref('')
const importing = ref(false)
const result = ref<BatchResult | null>(null)
/** 累积的失败条目，供重试 / 导出 */
const failedItems = ref<AccountImportItem[]>([])
/** 导出失败账号的进行态 */
const exporting = ref(false)

const placeholder = `Supported formats

1) Credential line: email----password----RefreshToken----ClientId----ClientSecret----provider
2) Compact JSON array: [{ "email": "a@b.c", "refreshToken": "...", "provider": "BuilderId" }]
3) Full JSON backup from this app, including usage and subscription snapshots
4) CSV with a header, or TXT with email,RefreshToken,nickname,provider`

/**
 * 解析结果只算一次：预览与提交共用同一个 computed 缓存。
 * 粘贴几千行时，每次按键重新全量解析两遍的开销很可观。
 */
const parsed = computed(() => (text.value.trim() ? parseImportContent(text.value) : null))

const preview = computed(() => {
  const data = parsed.value
  if (!data) return null
  if (data.fullData) {
    return { kind: '完整备份', count: data.fullData.accounts?.length ?? 0 }
  }
  return { kind: '凭证条目', count: data.items.length }
})

/** 导入几千条时日志可能上千行，只渲染前若干条，避免一次性塞入大量 DOM */
const MAX_VISIBLE_MESSAGES = 200
const visibleMessages = computed(() => result.value?.messages.slice(0, MAX_VISIBLE_MESSAGES) ?? [])
const hiddenMessageCount = computed(() =>
  Math.max(0, (result.value?.messages.length ?? 0) - MAX_VISIBLE_MESSAGES)
)

/** 复制完整日志：界面只渲染前 200 条，但排查问题需要全部内容 */
function copyLog(): void {
  const lines = result.value?.messages ?? []
  if (!lines.length) return
  copyText(lines.join('\n'), `Copied log entries (${lines.length})`)
}

const importConcurrency = computed(
  () => settingsStore.settings.importConcurrency || DEFAULT_SETTINGS.importConcurrency
)

/** 只展示本次导入自身的校验进度 */
const validationProgress = computed(() => {
  const task = accountsStore.tasks.import
  if (!importing.value || !task.running) return null
  return `Verifying ${task.done}/${task.total}`
})

watch(
  () => props.open,
  (open) => {
    if (open) {
      text.value = ''
      result.value = null
      failedItems.value = []
    }
  }
)

function close(): void {
  emit('update:open', false)
}

async function submit(): Promise<void> {
  const data = parsed.value
  if (!data) return void message.warning('Paste the content you want to import')

  importing.value = true
  try {
    if (data.fullData) {
      // 完整备份直接恢复，不逐个联网校验（也不产生可重试的失败条目）
      const res = accountsStore.importFullData(data.fullData)
      result.value = res
      failedItems.value = []
      message.success(`Backup restored. Added ${res.success}, skipped ${res.skipped}`)
      if (!res.failed) close()
      return
    }

    if (data.items.length === 0) {
      return void message.error('No valid credentials found. Check the format.')
    }
    const res = await accountsStore.importItems(data.items)
    result.value = res
    failedItems.value = res.failedItems ?? []
    if (res.success) {
      message.success(`Import complete. Added ${res.success}, skipped ${res.skipped}, failed ${res.failed}`)
    } else {
      message.warning(`No accounts imported. Skipped ${res.skipped}, failed ${res.failed}`)
    }
    // 全部处理成功则直接关闭；有失败时保留弹窗，方便查看导入日志与重试
    if (res.success && !res.failed) close()
  } finally {
    importing.value = false
  }
}

/** 重试失败账号：只把上次失败的条目再跑一遍，结果合并进日志，失败清单替换为新一轮的失败 */
async function retryFailed(): Promise<void> {
  const retryList = failedItems.value
  if (retryList.length === 0) return
  importing.value = true
  try {
    const single = await accountsStore.importItems(retryList)
    const base = result.value ?? { success: 0, failed: 0, skipped: 0, messages: [] }
    base.success += single.success
    base.skipped += single.skipped
    // 失败数以本轮为准（重试成功的要从失败里扣掉）
    base.failed = base.failed - retryList.length + single.failed
    base.messages.push(
      `Retried ${retryList.length}. Added ${single.success}, skipped ${single.skipped}, failed ${single.failed}`,
      ...single.messages.map((line) => `  ${line}`)
    )
    result.value = { ...base }
    failedItems.value = single.failedItems ?? []
    const summary = `Added ${single.success}, skipped ${single.skipped}, failed ${single.failed}`
    if (single.success) message.success(`Retry complete. ${summary}`)
    else message.warning(`No accounts added on retry. ${summary}`)
  } finally {
    importing.value = false
  }
}

/** 导出失败账号 JSON（精简 JSON，格式与账号管理导出一致，可再次导入） */
async function exportFailed(): Promise<void> {
  if (failedItems.value.length === 0) return
  exporting.value = true
  try {
    const content = buildImportItemsJson(failedItems.value)
    const res = await window.api.exportToFile(content, failedItemsFilename(failedItems.value.length))
    if (!res.success) return void message.error(res.error || 'Export failed')
    if (!res.data?.saved) return
    message.success(`Exported failed accounts (${failedItems.value.length})`)
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <a-modal
    :open="props.open"
    width="700px"
    centered
    :footer="null"
    :mask-closable="!importing"
    :closable="!importing"
    @cancel="close"
  >
    <template #title>
      <span class="modal-title">
        <CodeOutlined />
        Import accounts from text
      </span>
    </template>

    <a-textarea v-model:value="text" :rows="12" :placeholder="placeholder" />

    <div v-if="preview" style="margin-top: 10px">
      <a-tag color="blue">{{ preview.kind === '完整备份' ? 'Full backup' : 'Credentials' }}</a-tag>
      <span class="muted">{{ preview.count }} entries</span>
      <span v-if="preview.kind === '凭证条目'" class="muted">
        The app verifies credentials and retrieves usage. Concurrent checks: {{ importConcurrency }}. Adjust in Settings.
      </span>
    </div>

    <a-alert
      v-if="validationProgress"
      type="info"
      show-icon
      style="margin-top: 10px"
      :message="validationProgress"
    />

    <template v-if="result?.messages.length">
      <a-divider style="margin: 14px 0 10px" />
      <div class="log-head">
        <span class="section-title">Import log</span>
        <!-- 复制的是全部日志，不只是界面上截断显示的那 200 条 -->
        <a-button type="text" size="small" @click="copyLog">
          <template #icon><CopyOutlined /></template>
          Copy log
        </a-button>
      </div>
      <div class="token-box mono" style="max-height: 140px">
        <div v-for="(line, i) in visibleMessages" :key="i">{{ line }}</div>
        <div v-if="hiddenMessageCount" class="muted">
          {{ hiddenMessageCount }} more entries. Copy the log to read them.
        </div>
      </div>
    </template>

    <div class="footer-bar">
      <a-space :size="8" wrap>
        <a-button :disabled="importing" @click="close">Close</a-button>
        <a-dropdown v-if="failedItems.length" :disabled="importing || exporting">
          <a-button :loading="importing || exporting">
            Failed items ({{ failedItems.length }})
            <DownOutlined />
          </a-button>
          <template #overlay>
            <a-menu>
              <a-menu-item key="retry" @click="retryFailed">
                <RedoOutlined />
                Retry failed items
              </a-menu-item>
              <a-menu-item key="export" @click="exportFailed">
                <ExportOutlined />
                Export failed items as JSON
              </a-menu-item>
            </a-menu>
          </template>
        </a-dropdown>
      </a-space>
      <a-button type="primary" :loading="importing" :disabled="!parsed" @click="submit">
        <template #icon><ImportOutlined /></template>
        Import
      </a-button>
    </div>
  </a-modal>
</template>

<style scoped>
/* 标题与复制按钮同一行：标题左、按钮右 */
.log-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.modal-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

/* 底部操作栏：左侧关闭 / 操作失败项，右侧开始导入；放不下时整体换行 */
.footer-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 16px;
}
</style>
