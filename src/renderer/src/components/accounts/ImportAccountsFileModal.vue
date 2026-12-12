<script setup lang="ts">
/**
 * 从文件导入账号：拖拽 / 点击选择，支持一次选多个文件并按列表顺序依次导入。
 *
 * 文件内容在渲染进程直接用 File.text() 读，不走主进程的单选对话框，
 * 这样才能一次拿到多个文件；解析沿用与文本导入相同的 parseImportContent。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import {
  CopyOutlined,
  DeleteOutlined,
  DownOutlined,
  ExportOutlined,
  ImportOutlined,
  InboxOutlined,
  LoadingOutlined,
  RedoOutlined
} from '@ant-design/icons-vue'
import { useAccountsStore } from '@/stores/accounts'
import { useSettingsStore } from '@/stores/settings'
import { copyText } from '@/utils/ui'
import { formatBytes } from '@/utils/format'
import {
  buildImportItemsJson,
  failedItemsFilename,
  parseImportContent,
  type ParsedImport
} from '@/utils/transfer'
import { DEFAULT_SETTINGS, type AccountImportItem, type BatchResult } from '@shared/types'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ 'update:open': [boolean] }>()

const accountsStore = useAccountsStore()
const settingsStore = useSettingsStore()

interface Entry {
  /** 列表内唯一 key，同名文件也能各自删除 */
  uid: string
  name: string
  size: number
  parsed?: ParsedImport
  /** 读取或解析失败的原因；有值时该文件不参与导入 */
  error?: string
}

const entries = ref<Entry[]>([])
const importing = ref(false)
/** 正在导入第几个文件（1 基），0 表示未开始 */
const currentIndex = ref(0)
const currentName = ref('')
const result = ref<BatchResult | null>(null)
/** 累积的失败条目，供重试 / 导出 */
const failedItems = ref<AccountImportItem[]>([])
/** 导出失败账号的进行态 */
const exporting = ref(false)

const importConcurrency = computed(
  () => settingsStore.settings.importConcurrency || DEFAULT_SETTINGS.importConcurrency
)

/** 可导入的文件（排除解析失败的） */
const usable = computed(() => entries.value.filter((e) => !e.error && e.parsed))

/** 还在读取中的文件：此时不能开始导入，否则它们会被漏掉 */
const pendingCount = computed(
  () => entries.value.filter((e) => !e.error && !e.parsed).length
)

const totalCount = computed(() => usable.value.reduce((sum, e) => sum + entryCount(e), 0))

/** 是否存在需要联网校验的凭证条目 */
const hasCredentialItems = computed(() =>
  usable.value.some((e) => !e.parsed?.fullData && (e.parsed?.items.length ?? 0) > 0)
)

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

function entryCount(entry: Entry): number {
  const parsed = entry.parsed
  if (!parsed) return 0
  return parsed.fullData ? (parsed.fullData.accounts?.length ?? 0) : parsed.items.length
}

function entryKind(entry: Entry): string {
  if (entry.error) return 'Unreadable'
  return entry.parsed?.fullData ? 'Full backup' : 'Credentials'
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      entries.value = []
      result.value = null
      failedItems.value = []
      currentIndex.value = 0
      currentName.value = ''
    }
  }
)

/**
 * a-upload 的钩子：必须同步返回 false 才能稳定阻止它自己发起上传
 * （返回 Promise 会被当成 transformFile 的结果处理）。读文件在后台异步进行。
 * 多选时该钩子会对每个文件各调用一次，加入顺序即为后续导入顺序。
 */
function beforeUpload(file: File): boolean {
  void addFile(file)
  return false
}

