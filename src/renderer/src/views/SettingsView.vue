<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import {
  CloudUploadOutlined,
  UploadOutlined,
  FolderOpenOutlined,
  ProfileOutlined,
  ReloadOutlined,
  DownloadOutlined
} from '@ant-design/icons-vue'
import RefreshTaskLogModal from '@/components/accounts/RefreshTaskLogModal.vue'
import {
  BACKUP_KEEP_MAX,
  BACKUP_KEEP_MIN,
  BACKUP_MIN_INTERVAL_MINUTES,
  normalizeBackupCycle,
  normalizeBackupKeep,
  type BackupCycle
} from '@shared/backupSchedule'
import { DEFAULT_SETTINGS } from '@shared/types'
import type {
  AppSettings,
  BackupScheduleStatus,
  DataBackupSummary,
  LayoutMode,
  ThemeMode
} from '@shared/types'
import {
  PORTAL_LOCALE_CUSTOM,
  PORTAL_LOCALE_PRESETS,
  isPresetPortalLocale,
  normalizePortalLocale
} from '@shared/portalLocale'
import { useSettingsStore } from '@/stores/settings'
import SettingSwitch from '@/components/common/SettingSwitch.vue'
import PathMenu from '@/components/common/PathMenu.vue'
import { useAccountsStore } from '@/stores/accounts'
import { useKeysStore } from '@/stores/keys'
import { now } from '@/utils/now'
import { bodyPopupContainer, confirmDanger } from '@/utils/ui'

const settingsStore = useSettingsStore()
const accountsStore = useAccountsStore()
const keysStore = useKeysStore()

const settings = computed(() => settingsStore.settings)
const proxyDraft = ref(settingsStore.settings.proxyUrl)

/** 各设置卡片共用的表单栅格：左侧固定标签宽度，右侧自适应 */
const FORM_LAYOUT = {
  layout: 'horizontal',
  labelCol: { flex: '0 0 190px' },
  wrapperCol: { flex: '1 1 auto' }
} as const


/** 下次刷新的时间与倒计时，跟着共享时钟每 5 秒重算 */
function nextRefreshText(at: number | null): string {
  if (!at) return 'Disabled'
  const remain = at - now.value
  // 到期后到期时间会被立刻往后推，这里还没推说明本轮正在执行或在等手动任务让路
  if (remain <= 0) return 'Running…'
  const minutes = Math.floor(remain / 60_000)
  const seconds = Math.floor((remain % 60_000) / 1000)
  const countdown = minutes ? `${minutes}m ${seconds}s` : `${seconds}s`
  return `Next refresh: ${new Date(at).toLocaleString('en-US')} (${countdown})`
}

const nextKeyRefreshText = computed(() => nextRefreshText(accountsStore.nextKeyRefreshAt))
const nextUsageRefreshText = computed(() => nextRefreshText(accountsStore.nextUsageRefreshAt))
const nextApiKeyUsageRefreshText = computed(() => nextRefreshText(keysStore.nextUsageRefreshAt))

watch(
  () => settingsStore.settings.proxyUrl,
  (value) => {
    if (value !== proxyDraft.value) proxyDraft.value = value
  }
)

const themeModeOptions: { value: ThemeMode; label: string }[] = [
  { value: 'auto', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
]

const layoutModeOptions: { value: LayoutMode; label: string }[] = [
  { value: 'side', label: 'Sidebar' },
  { value: 'top', label: 'Top navigation' }
]

const closeActionOptions: { value: AppSettings['closeAction']; label: string }[] = [
  { value: 'ask', label: 'Ask every time' },
  { value: 'minimize', label: 'Minimize to tray' },
  { value: 'quit', label: 'Quit' }
]

const portalLocale = computed(
  () => settings.value.portalLocale ?? DEFAULT_SETTINGS.portalLocale
)

/** 预设与主进程共用同一份，末尾追加「自定义」入口 */
const localeSelectOptions = [
  ...PORTAL_LOCALE_PRESETS.map((option) => ({ ...option, label: new Intl.DisplayNames(['en'], { type: 'language' }).of(option.value) || option.value })),
  { value: PORTAL_LOCALE_CUSTOM, label: 'Custom…' }
]

/**
 * 是否处于自定义模式。
 * 初值看当前取值是否落在预设里：手输过 zh-Hant-HK 这类值时，重新进设置页要保持自定义态。
 */
const localeCustomMode = ref(!isPresetPortalLocale(portalLocale.value))

/** 自定义输入走本地草稿，回车或点保存才提交，避免每敲一个字母写一次设置 */
const localeDraft = ref(portalLocale.value)

watch(
  () => settingsStore.settings.portalLocale,
  (value) => {
    if (value !== localeDraft.value) localeDraft.value = value
    // 设置被外部改成非预设值（如恢复默认后再手改）时同步切换模式
    if (!isPresetPortalLocale(value)) localeCustomMode.value = true
  }
)

/** 自定义模式下下拉固定停在「自定义」，否则跟随当前预设 */
const localeSelectValue = computed(() =>
  localeCustomMode.value ? PORTAL_LOCALE_CUSTOM : portalLocale.value
)

/** 支持按地区名或语言标签搜索，输入 ru 或「俄」都能筛到 */
function filterLocaleOption(input: string, option: { value: string; label: string }): boolean {
  const keyword = input.trim().toLowerCase()
  if (!keyword) return true
  return (
    option.value.toLowerCase().includes(keyword) || option.label.toLowerCase().includes(keyword)
  )
}

function onLocaleSelect(value: string): void {
  if (value === PORTAL_LOCALE_CUSTOM) {
    // 只切模式、不动已生效的值：等用户填完再提交，避免中途把地区改成空
    localeCustomMode.value = true
    localeDraft.value = portalLocale.value
    return
  }
  localeCustomMode.value = false
  update({ portalLocale: value })
}

/** 提交前规范化：与主进程同一套实现，避免界面显示的和实际生效的不一致 */
function savePortalLocale(): void {
  const normalized = normalizePortalLocale(localeDraft.value)
  localeDraft.value = normalized
  // 填的正好是预设值时收起输入框，回到下拉直选的状态
  if (isPresetPortalLocale(normalized)) localeCustomMode.value = false
  if (normalized !== portalLocale.value) update({ portalLocale: normalized })
}

/** 设置缺失时回落到默认的「最小化到托盘」，避免下拉显示空白 */
const closeAction = computed(
  () => settings.value.closeAction ?? DEFAULT_SETTINGS.closeAction
)

function update(patch: Parameters<typeof settingsStore.update>[0]): void {
  void settingsStore.update(patch)
}

/*
 * 整数类设置（刷新间隔、并发、频率限制、导入并发）统一走草稿：
 * 输入框绑定草稿而不是设置值，输入过程中只改草稿，失焦时才取整、夹到范围内并写入设置。
 * 若在 change 时直接回写默认值，删到最后一位就会被改回默认值，用户打不出 2 这样的个位数。
 * 失焦时若为空，补该项的最小值（等待秒数为 0，其余为 1）。
 */
type IntSettingKey =
  | 'keyRefreshInterval'
  | 'usageRefreshInterval'
  | 'concurrency'
  | 'refreshThrottleEvery'
  | 'refreshThrottleWaitSeconds'
  | 'apiKeyUsageRefreshInterval'
  | 'apiKeyRefreshConcurrency'
  | 'apiKeyThrottleEvery'
  | 'apiKeyThrottleWaitSeconds'
  | 'importConcurrency'

/** 各项的取值范围，与输入框上的 min / max 一致 */
const INT_RANGE: Record<IntSettingKey, { min: number; max: number }> = {
  keyRefreshInterval: { min: 1, max: 600 },
  usageRefreshInterval: { min: 1, max: 600 },
  concurrency: { min: 1, max: 20 },
  refreshThrottleEvery: { min: 1, max: 10000 },
  refreshThrottleWaitSeconds: { min: 0, max: 3600 },
  apiKeyUsageRefreshInterval: { min: 1, max: 600 },
  apiKeyRefreshConcurrency: { min: 1, max: 20 },
  apiKeyThrottleEvery: { min: 1, max: 10000 },
  apiKeyThrottleWaitSeconds: { min: 0, max: 3600 },
  importConcurrency: { min: 1, max: 100 }
}

const INT_KEYS = Object.keys(INT_RANGE) as IntSettingKey[]

function readIntDrafts(): Record<IntSettingKey, number | null> {
  const draft = {} as Record<IntSettingKey, number | null>
  for (const key of INT_KEYS) {
    const value = settings.value[key]
    draft[key] = typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_SETTINGS[key]
  }
  return draft
}

const intDraft = ref<Record<IntSettingKey, number | null>>(readIntDrafts())

// 设置在别处变了（恢复默认、导入配置）时同步草稿；正在编辑中清空的输入框（草稿为 null）不动
watch(
  () => INT_KEYS.map((key) => settings.value[key]),
  () => {
    const latest = readIntDrafts()
    for (const key of INT_KEYS) {
      if (intDraft.value[key] !== null) intDraft.value[key] = latest[key]
    }
  }
)

/** 输入过程中只记草稿，不写设置 */
function onIntChange(key: IntSettingKey, value: unknown): void {
  const num = Number(value)
  intDraft.value[key] = value === null || value === '' || !Number.isFinite(num) ? null : num
}

/** 失焦时取整、夹到范围内再写入；为空补最小值 */
function onIntBlur(key: IntSettingKey): void {
  const { min, max } = INT_RANGE[key]
  const raw = intDraft.value[key]
  const next = raw === null ? min : Math.max(min, Math.min(max, Math.round(raw)))
  intDraft.value[key] = next
  if (settings.value[key] !== next) update({ [key]: next })
}

const taskLogOpen = ref(false)
const keyTaskLogOpen = ref(false)

async function saveProxy(): Promise<void> {
  await settingsStore.update({ proxyUrl: proxyDraft.value.trim() })
  message.success('Proxy address saved')
}

function openPath(target: 'store' | 'backup'): void {
  void window.api.showPath(target)
}

/** 备份范围说明，和主进程 dataBackup 里实际打包的内容一致 */
const BACKUP_SCOPE = 'Accounts, Kiro API keys, usage history, and proxy API keys'

// ============ 备份计划 ============

const cycle = computed(() => normalizeBackupCycle(settings.value.backupCycle))
const cycleOptions: { value: BackupCycle['type']; label: string }[] = [
  { value: 'day', label: 'Daily' }, { value: 'nDays', label: 'Every N days' },
  { value: 'hour', label: 'Hourly' }, { value: 'nHours', label: 'Every N hours' },
  { value: 'nMinutes', label: 'Every N minutes' }, { value: 'week', label: 'Weekly' },
  { value: 'month', label: 'Monthly' }
]
const weekdayOptions = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((label, value) => ({ value, label }))
const monthDayOptions = Array.from({ length: 31 }, (_, i) => ({ value: i + 1, label: `${i + 1}` }))

/** 每种周期需要填哪几项，和图示一致：选了类型后右侧只出现相关的输入框 */
const cycleFields = computed(() => {
  const t = cycle.value.type
  return {
    n: t === 'nDays' || t === 'nHours' || t === 'nMinutes',
    weekday: t === 'week',
    day: t === 'month',
    hour: t === 'day' || t === 'nDays' || t === 'week' || t === 'month',
    minute: t !== 'nMinutes'
  }
})

const nUnit = computed(() => ({ nDays: 'days', nHours: 'hours', nMinutes: 'minutes' })[cycle.value.type as 'nDays'] ?? '')
const backupCycleDescription = computed(() => {
  const c = cycle.value
  const time = `${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')}`
  switch (c.type) {
    case 'day': return `Daily at ${time}`
    case 'nDays': return `Every ${c.n} days at ${time}`
    case 'hour': return `Hourly at minute ${c.minute}`
    case 'nHours': return `Every ${c.n} hours and ${c.minute} minutes`
    case 'nMinutes': return `Every ${c.n} minutes`
    case 'week': return `Every ${weekdayOptions[c.weekday].label} at ${time}`
    case 'month': return `Monthly on day ${c.day} at ${time}${c.day > 28 ? ' (or the last day of the month)' : ''}`
  }
})
const nMin = computed(() => (cycle.value.type === 'nMinutes' ? BACKUP_MIN_INTERVAL_MINUTES : 1))

function updateCycle(patch: Partial<BackupCycle>): void {
  update({ backupCycle: normalizeBackupCycle({ ...cycle.value, ...patch }) })
}

/** 换周期类型时把 N 夹进新类型的范围：从 N 小时的 2 换到 N 分钟，2 分钟低于下限 */
function changeCycleType(type: BackupCycle['type']): void {
  updateCycle({ type, n: type === 'nMinutes' ? Math.max(cycle.value.n, 30) : cycle.value.n })
}

const backupState = ref<BackupScheduleStatus | null>(null)
const backingUp = ref(false)
let offBackupStatus: (() => void) | null = null

onMounted(async () => {
  offBackupStatus = window.api.onBackupStatus((status) => (backupState.value = status))
  const res = await window.api.getBackupStatus()
  if (res.success && res.data) backupState.value = res.data
})
onUnmounted(() => offBackupStatus?.())

// 开关、周期一改，主进程会重排并推送新状态；这里再主动拉一次，避免推送比保存先到
watch(
  () => [settings.value.backupEnabled, JSON.stringify(settings.value.backupCycle)],
  async () => {
    const res = await window.api.getBackupStatus()
    if (res.success && res.data) backupState.value = res.data
  }
)

const backupNextText = computed(() => {
  const next = backupState.value?.nextAt
  if (!settings.value.backupEnabled || !next) return 'Disabled'
  return new Date(next).toLocaleString('en-US')
})

const backupLastText = computed(() => {
  const s = backupState.value
  if (!s?.lastAt) return 'No backups yet'
  return `${new Date(s.lastAt).toLocaleString('en-US')}${s.lastError ? ' (failed)' : ''}`
})

async function backupNow(): Promise<void> {
  backingUp.value = true
  try {
    const res = await window.api.runBackupNow()
    if (!res.success) return void message.error(res.error || 'Backup failed')
    backupState.value = res.data ?? backupState.value
    if (res.data?.lastError) message.error(`Backup failed: ${res.data.lastError}`)
    else message.success('Backup saved')
  } finally {
    backingUp.value = false
  }
}

const exporting = ref(false)
const importing = ref(false)
const resetting = ref(false)

/** 导出数据：保存后主进程会在文件管理器里选中该文件 */
async function exportAll(): Promise<void> {
  exporting.value = true
  try {
    const res = await window.api.exportAllData()
    if (!res.success) return void message.error(res.error || 'Export failed')
    if (res.data?.saved) message.success('Data exported')
  } finally {
    exporting.value = false
  }
}

/** Modal.confirm 渲染在 body 下，组件的 scoped 样式管不到，段落间距只能内联 */
const CONFIRM_LINE = 'margin: 0 0 6px'

function formatBackupTime(at: number): string {
  return new Date(at).toLocaleString('en-US', { hour12: false })
}

/** 先选文件、看摘要，确认后再整体替换；替换完成后应用会自行重启 */
async function importAll(): Promise<void> {
  importing.value = true
  let summary: DataBackupSummary | null | undefined
  try {
    const res = await window.api.pickImportData()
    if (!res.success) return void message.error(res.error || 'Could not read backup')
    summary = res.data
  } finally {
    importing.value = false
  }
  if (!summary) return
  const parts: string[] = []
  if (summary.accounts !== null) parts.push(`${summary.accounts} accounts`)
  if (summary.apiKeys !== null) parts.push(`${summary.apiKeys} Kiro API keys`)
  if (summary.proxyKeys !== null) parts.push(`${summary.proxyKeys} proxy API keys`)
  if (summary.usageHistory) parts.push('usage history')
  const lines = [
    `Exported: ${summary.exportedAt ? formatBackupTime(summary.exportedAt) : 'Unknown'}${summary.appVersion ? ` (v${summary.appVersion})` : ''}`,
    `Includes: ${parts.join(', ') || 'nothing to import'}`,
    'Included data replaces the corresponding local data. Other data and settings remain unchanged. The app will restart.'
  ]
  if (summary.newerSchema) {
    lines.push('This file is from a newer app version. Recognized data will be imported; other data will be ignored.')
  }
  confirmDanger({
    title: 'Import data',
    content: h('div', lines.map((line) => h('p', { style: CONFIRM_LINE }, line))),
    okText: 'Import and restart',
    okButtonProps: { type: 'primary', danger: true },
    onOk: async () => {
      const res = await window.api.applyImportData()
      // 成功时应用已经重启，走不到这里；能拿到结果就是失败了
      if (!res.success) message.error(res.error || 'Import failed')
    }
  })
}

/*
 * 外部配置（机器码、Kiro IDE 端点、自动同意 AI 操作、桌面 agent）由主进程在初始化时自动还原，
 * 确认框里不逐条列出，只说清楚会删掉什么。
 */
function resetAll(): void {
  confirmDanger({
    title: 'Reset all data',
    content: h('div', [
      h('p', { style: CONFIRM_LINE }, 'Delete all accounts, API keys, settings, proxy configuration, logs, history, and backups.'),
      h('p', { style: CONFIRM_LINE }, 'This cannot be undone. The app will restart.')
    ]),
    okText: 'Confirm reset',
    okButtonProps: { type: 'primary', danger: true },
    onOk: async () => {
      resetting.value = true
      const res = await window.api.resetAllData()
      resetting.value = false
      if (!res.success) message.error(res.error || 'Reset failed')
    }
  })
}
</script>

<template>
  <div class="settings-sections">
    <a-card size="small" title="Appearance"  :bordered="false">
      <a-form v-bind="FORM_LAYOUT">
        <a-form-item label="Theme">
          <a-radio-group :value="settings.themeMode" button-style="solid" @change="(e: any) => update({ themeMode: e.target.value })">
            <a-radio-button v-for="opt in themeModeOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</a-radio-button>
          </a-radio-group>
          <div class="choice-hint">System follows your operating system appearance</div>
        </a-form-item>
        <a-form-item label="Navigation layout">
          <div class="choice-group" role="radiogroup" aria-label="Navigation layout">
            <button
              v-for="opt in layoutModeOptions"
              :key="opt.value"
              type="button"
              role="radio"
              class="choice-card"
              :class="{ selected: settings.layoutMode === opt.value }"
              :aria-checked="settings.layoutMode === opt.value"
              @click="update({ layoutMode: opt.value })"
            >
              <span class="choice-label">{{ opt.label }}</span>
            </button>
          </div>
          <div class="choice-hint">Choose a sidebar or top navigation</div>
        </a-form-item>
        <a-form-item label="Control size">
          <a-radio-group
            :value="settings.componentSize"
            @change="(e: any) => update({ componentSize: e.target.value })"
          >
            <a-radio value="default">Default</a-radio>
            <a-radio value="large">Large</a-radio>
          </a-radio-group>
        </a-form-item>
        <a-form-item label="Privacy masking" class="field-inline">
          <SettingSwitch field="privacyMode" />
          <span class="muted">Hide email addresses, names, and API keys in lists and details</span>
        </a-form-item>
        <a-form-item label="Show two decimal places">
          <SettingSwitch field="usagePrecision" />
        </a-form-item>
      </a-form>
    </a-card>

    <a-card size="small" title="Account refresh"  :bordered="false">
      <template #extra>
        <a-button type="link" size="small" @click="taskLogOpen = true">
          <template #icon><ProfileOutlined /></template>
          Task history
        </a-button>
      </template>
      <a-form v-bind="FORM_LAYOUT">
        <a-form-item label="Auto-refresh credentials" class="field-inline">
          <SettingSwitch field="autoRefresh" />
          <span class="muted">
            Refresh credentials expiring within 30 minutes
          </span>
        </a-form-item>
        <a-form-item label="Proactive IDE renewal" class="field-inline">
          <SettingSwitch field="proactiveRenewalEnabled" />
          <span class="muted">
            Renew the active IDE token when about 15 minutes remain
          </span>
        </a-form-item>
        <a-form-item label="Auto-refresh usage" class="field-inline">
          <SettingSwitch field="autoRefreshUsage" />
          <span class="muted">
            Periodically sync account usage and subscription details
          </span>
        </a-form-item>
        <a-form-item label="Credential interval" class="field-inline">
          <a-input-number
            :value="intDraft.keyRefreshInterval"
            :min="1"
            :max="600"
            :step="5"
            addon-after="minutes"
            style="width: 180px"
            :disabled="!settings.autoRefresh"
            :precision="0"
            @change="(v: unknown) => onIntChange('keyRefreshInterval', v)"
            @blur="onIntBlur('keyRefreshInterval')"
          />
          <span class="muted">
            How often to check credentials
            <span class="next-refresh">{{ nextKeyRefreshText }}</span>
          </span>
        </a-form-item>
        <a-form-item label="Usage interval" class="field-inline">
          <a-input-number
            :value="intDraft.usageRefreshInterval"
            :min="1"
            :max="600"
            :step="5"
            addon-after="minutes"
            style="width: 180px"
            :disabled="!settings.autoRefreshUsage"
            :precision="0"
            @change="(v: unknown) => onIntChange('usageRefreshInterval', v)"
            @blur="onIntBlur('usageRefreshInterval')"
          />
          <span class="muted">
            How often to sync usage and subscriptions
            <span class="next-refresh">{{ nextUsageRefreshText }}</span>
          </span>
        </a-form-item>
        <a-form-item label="Concurrency" class="field-inline">
          <a-input-number
            :value="intDraft.concurrency"
            :min="1"
            :max="20"
            style="width: 180px"
            :precision="0"
            @change="(v: unknown) => onIntChange('concurrency', v)"
            @blur="onIntBlur('concurrency')"
          />
          <span class="muted">High concurrency may trigger rate limits</span>
        </a-form-item>
        <a-form-item label="Rate limit" class="field-inline">
          <span class="throttle-fields">
            After
            <a-input-number
              :value="intDraft.refreshThrottleEvery"
              :min="1"
              :max="10000"
              :precision="0"
              addon-after="items"
              style="width: 130px"
              @change="(v: unknown) => onIntChange('refreshThrottleEvery', v)"
              @blur="onIntBlur('refreshThrottleEvery')"
            />
            wait
            <a-input-number
              :value="intDraft.refreshThrottleWaitSeconds"
              :min="0"
              :max="3600"
              :precision="0"
              addon-after="seconds"
              style="width: 130px"
              @change="(v: unknown) => onIntChange('refreshThrottleWaitSeconds', v)"
              @blur="onIntBlur('refreshThrottleWaitSeconds')"
            />
            before continuing
          </span>
          <span class="muted">Set wait to 0 for no limit</span>
        </a-form-item>
        <a-form-item label="Confirm before deleting">
          <SettingSwitch field="confirmBeforeDelete" />
        </a-form-item>
      </a-form>
      <ul class="tips"><li>Automatic refresh checks the oldest eligible accounts first. Key and usage refreshes run independently; rate limits apply to manual and automatic tasks. Missed runs resume after wake.</li></ul>
    </a-card>

    <a-card size="small" title="API key refresh"  :bordered="false">
      <template #extra>
        <a-button type="link" size="small" @click="keyTaskLogOpen = true">
          <template #icon><ProfileOutlined /></template>
          Task history
        </a-button>
      </template>
      <a-form v-bind="FORM_LAYOUT">
        <a-form-item label="Auto-refresh usage" class="field-inline">
          <SettingSwitch field="autoRefreshApiKeyUsage" />
          <span class="muted">
            Periodically sync API key subscriptions and usage
          </span>
        </a-form-item>
        <a-form-item label="Usage interval" class="field-inline">
          <a-input-number
            :value="intDraft.apiKeyUsageRefreshInterval"
            :min="1"
            :max="600"
            :step="5"
            addon-after="minutes"
            style="width: 180px"
            :disabled="!settings.autoRefreshApiKeyUsage"
            :precision="0"
            @change="(v: unknown) => onIntChange('apiKeyUsageRefreshInterval', v)"
            @blur="onIntBlur('apiKeyUsageRefreshInterval')"
          />
          <span class="muted">
            Default: every 5 minutes
            <span class="next-refresh">{{ nextApiKeyUsageRefreshText }}</span>
          </span>
        </a-form-item>
        <a-form-item label="Concurrency" class="field-inline">
          <a-input-number
            :value="intDraft.apiKeyRefreshConcurrency"
            :min="1"
            :max="20"
            style="width: 180px"
            :precision="0"
            @change="(v: unknown) => onIntChange('apiKeyRefreshConcurrency', v)"
            @blur="onIntBlur('apiKeyRefreshConcurrency')"
          />
          <span class="muted">Keys synced at once; high concurrency may trigger rate limits</span>
        </a-form-item>
        <a-form-item label="Rate limit" class="field-inline">
          <span class="throttle-fields">
            After
            <a-input-number
              :value="intDraft.apiKeyThrottleEvery"
              :min="1"
              :max="10000"
              :precision="0"
              addon-after="items"
              style="width: 130px"
              @change="(v: unknown) => onIntChange('apiKeyThrottleEvery', v)"
              @blur="onIntBlur('apiKeyThrottleEvery')"
            />
            wait
            <a-input-number
              :value="intDraft.apiKeyThrottleWaitSeconds"
              :min="0"
              :max="3600"
              :precision="0"
              addon-after="seconds"
              style="width: 130px"
              @change="(v: unknown) => onIntChange('apiKeyThrottleWaitSeconds', v)"
              @blur="onIntBlur('apiKeyThrottleWaitSeconds')"
            />
            before continuing
          </span>
          <span class="muted">Set wait to 0 for no limit</span>
        </a-form-item>
        <a-form-item label="Confirm before deleting" class="field-inline">
          <SettingSwitch field="confirmBeforeDeleteApiKey" />
          <span class="muted">Confirm before deleting an API key</span>
        </a-form-item>
      </a-form>
      <ul class="tips"><li>Usage refresh skips invalid keys, preserves the last successful result on failure, and resumes missed runs after wake.</li></ul>
    </a-card>

    <a-card size="small" title="Network"  :bordered="false">
      <a-form v-bind="FORM_LAYOUT">
        <a-form-item label="Usage API">
          <a-radio-group
            :value="settings.usageApiType"
            @change="(e: any) => update({ usageApiType: e.target.value })"
          >
            <a-radio value="rest">REST (q.*.amazonaws.com, recommended)</a-radio>
            <a-radio value="cbor">CBOR (app.kiro.dev portal)</a-radio>
          </a-radio-group>
        </a-form-item>
        <a-form-item label="Enable proxy">
          <SettingSwitch field="proxyEnabled" />
        </a-form-item>
        <a-form-item label="Proxy address">
          <a-input-group compact>
            <a-input
              v-model:value="proxyDraft"
              placeholder="http://127.0.0.1:7890"
              style="width: 300px"
            />
            <a-button type="primary" @click="saveProxy">Save</a-button>
          </a-input-group>
          <div class="muted" style="font-size: 12px">
            Leave blank to use HTTPS_PROXY / HTTP_PROXY environment variables
          </div>
        </a-form-item>
      </a-form>
    </a-card>

    <a-card size="small" title="Built-in browser"  :bordered="false">
      <a-form v-bind="FORM_LAYOUT">
        <a-form-item label="Browser locale" class="field-inline">
          <a-select
            :value="localeSelectValue"
            :options="localeSelectOptions"
            show-search
            :filter-option="filterLocaleOption"
            :get-popup-container="bodyPopupContainer"
            style="width: 260px"
            @change="(v: unknown) => onLocaleSelect(String(v))"
          />
          <span class="restart-hint">Restart the app to apply all locale changes</span>
        </a-form-item>
        <a-form-item v-if="localeCustomMode" label="Custom locale" class="field-inline">
          <a-input-group compact>
            <a-input
              v-model:value="localeDraft"
              placeholder="e.g. zh-Hant-HK"
              style="width: 180px"
              @press-enter="savePortalLocale"
            />
            <a-button type="primary" @click="savePortalLocale">Save</a-button>
          </a-input-group>
          <span class="muted">Current: {{ portalLocale }}</span>
        </a-form-item>
      </a-form>
      <ul class="tips"><li>The browser locale controls website language and region. Restart the app for all changes to take effect; it does not change the app language or account region.</li></ul>
    </a-card>

    <a-card size="small" title="Bulk import"  :bordered="false">
      <a-form v-bind="FORM_LAYOUT">
        <a-form-item label="Concurrency" class="field-inline">
          <a-input-number
            :value="intDraft.importConcurrency"
            :min="1"
            :max="100"
            :step="5"
            style="width: 180px"
            :precision="0"
            @change="(v: unknown) => onIntChange('importConcurrency', v)"
            @blur="onIntBlur('importConcurrency')"
          />
          <span class="muted">
            Accounts validated at once; high concurrency may trigger rate limits
          </span>
        </a-form-item>
      </a-form>
      <ul class="tips"><li>Recommended: 10–100. Higher concurrency can trigger API rate limits.</li></ul>
    </a-card>

    <a-card size="small" title="System tray"  :bordered="false">
      <a-form v-bind="FORM_LAYOUT">
        <a-form-item label="Enable system tray" class="field-inline">
          <SettingSwitch field="trayEnabled" />
          <span class="muted">Show an icon in the system tray</span>
        </a-form-item>
        <a-form-item label="On window close" class="field-inline">
          <a-select
            :value="closeAction"
            :options="closeActionOptions"
            :disabled="settings.trayEnabled === false"
            :get-popup-container="bodyPopupContainer"
            style="width: 180px"
            @change="(v: unknown) => update({ closeAction: v as AppSettings['closeAction'] })"
          />
          <span class="muted">Choose what happens when the window closes</span>
        </a-form-item>
      </a-form>
      <ul class="tips"><li>Double-click the tray icon to show the window, or right-click for account and usage options.</li></ul>
    </a-card>

    <a-card size="small" title="Data management"  :bordered="false">
      <a-form v-bind="FORM_LAYOUT">
        <a-form-item label="Data folder">
          <PathMenu
            v-if="settingsStore.appInfo?.dataDir"
            :path="settingsStore.appInfo.dataDir"
            @reveal="openPath('store')"
          />
          <span v-else class="muted">-</span>
        </a-form-item>
        <a-form-item label="Import / export">
          <a-space wrap>
            <a-button :loading="exporting" @click="exportAll">
              <template #icon><UploadOutlined /></template>
              Export data
            </a-button>
            <a-button :loading="importing" @click="importAll">
              <template #icon><DownloadOutlined /></template>
              Import data
            </a-button>
            <a-button danger :loading="resetting" @click="resetAll">
              <template #icon><ReloadOutlined /></template>
              Reset all data
            </a-button>
          </a-space>
        </a-form-item>

      </a-form>
      <ul class="tips"><li>Exports are unencrypted JSON and include credentials and API keys. Keep them private. Imports replace included data and restart the app; reset restores external changes and removes all local data, logs, history and backups.</li></ul>
    </a-card>

    <a-card size="small" title="Scheduled backups" :bordered="false">
      <a-form v-bind="FORM_LAYOUT">
        <a-form-item label="Scheduled backups" class="field-inline">
          <SettingSwitch field="backupEnabled" />
          <span class="muted">Back up on the schedule below, with the same contents as an export</span>
        </a-form-item>
        <a-form-item label="Schedule">
          <div class="cycle-row">
            <a-select
              :value="cycle.type"
              :options="cycleOptions"
              :disabled="!settings.backupEnabled"
              :get-popup-container="bodyPopupContainer"
              style="width: 120px"
              @change="(v: unknown) => changeCycleType(v as BackupCycle['type'])"
            />
            <a-input-number
              v-if="cycleFields.n"
              :value="cycle.n"
              :min="nMin"
              :precision="0"
              :addon-after="nUnit"
              :disabled="!settings.backupEnabled"
              style="width: 150px"
              @change="(v: unknown) => updateCycle({ n: Number(v) || nMin })"
            />
            <a-select
              v-if="cycleFields.weekday"
              :value="cycle.weekday"
              :options="weekdayOptions"
              :disabled="!settings.backupEnabled"
              :get-popup-container="bodyPopupContainer"
              style="width: 100px"
              @change="(v: unknown) => updateCycle({ weekday: Number(v) })"
            />
            <a-select
              v-if="cycleFields.day"
              :value="cycle.day"
              :options="monthDayOptions"
              :disabled="!settings.backupEnabled"
              :get-popup-container="bodyPopupContainer"
              style="width: 100px"
              @change="(v: unknown) => updateCycle({ day: Number(v) })"
            />
            <a-input-number
              v-if="cycleFields.hour"
              :value="cycle.hour"
              :min="0"
              :max="23"
              :precision="0"
              addon-after="hours"
              :disabled="!settings.backupEnabled"
              style="width: 130px"
              @change="(v: unknown) => updateCycle({ hour: Number(v) || 0 })"
            />
            <a-input-number
              v-if="cycleFields.minute"
              :value="cycle.minute"
              :min="0"
              :max="59"
              :precision="0"
              addon-after="minutes"
              :disabled="!settings.backupEnabled"
              style="width: 130px"
              @change="(v: unknown) => updateCycle({ minute: Number(v) || 0 })"
            />
          </div>
          <div class="choice-hint">
            {{ backupCycleDescription }}
            <template v-if="settings.backupEnabled">· Next run: {{ backupNextText }}</template>
          </div>
        </a-form-item>
        <a-form-item label="Backups to keep" class="field-inline">
          <a-input-number
            :value="settings.backupKeep"
            :min="BACKUP_KEEP_MIN"
            :max="BACKUP_KEEP_MAX"
            :precision="0"
            addon-before="Latest"
            addon-after="copies"
            :disabled="!settings.backupEnabled"
            style="width: 180px"
            @change="(v: unknown) => update({ backupKeep: normalizeBackupKeep(v) })"
          />
          <span class="muted">Older backups are removed after the next backup</span>
        </a-form-item>
        <a-form-item label="Backup folder">
          <PathMenu
            v-if="settingsStore.appInfo?.backupDir"
            :path="settingsStore.appInfo.backupDir"
            @reveal="openPath('backup')"
          />
          <div class="choice-hint">
            Last backup: {{ backupLastText }} · saved: {{ backupState?.count ?? 0 }} copies
            <span v-if="backupState?.lastError" class="restart-hint">({{ backupState.lastError }})</span>
          </div>
        </a-form-item>
        <a-form-item label=" " :colon="false">
          <a-space wrap>
            <a-button :loading="backingUp" @click="backupNow">
              <template #icon><CloudUploadOutlined /></template>
              Back up now
            </a-button>
            <a-button @click="openPath('backup')">
              <template #icon><FolderOpenOutlined /></template>
              Open backup folder
            </a-button>
          </a-space>
        </a-form-item>
      </a-form>
      <ul class="tips"><li>Backups contain unencrypted credentials. A missed backup runs once after the app starts or the computer wakes.</li></ul>
    </a-card>

    <RefreshTaskLogModal v-model:open="taskLogOpen" scope="account" />
    <RefreshTaskLogModal v-model:open="keyTaskLogOpen" scope="apikey" />
  </div>
</template>

<style scoped>
.settings-sections :deep(.ant-card) { background: transparent; border: 0; border-radius: 0; border-bottom: 1px solid var(--kal-border); box-shadow: none; }
.settings-sections :deep(.ant-card-head) { padding: 0; border: 0; }
.settings-sections :deep(.ant-card-body) { padding: 12px 0 22px; }
.settings-sections :deep(.ant-card-head-title) { font-family: var(--desk-display-font); font-size: 22px; font-weight: 680; font-stretch: 110%; font-synthesis: none; line-height: 1.35; letter-spacing: 0; white-space: normal; overflow-wrap: break-word; }

.throttle-fields {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

/*
 * 主题风格 / 主题色的选项卡：图标或色块在上、名称在下。
 * 选中项描边与文字换成主题色，右上角一个实心圆点；未选中的悬停时描边提亮。
 */
.choice-group {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.choice-card {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 32px;
  padding: 5px 10px;
  /* --kal-border 只有 8% 不透明度，做卡片轮廓太淡，按正文色调一档 */
  border: 1.5px solid color-mix(in srgb, currentColor 16%, transparent);
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s;
}

.choice-card:hover {
  border-color: color-mix(in srgb, var(--kal-primary) 50%, transparent);
}

.choice-card:focus-visible {
  outline: 2px solid var(--kal-primary);
  outline-offset: 2px;
}

.choice-card.selected {
  border-color: var(--kal-primary);
  color: var(--kal-primary);
}

.choice-card.selected::after {
  content: none;
}

.choice-label {
  font-size: 13px;
  line-height: 1;
}

.choice-card.selected .choice-label {
  font-weight: 600;
}



/* 执行周期：类型下拉 + 按类型出现的几个输入框，一行排开、放不下再换行 */
.cycle-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}


.choice-hint {
  margin-top: 8px;
  font-size: 12px;
  color: var(--kal-muted);
}

/*
 * 控件与右侧说明文字默认按基线对齐，说明文字会偏下。
 * 用 flex 居中，让两者垂直对齐。
 */
.field-inline :deep(.ant-form-item-control-input-content) {
  display: flex;
  align-items: center;
}

/* 说明文字与控件间距统一，且可换行、不挤压前面的控件 */
.field-inline :deep(.ant-form-item-control-input-content) > .muted,
.field-inline :deep(.ant-form-item-control-input-content) > .restart-hint {
  min-width: 0;
  margin-left: 10px;
}

/* 需要重启才完全生效的设置，用红色把代价说在前面 */
.restart-hint {
  color: #ff4d4f;
  font-size: 12px;
  line-height: 1.6;
}

/* 下次刷新时间单独占一行，跟在说明文字下方 */
.next-refresh {
  display: block;
  margin-top: 2px;
  font-size: 12px;
}

/* 卡片底部的补充说明 */
.tips {
  margin: 0;
  padding: 10px 12px 10px 26px;
  border-radius: 8px;
  background: var(--kal-block-bg);
  color: var(--kal-muted);
  font-size: 12px;
  line-height: 1.9;
}
</style>