async function addFile(file: File): Promise<void> {
  // 同名同大小视为重复选择，避免同一个文件被导入两次
  if (entries.value.some((e) => e.name === file.name && e.size === file.size)) {
    message.info(`${file.name} is already listed`)
    return
  }

  const entry: Entry = {
    uid: `${file.name}-${file.size}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: file.name,
    size: file.size
  }
  entries.value = [...entries.value, entry]

  try {
    // 去掉 BOM：带 BOM 的 JSON 会让 JSON.parse 直接抛错
    const text = (await file.text()).replace(/^\ufeff/, '')
    if (!text.trim()) throw new Error('The file is empty')
    const parsed = parseImportContent(text)
    const count = parsed.fullData ? (parsed.fullData.accounts?.length ?? 0) : parsed.items.length
    if (count === 0) throw new Error('No valid credentials found. Check the format.')
    update(entry.uid, { parsed })
  } catch (e) {
    update(entry.uid, { error: e instanceof Error ? e.message : String(e) })
  }
}

function update(uid: string, patch: Partial<Entry>): void {
  entries.value = entries.value.map((e) => (e.uid === uid ? { ...e, ...patch } : e))
}

function remove(uid: string): void {
  entries.value = entries.value.filter((e) => e.uid !== uid)
}

function close(): void {
  emit('update:open', false)
}

/** 按列表顺序逐个导入，汇总成一份结果 */
async function submit(): Promise<void> {
  if (pendingCount.value) return void message.warning('Wait for the files to finish loading')
  const list = usable.value
  if (list.length === 0) return void message.warning('Add at least one valid file to import')

  importing.value = true
  const merged: BatchResult = { success: 0, failed: 0, skipped: 0, messages: [] }
  const collectedFailed: AccountImportItem[] = []
  try {
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]
      currentIndex.value = i + 1
      currentName.value = entry.name

      const parsed = entry.parsed as ParsedImport
      let single: BatchResult
      if (parsed.fullData) {
        // 完整备份含用量与订阅快照，直接本地恢复，不逐个联网校验。
        // 恢复是同步的，先让出一帧把进度文案渲染出来，否则连续多个备份会看起来卡住。
        await nextTick()
        single = accountsStore.importFullData(parsed.fullData)
      } else {
        single = await accountsStore.importItems(parsed.items)
      }

      merged.success += single.success
      merged.failed += single.failed
      merged.skipped += single.skipped
      if (single.failedItems?.length) collectedFailed.push(...single.failedItems)
      merged.messages.push(
        `${entry.name}: added ${single.success}, skipped ${single.skipped}, failed ${single.failed}`,
        ...single.messages.map((line) => `  ${line}`)
      )
    }

    result.value = merged
    failedItems.value = collectedFailed
    const summary = `Added ${merged.success}, skipped ${merged.skipped}, failed ${merged.failed}`
    if (merged.success) message.success(`Imported files (${list.length}). ${summary}`)
    else message.warning(`No accounts imported. ${summary}`)
    // 全部顺利才自动关闭；有失败时留下弹窗给用户看日志与重试
    if (merged.success && !merged.failed) close()
  } finally {
    importing.value = false
    currentIndex.value = 0
    currentName.value = ''
  }
}

/** 重试失败账号：只把上次失败的条目再跑一遍，结果合并进日志，失败清单替换为新一轮的失败 */
async function retryFailed(): Promise<void> {
  const retryList = failedItems.value
  if (retryList.length === 0) return
  importing.value = true
  currentName.value = `Retrying failed accounts (${retryList.length})`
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
    currentName.value = ''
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
    width="820px"
    centered
    :footer="null"
    :mask-closable="!importing"
    :closable="!importing"
    @cancel="close"
  >
    <template #title>
      <span class="modal-title">
        <ImportOutlined />
        Import accounts from files
        <a-tag v-if="usable.length" color="blue" style="margin: 0">
          {{ usable.length }} files, {{ totalCount }} entries
        </a-tag>
      </span>
    </template>

    <a-upload-dragger
      class="tool-dragger"
      :multiple="true"
      :show-upload-list="false"
      accept=".json,.txt,.csv"
      :disabled="importing"
      :before-upload="beforeUpload"
    >
      <!-- 自己包一层做撑高与居中，不去改 ant 内部元素的 display -->
      <div class="drop-inner">
        <p class="drop-icon"><InboxOutlined /></p>
        <p class="drop-title">Choose files or drag them here</p>
        <p class="drop-hint">
          Files import in the order listed.
          Supports full backups, compact JSON, credential lines in TXT, and CSV.
        </p>
      </div>
    </a-upload-dragger>

    <div v-if="entries.length" class="file-list">
      <div v-for="(entry, index) in entries" :key="entry.uid" class="file-row">
        <span class="file-index">{{ index + 1 }}</span>
        <div class="file-body">
          <div class="file-name">{{ entry.name }}</div>
          <div class="file-meta muted">
            <template v-if="entry.error">
              <span class="file-error">{{ entry.error }}</span>
            </template>
            <template v-else-if="entry.parsed">
              {{ entryKind(entry) }}, {{ entryCount(entry) }} entries, {{ formatBytes(entry.size) }}
            </template>
            <template v-else>
              <LoadingOutlined /> Reading…
            </template>
          </div>
        </div>
        <a-tag v-if="entry.error" color="red" style="margin: 0">Skipped</a-tag>
        <a-button type="text" size="small" danger :disabled="importing" @click="remove(entry.uid)">
          <template #icon><DeleteOutlined /></template>
        </a-button>
      </div>
    </div>

    <div v-if="hasCredentialItems && !importing" class="hint-line muted">
      The app verifies credentials and retrieves usage. Concurrent checks: {{ importConcurrency }}. Adjust in Settings.
    </div>

    <a-alert
      v-if="importing"
      type="info"
      show-icon
      style="margin-top: 12px"
      :message="`Importing file ${currentIndex}/${usable.length} (${currentName})`"
      :description="
        accountsStore.tasks.import.running
          ? `Verifying ${accountsStore.tasks.import.done}/${accountsStore.tasks.import.total}`
          : undefined
      "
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
      <div class="token-box mono" style="max-height: 160px">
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
      <a-button
        type="primary"
        :loading="importing || pendingCount > 0"
        :disabled="usable.length === 0 || pendingCount > 0"
        @click="submit"
      >
        <template #icon><ImportOutlined /></template>
        Import{{ usable.length ? ` (${usable.length} files)` : '' }}
      </a-button>
    </div>
  </a-modal>
</template>

<style scoped>
/* 底部操作栏：左侧关闭/清空，右侧导出/重试/导入；放不下时整体换行 */
.footer-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 16px;
}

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

/*
 * 拖拽区加高。ant 的 .ant-upload-wrapper 是 span 且没设 display，
 * dragger 的 height prop 只是往它上面写 inline height，对 inline 元素无效，
 * 所以高度只能由这里的 min-height 撑出来。
 */
.tool-dragger {
  display: block;
}

.tool-dragger :deep(.ant-upload-drag) {
  min-height: 220px;
}

/*
 * 垂直居中交给自己的包裹层：ant 内部是 table + table-cell 布局，
 * 一旦把 .ant-upload-btn 改成 flex，slot 里的元素会变成 flex item 横向排开。
 */
.drop-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 190px;
}

.drop-icon {
  margin: 0 0 12px;
  font-size: 56px;
  line-height: 1;
  color: var(--kal-primary);
}

.drop-title {
  margin: 0 0 6px;
  font-size: 16px;
}

.drop-hint {
  margin: 0 auto;
  max-width: 440px;
  color: var(--kal-muted);
  font-size: 12.5px;
  line-height: 1.8;
}

.file-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 240px;
  overflow-y: auto;
  margin-top: 14px;
}

.file-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--kal-block-bg);
}

.file-index {
  flex: 0 0 auto;
  width: 20px;
  text-align: center;
  color: var(--kal-muted);
  font-size: 12px;
}

.file-body {
  flex: 1 1 auto;
  min-width: 0;
}

.file-name {
  font-size: 13px;
  word-break: break-all;
}

.file-meta {
  margin-top: 1px;
  font-size: 12px;
}

.file-error {
  color: #cf1322;
}

.hint-line {
  margin-top: 10px;
  font-size: 12px;
}
</style>
