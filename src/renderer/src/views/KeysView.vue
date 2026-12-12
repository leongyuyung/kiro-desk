<script setup lang="ts">
import { computed, h, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { message, Modal } from 'ant-design-vue'
import {
  AppstoreOutlined,
  CheckCircleFilled,
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  ExclamationCircleFilled,
  PoweroffOutlined,
  ReloadOutlined,
  RestOutlined,
  RollbackOutlined,
  SettingOutlined,
  BranchesOutlined
} from '@ant-design/icons-vue'
import { useKeysStore } from '@/stores/keys'
import { useSettingsStore } from '@/stores/settings'
import { usePrivacy } from '@/composables/usePrivacy'
import { bodyPopupContainer, confirmDelete, confirmUseApiKey } from '@/utils/ui'
import {
  displayKey as maskedKey,
  displayNote as maskedNote
} from '@/utils/display'
import { shouldSkipKeyUsageRefresh } from '@shared/refreshPolicy'
import RegionSelect from '@/components/common/RegionSelect.vue'
import AddApiKeyModal from '@/components/keys/AddApiKeyModal.vue'
import ImportApiKeysModal from '@/components/keys/ImportApiKeysModal.vue'
import VirtualGrid from '@/components/common/VirtualGrid.vue'
import UsageHistoryModal from '@/components/accounts/UsageHistoryModal.vue'
import GatewayHistoryModal from '@/components/keys/GatewayHistoryModal.vue'
import ApiKeyDetailDrawer from '@/components/keys/ApiKeyDetailDrawer.vue'
import ApiKeyTestModal from '@/components/keys/ApiKeyTestModal.vue'
import KiroCliConnectModal from '@/components/keys/KiroCliConnectModal.vue'
import ApiKeyBatchTestModal from '@/components/keys/ApiKeyBatchTestModal.vue'
import ApiKeyFilterPanel from '@/components/keys/ApiKeyFilterPanel.vue'
import ExportApiKeysModal from '@/components/keys/ExportApiKeysModal.vue'
import GroupPanel from '@/components/common/GroupPanel.vue'
import GroupManageModal from '@/components/common/GroupManageModal.vue'
import ListViewOptions from '@/components/common/ListViewOptions.vue'
import { SORT_FIELDS, compareBy, persistentSortKey, type SortField } from '@/utils/listSort'
import GroupPickerModal from '@/components/common/GroupPickerModal.vue'
import BatchNoteModal from '@/components/common/BatchNoteModal.vue'
import CardContextMenu, { type ContextMenuItem } from '@/components/common/CardContextMenu.vue'
import TrashToggle from '@/components/common/TrashToggle.vue'
import BatchQueryModal from '@/components/common/BatchQueryModal.vue'
import BatchQueryTag from '@/components/common/BatchQueryTag.vue'
import SearchScopeInput, {
  type SearchScopeOption
} from '@/components/common/SearchScopeInput.vue'
import PrivacyToggleButton from '@/components/common/PrivacyToggleButton.vue'
import { useRecentUsage } from '@/composables/useRecentUsage'
import { useCardContextMenu } from '@/composables/useCardContextMenu'
import { useListSelection } from '@/composables/useListSelection'
import BulkSelectionBar from '@/components/common/BulkSelectionBar.vue'
import { matchesGroupFilter } from '@/utils/groups'
import { daysInRange, inRange } from '@/utils/listFilter'
import {
  type GatewayHistoryMetric,
  keyDaysRemaining,
  keyIssue,
  keyStatusKey,
  keyTier,
  keyUsageRatio as usageRatio
} from '@/utils/keyEntry'
import KeyCard from '@/components/keys/KeyCard.vue'
import ModelListModal from '@/components/common/ModelListModal.vue'
import BatchKeyModelsModal from '@/components/keys/BatchKeyModelsModal.vue'
import { NO_BATCH_QUERY_HITS, notifyBatchQueryResult, runBatchQuery } from '@/utils/batchQuery'
import { createScopedSearchText } from '@/utils/searchText'
import { isTrashed } from '@shared/itemGroups'
import { keyGroupApi } from '@/utils/groupApi'
import { DEFAULT_REGION } from '@shared/regions'
import type {
  AccountDisplayMode,
  KeyEntry,
  KeyFilter,
  KeyGatewayConflict,
  KeyStatus,
  KiroModelInfo,
  KiroCapability,
  SubscriptionType
} from '@shared/types'

const store = useKeysStore()
const settingsStore = useSettingsStore()
const { maskKey } = usePrivacy()

/**
 * 工具栏那一排的控件尺寸：大尺寸下用标准尺寸，默认尺寸下仍用 small。
 * 写死 small 时，选了大尺寸后这排和上方的添加 / 导入 / 导出差两档，看着不像一个页面。
 */
const toolbarSize = computed(() => settingsStore.toolbarSize)
const { data, status, activeKey, loading } = storeToRefs(store)
const search = ref('')

/** 搜索范围：默认智能搜索（Key + 邮箱 + 备注），也可以只搜某一个字段 */
type SearchScope = 'all' | 'key' | 'email' | 'note'
const SEARCH_SCOPES: SearchScopeOption[] = [
  { value: 'all', label: 'Search all', placeholder: 'Search API key, email, or note' },
  { value: 'key', label: 'API Key', placeholder: 'Search API keys' },
  { value: 'email', label: 'Email', placeholder: 'Search email' },
  { value: 'note', label: 'Note', placeholder: 'Search notes' }
]
const searchScope = ref<SearchScope>('all')

// 旧版 Kiro 不读端点覆盖，开启网关会「写成功但请求照旧」，加载时探测一次并给出提示
const capability = ref<KiroCapability | null>(null)
const gatewayUnsupported = computed(() => capability.value?.supportsKeyGateway === false)
async function detectCapability(): Promise<void> {
  const res = await window.api.getKiroCapability()
  if (res.success && res.data) capability.value = res.data
}

const addOpen = ref(false)
const importOpen = ref(false)

const editOpen = ref(false)
const editId = ref('')
const editNote = ref('')
const exportOpen = ref(false)
const detailTarget = ref<KeyEntry | null>(null)
const testTarget = ref<KeyEntry | null>(null)
const batchTestOpen = ref(false)
const batchModelsOpen = ref(false)
const usageTarget = ref<KeyEntry | null>(null)
const gatewayHistoryTarget = ref<KeyEntry | null>(null)
const gatewayHistoryMetric = ref<GatewayHistoryMetric>('requests')
const selectedIds = ref<string[]>([])

const filterOpen = ref(false)
/** 筛选条件常驻本页：面板收起后条件仍然生效 */
const filter = ref<KeyFilter>({ subscriptions: [], statuses: [], groupIds: [] })

/** 空条件模板：重置时复用，避免漏掉某个新加的字段 */
function emptyFilter(): KeyFilter {
  return { subscriptions: [], statuses: [], groupIds: filter.value.groupIds }
}

/** 筛选面板里生效的条件数量，显示在筛选按钮的角标上 */
const activeFilterCount = computed(() => {
  const f = filter.value
  return (
    f.subscriptions.length +
    f.statuses.length +
    // 分组筛选另有独立按钮与角标，这里不重复计入
    // != null：输入框清空时给的是 null，按 !== undefined 判断会把它算成一个生效条件
    (f.usageMin != null ? 1 : 0) +
    (f.usageMax != null ? 1 : 0) +
    (f.creditMin != null ? 1 : 0) +
    (f.creditMax != null ? 1 : 0) +
    (f.remainingMin != null ? 1 : 0) +
    (f.remainingMax != null ? 1 : 0) +
    (f.daysRemainingMin != null ? 1 : 0) +
    (f.daysRemainingMax != null ? 1 : 0) +
    // 导入时间是一个区间，两端一起设置 / 清空，只算一项
    (f.createdFrom != null || f.createdTo != null ? 1 : 0)
  )
})

/** 重置只清筛选面板自己的条件，分组筛选有独立按钮与「清除分组筛选」 */
function resetFilter(): void {
  filter.value = emptyFilter()
}

// ============ 分组 ============
const groupOpen = ref(false)
const groupManageOpen = ref(false)
const batchGroupOpen = ref(false)
const batchNoteOpen = ref(false)

/** 打开分组管理弹窗：先收起筛选浮层，免得两层叠在一起 */
function openGroupManage(): void {
  groupOpen.value = false
  groupManageOpen.value = true
}

function toggleGroupFilter(id: string): void {
  const list = filter.value.groupIds
  filter.value.groupIds = list.includes(id) ? list.filter((v) => v !== id) : [...list, id]
}

/**
 * 右键「设置备注 / 设置分组」只作用于那一个 Key，和批量入口共用同一个弹窗。
 * 设置备注沿用卡片上已有的「修改备注」弹窗。
 */
const groupTarget = ref<KeyEntry | null>(null)
const groupPickIds = computed(() => (groupTarget.value ? [groupTarget.value.id] : selectedIds.value))

function closeGroupPicker(): void {
  batchGroupOpen.value = false
  groupTarget.value = null
}

// ============ 回收站 ============
/** 是否正在看回收站：打开时列表、搜索、筛选只作用于回收站里的 Key */
const trashView = ref(false)

// ============ 批量查询 ============
const batchQueryOpen = ref(false)
/**
 * 批量查询的关键字（一行一个，已转小写、去重）；
 * 按 API Key / 绑定邮箱 / 备注模糊匹配，命中任意一个关键字即显示。
 */
const batchQuery = ref<string[]>([])

/** 搜索与批量查询共用的小写文本，各搜索范围对应的字段；取值与缓存见 createScopedSearchText */
const queryTextOf = createScopedSearchText<KeyEntry, SearchScope>({
  all: (entry) => `${entry.key} ${entry.email ?? ''} ${entry.note ?? ''}`,
  key: (entry) => entry.key,
  email: (entry) => entry.email ?? '',
  note: (entry) => entry.note ?? ''
})

/**
 * Key 列表本身。data 是整体替换的，只切换网关开关 / 当前 Key 时 keys 数组不变：
 * 依赖这里而不是 data 的计算属性不会因此重新筛选。
 */
const keyList = computed(() => data.value.keys)

/** 当前所在这一边（正常列表或回收站）的 Key，顺序与 keys 一致；批量查询、筛选与统计共用 */
const sideKeys = computed(() => {
  const inTrash = trashView.value
  return keyList.value.filter((entry) => isTrashed(entry) === inTrash)
})

/** 批量查询结果：只在当前所在的一边里查，不受其它筛选影响，「未找到」就是真的不在这里 */
const batchQueryResult = computed(() => {
  if (!batchQuery.value.length) return null
  // 批量查询固定按「Key + 邮箱 + 备注」匹配，不跟搜索框的范围选择走
  return runBatchQuery(sideKeys.value, (entry) => queryTextOf(entry, 'all'), batchQuery.value)
})

const batchQueryHits = computed(() => batchQueryResult.value ?? NO_BATCH_QUERY_HITS)

function applyBatchQuery(values: string[]): void {
  batchQuery.value = values
  batchQueryOpen.value = false
  notifyBatchQueryResult(values.length, batchQueryHits.value)
}

function toggleTrashView(): void {
  trashView.value = !trashView.value
  // 两边条目互不可见，勾选状态跨视图没有意义
  selectedIds.value = []
}

async function moveToTrash(ids: string[], trashed: boolean): Promise<void> {
  const error = await store.setTrashed(ids, trashed)
  if (error) return void message.error(error)
  const moved = new Set(ids)
  selectedIds.value = selectedIds.value.filter((id) => !moved.has(id))
  clearDeletedKeyUi(ids)
  message.success(
    trashed ? `Moved ${ids.length} API keys to trash` : `Restored ${ids.length} API keys`
  )
}

// ============ 展示形态 ============
/** 与账号列表同一套三形态，各记一份设置，两边可以不一样 */
const displayMode = computed(() => settingsStore.settings.keyDisplayMode)

function setDisplayMode(mode: AccountDisplayMode): void {
  void settingsStore.update({ keyDisplayMode: mode })
}

/** 分组读写门面，与账号列表共用同一组分组组件 */
const groupApi = keyGroupApi()

/** 批量备注：覆盖式改写所选 Key 的备注，留空即清空 */
const savingNote = ref(false)

async function applyBatchNote(note: string): Promise<void> {
  savingNote.value = true
  try {
    const res = await store.setNoteForKeys(selectedIds.value, note)
    if (res.error) return void message.error(res.error)
    message.success(
      note.trim() ? `Set notes for ${res.changed ?? 0} keys` : `Cleared notes for ${res.changed ?? 0} keys`
    )
    batchNoteOpen.value = false
  } finally {
    savingNote.value = false
  }
}

/**
 * 每种形态的单元格预估高度与最小列宽。
 * 列表模式给一个不可能满足的列宽，列数就恒为 1，虚拟滚动那边不用开分支。
 */
const gridLayout = computed(() => {
  switch (displayMode.value) {
    case 'compact':
      return { minColumnWidth: 350, estimatedHeight: 270 }
    case 'list':
      return { minColumnWidth: 100000, estimatedHeight: 148 }
    default:
      return { minColumnWidth: 350, estimatedHeight: 320 }
  }
})

/**
 * 一张带报错的卡片比同类卡片高出多少像素 = 报错行本身 + 它上面那道间距。
 * 与下面 .error-line 的样式硬绑定：行高 18 + 上下各 3px padding = 24，
 * 再加 8px 间距（卡片 / 紧凑的 row-gap 与列表的网格行间距都是 8）= 32。
 * 三种形态取值相同，所以用一个常量；改样式要同步改这里。
 */
const ERROR_ROW_EXTRA = 32

function keyItemExtra(entry: KeyEntry): number {
  return keyIssue(entry) ? ERROR_ROW_EXTRA : 0
}

/** 筛选面板的命中计数：按全部 Key 统计，不受当前筛选影响 */
const keyStats = computed(() => {
  const bySubscription: Record<SubscriptionType, number> = {
    Free: 0,
    Pro: 0,
    Pro_Plus: 0,
    Pro_Max: 0,
    Power: 0,
    Teams: 0,
    Student: 0
  }
  const byStatus: Record<KeyStatus, number> = { normal: 0, error: 0, unchecked: 0 }
  // 只统计当前所在的一边（正常列表或回收站），筛选面板上的数字才和列表对得上
  for (const entry of sideKeys.value) {
    const tier = keyTier(entry)
    bySubscription[tier] = (bySubscription[tier] ?? 0) + 1
    const status = keyStatusKey(entry)
    byStatus[status] = (byStatus[status] ?? 0) + 1
  }
  return { bySubscription, byStatus }
})
const configOpen = ref(false)
const configKrs = ref(19830)
const configCps = ref(19831)
const savingConfig = ref(false)
/** 正在换区的 Key */
const regionTarget = ref<KeyEntry | null>(null)
const regionValue = ref(DEFAULT_REGION)
const savingRegion = ref(false)
const syncingAll = ref(false)
const busyActions = ref(new Set<string>())

/**
 * 刷新按钮的加载态。除了本页发起的批量刷新，还要带上 store 的 syncRunning，
 * 这样自动刷新那一轮也能在按钮上反映出来（自动刷新只调 store，不经过本地 ref）。
 */
const syncing = computed(() => syncingAll.value || store.syncRunning)

type RestartPromptReason = 'gateway-enabled' | 'gateway-disabled' | 'key-selected'
interface RestartPrompt {
  reason: RestartPromptReason
  keyId?: string
  needRestart: boolean
}
const restartPrompt = ref<RestartPrompt | null>(null)
const restartingIde = ref(false)

/** 其它本地网关已接管 IDE 时的强制接管提示 */
const conflictPrompt = ref<{ conflict: KeyGatewayConflict; keyId?: string } | null>(null)
const inspectingConflict = ref(false)
const forcingTakeover = ref(false)

/**
 * 开关网关前的确认弹窗。
 * select：网关未开启时点了某张卡片的「使用」，确认后开启网关并用这个 Key；
 * toggle：工具栏的开启 / 关闭网关，开启时用列表最上方的 Key。
 *
 * 写在模板里而不是 Modal.confirm：Modal.confirm 不在 a-config-provider 里，
 * 「设置 → 外观 → 控件尺寸」管不到它的按钮，宽度也是写死的 416。
 */
type GatewayConfirm =
  | { kind: 'select'; entry: KeyEntry }
  | { kind: 'toggle'; enabling: boolean; entry?: KeyEntry }
const gatewayConfirm = ref<GatewayConfirm | null>(null)
const gatewayConfirmBusy = ref(false)
const restartPromptTitle = computed(() => {
  if (restartPrompt.value?.reason === 'gateway-enabled') return 'API key gateway enabled'
  if (restartPrompt.value?.reason === 'gateway-disabled') return 'API key gateway disabled'
  return 'Current API key changed'
})
const restartPromptKeyLabel = computed(() => {
  const keyId = restartPrompt.value?.keyId
  if (!keyId) return undefined
  const entry = data.value.keys.find((item) => item.id === keyId)
  return entry ? keyConfirmationLabel(entry) : undefined
})
const restartPromptMessage = computed(() => {
  const prompt = restartPrompt.value
  if (!prompt) return ''
  const keyLabel = restartPromptKeyLabel.value
  if (prompt.reason === 'key-selected') {
    return `Switched to ${keyLabel || 'the new API key'}. New gateway requests use it immediately.`
  }
  if (prompt.reason === 'gateway-disabled') {
    return prompt.needRestart
      ? 'Gateway disabled. Restart Kiro IDE to reload the official endpoint.'
      : 'Gateway disabled and the official Kiro IDE endpoint restored.'
  }
  const enabledText = keyLabel
    ? `Gateway enabled with ${keyLabel} as the current key.`
    : 'API key gateway enabled.'
  return prompt.needRestart
    ? `${enabledText} Restart Kiro IDE to reload the gateway endpoint.`
    : `${enabledText} If the IDE session does not reconnect, restart it.`
})

/** API Key 没有会过期的 Token，排序项里不列 Token 有效期 */
const sortFields = SORT_FIELDS.filter((item) => item.field !== 'token')
const sortKey = persistentSortKey('kal:keys-sort', sortFields)

/** Key 在积分变化日志里的 id 带 key: 前缀，与账号区分 */
const usageSubjectId = (entry: KeyEntry): string => `key:${entry.id}`

/*
 * 近半小时 / 近 1 小时积分用量：只在选了这两种排序时向主进程批量取。
 * Key 数据整表替换即表示有同步结果写回（用量可能变了），据此重取。
 */
const recentUsage = useRecentUsage({
  sortKey,
  subjectIds: () =>
    data.value.keys.filter((entry) => isTrashed(entry) === trashView.value).map(usageSubjectId),
  version: () => data.value.keys
})

/**
 * 筛选结果（保持 keys 的原始顺序，未排序）。
 * 与排序拆开：只改排序方式、近期用量刷新、切换当前 Key 时只需重排，不必重新筛选。
 */
const matchedKeys = computed(() => {
  const needle = search.value.trim().toLowerCase()
  const {
    subscriptions,
    statuses,
    groupIds,
    usageMin,
    usageMax,
    creditMin,
    creditMax,
    remainingMin,
    remainingMax,
    daysRemainingMin,
    daysRemainingMax,
    createdFrom,
    createdTo
  } = filter.value
  const groupSet = groupIds.length ? new Set(groupIds) : null
  // 分组表先取出来，判断时不必每次都经过 store 的 getter；只在按分组筛选时才需要它
  const groupLookup = groupSet ? store.groupMap : null
  const groupExists = (id: string): boolean => !!groupLookup?.has(id)
  const queryMatched = batchQueryResult.value?.matched ?? null
  const scope = searchScope.value
  // 没设用量范围时不必为每个 Key 算用量比例
  const usageRanged = usageMin != null || usageMax != null
  // 回收站与正常列表互不可见：搜索与筛选都只作用于当前所在的那一边（sideKeys）
  return sideKeys.value.filter((entry) => {
    // 批量查询：命中任意一个关键字（Key / 邮箱 / 备注模糊匹配）
    if (queryMatched && !queryMatched.has(entry.id)) return false
    // 搜索：智能搜索走 Key + 邮箱 + 备注，选了具体字段就只搜那一个
    if (needle && !queryTextOf(entry, scope).includes(needle)) return false
    // 多分组：命中所选任一分组即可；分组都已被删除的 Key 视为未分组
    if (groupSet && !matchesGroupFilter(entry, groupSet, groupExists)) return false
    if (subscriptions.length && !subscriptions.includes(keyTier(entry))) return false
    if (statuses.length && !statuses.includes(keyStatusKey(entry))) return false
    // 范围条件（含两端、未设置的一端不限、天数缺值的处理）见 utils/listFilter
    if (usageRanged && !inRange(usageRatio(entry), usageMin, usageMax)) return false
    // 积分：按总积分（额度上限）过滤
    if (!inRange(entry.totalCredits || 0, creditMin, creditMax)) return false
    // 剩余积分：总积分 − 已用积分，超额使用时按 0 算
    const remaining = Math.max(0, (entry.totalCredits || 0) - (entry.usedCredits || 0))
    if (!inRange(remaining, remainingMin, remainingMax)) return false
    if (!daysInRange(keyDaysRemaining(entry), daysRemainingMin, daysRemainingMax)) return false
    // 导入时间：界面给过来的是精确到秒的时刻
    if (!inRange(entry.createdAt, createdFrom, createdTo)) return false
    return true
  })
})

/** 界面上的卡片顺序：活跃的 Key 置顶，其余按所选排序 */
const filteredKeys = computed(() => {
  // 排序比较器每次比较都会读，先取出来，免得反复经过响应式 getter
  const activeId = data.value.activeKeyId
  // 用量比例算一次记下来：比较器里每次比较要算两遍，n log n 次就是一笔不小的开销
  const ratios = new Map<string, number>()
  const ratioOf = (entry: KeyEntry): number => {
    let value = ratios.get(entry.id)
    if (value === undefined) ratios.set(entry.id, (value = usageRatio(entry)))
    return value
  }
  const compare = compareBy(
    sortKey.value,
    (entry: KeyEntry, field: SortField) => {
      if (field === 'email') return entry.email
      // 没有积分变化记录的 Key 算缺值，排到最后；有记录但这段时间没消耗的是 0
      if (field === 'recent30' || field === 'recent60') {
        return recentUsage.valueOf(usageSubjectId(entry), field)
      }
      // 没查到过额度的 Key 三项积分都算缺值，排到最后
      const total = entry.totalCredits
      if (field === 'usage') return total ? ratioOf(entry) : undefined
      if (field === 'usedCredits') return total ? entry.usedCredits || 0 : undefined
      if (field === 'remainingCredits') return total ? total - (entry.usedCredits || 0) : undefined
      if (field === 'reset') return keyDaysRemaining(entry) ?? undefined
      return field === 'createdAt' ? entry.createdAt : undefined
    },
    (entry: KeyEntry) => entry.createdAt
  )
  // matchedKeys 是缓存着的计算结果，复制一份再排，不能就地改它
  return matchedKeys.value.slice().sort((a, b) => {
    const active = Number(b.id === activeId) - Number(a.id === activeId)
    if (active) return active
    return compare(a, b)
  })
})

/**
 * 开启网关时默认使用的 Key：取界面上第一张卡片，保证弹窗里念的 Key 与用户看到的一致。
 * data.keys 是插入顺序（最早添加在前），与卡片的「活跃优先 + 排序 + 搜索」结果不同，
 * 直接用 keys[0] 会选中一个界面上根本不在首位的 Key。
 * 搜索把列表过滤空时回退到原始首个，避免明明有 Key 却提示先添加。
 */
const firstListedKey = computed<KeyEntry | undefined>(
  () => filteredKeys.value[0] ?? data.value.keys[0]
)

/** 虚拟网格使用稳定 ID 复用可见卡片，筛选和排序时不会错位。 */
function keyItemKey(entry: KeyEntry): string {
  return entry.id
}

/**
 * 勾选：全选 / 半选状态、单击与 Shift 范围勾选、Ctrl / Cmd + A 勾选当前筛选结果（见 useListSelection）。
 * batchScopeSuffix 是批量操作按钮的范围后缀：有勾选时把实际会处理的条数（全部勾选数）带到按钮上。
 */
const {
  selectedSet,
  allVisibleSelected,
  someVisibleSelected,
  visibleSelectedCount,
  batchScopeSuffix,
  toggleSelect,
  toggleSelectVisible
} = useListSelection<KeyEntry>({
  selectedIds,
  items: () => filteredKeys.value
})
/**
 * 批量操作（刷新、测活）的共同目标：有勾选就处理全部勾选项，否则处理当前列表全部。
 *
 * 勾选项包括被当前筛选挡住、看不见的那些——与「批量操作（N个）」「删除（N个）」口径一致，
 * 否则会出现「显示勾选了 1 个，点刷新却说没有可刷新的」。
 * 顺序按界面卡片，看不见的排在后面；只取当前所在的一边（正常列表 / 回收站）。
 */
const batchTargets = computed(() => {
  if (!selectedIds.value.length) return filteredKeys.value
  const visible = filteredKeys.value.filter((entry) => selectedSet.value.has(entry.id))
  const shown = new Set(visible.map((entry) => entry.id))
  const hidden = data.value.keys.filter(
    (entry) =>
      selectedSet.value.has(entry.id) && !shown.has(entry.id) && isTrashed(entry) === trashView.value
  )
  return [...visible, ...hidden]
})
// 复用筛选面板那一次遍历的结果，口径与状态 chip 完全一致
const normalCount = computed(() => keyStats.value.byStatus.normal)
const errorCount = computed(() => keyStats.value.byStatus.error)

/**
 * API Key 是否遮蔽只由全局「隐私打码」决定，本页所有展示位置一律走这里。
 * 接管面板、删除确认等处不要另写无条件打码的实现，否则关掉开关也看不到完整 Key。
 */
function displayKey(key: string): string {
  return maskedKey(key, maskKey('apiKey'))
}


/** 备注同样跟随隐私打码：里面常写着用途、渠道等不比邮箱次要的信息 */
function displayNote(note?: string): string {
  return maskedNote(note, maskKey('note'))
}

const usageSubject = computed(() => {
  const entry = usageTarget.value
  if (!entry) return null
  return {
    id: `key:${entry.id}`,
    label: displayKey(entry.key),
    percentUsed: usageRatio(entry),
    noun: 'API Key'
  }
})

// v-if unmounts the dialog before Ant's focus restoration runs.
let historyTrigger: HTMLElement | null = null

function closeGatewayHistory(): void {
  gatewayHistoryTarget.value = null
  const trigger = historyTrigger
  historyTrigger = null
  void nextTick(() => trigger?.focus({ preventScroll: true }))
}

function openGatewayHistory(entry: KeyEntry, metric: GatewayHistoryMetric): void {
  historyTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  gatewayHistoryMetric.value = metric
  gatewayHistoryTarget.value = entry
}

type BusyAction = 'select' | 'sync'

function actionBusy(id: string, action: BusyAction): boolean {
  return busyActions.value.has(`${id}:${action}`)
}

function setBusy(id: string, action: BusyAction, busy: boolean): void {
  const next = new Set(busyActions.value)
  const key = `${id}:${action}`
  busy ? next.add(key) : next.delete(key)
  busyActions.value = next
}

function openEdit(entry: KeyEntry): void {
  detailTarget.value = null
  editId.value = entry.id
  editNote.value = entry.note || ''
  editOpen.value = true
}

async function submitEdit(): Promise<void> {
  const error = await store.update(editId.value, editNote.value)
  if (error) return void message.error(error)
  editOpen.value = false
  message.success('Note saved')
}

function clearDeletedKeyUi(ids: string[]): void {
  const deleted = new Set(ids)
  if (detailTarget.value && deleted.has(detailTarget.value.id)) detailTarget.value = null
  if (testTarget.value && deleted.has(testTarget.value.id)) testTarget.value = null
  if (usageTarget.value && deleted.has(usageTarget.value.id)) usageTarget.value = null
  if (gatewayHistoryTarget.value && deleted.has(gatewayHistoryTarget.value.id)) {
    gatewayHistoryTarget.value = null
  }
  if (regionTarget.value && deleted.has(regionTarget.value.id)) regionTarget.value = null
  if (modelsTarget.value && deleted.has(modelsTarget.value.id)) modelsTarget.value = null
  if (editOpen.value && deleted.has(editId.value)) editOpen.value = false
  if (restartPrompt.value?.keyId && deleted.has(restartPrompt.value.keyId)) {
    restartPrompt.value = null
  }
  if (conflictPrompt.value?.keyId && deleted.has(conflictPrompt.value.keyId)) {
    conflictPrompt.value = null
  }
  const confirmEntry = gatewayConfirm.value?.entry
  if (confirmEntry && deleted.has(confirmEntry.id)) gatewayConfirm.value = null
  busyActions.value = new Set(
    [...busyActions.value].filter((key) => !deleted.has(key.slice(0, key.lastIndexOf(':'))))
  )
}

function remove(entry: KeyEntry): void {
  const doRemove = async (): Promise<void> => {
    const error = await store.remove(entry.id)
    if (error) return void message.error(error)
    selectedIds.value = selectedIds.value.filter((id) => id !== entry.id)
    clearDeletedKeyUi([entry.id])
    message.success('Deleted')
  }
  if (!settingsStore.settings.confirmBeforeDeleteApiKey) {
    void doRemove()
    return
  }
  const label = displayNote(entry.note) || displayKey(entry.key)
  // 正常列表里多一个「放入回收站」；已在回收站里的再删就是彻底删除
  confirmDelete({
    title: trashView.value ? 'Permanently delete API key' : 'Delete API key',
    content: trashView.value
      ? `Permanently delete ${label}? This cannot be undone.`
      : `Delete ${label}? This cannot be undone. You can also move it to trash.`,
    onOk: doRemove,
    onTrash: trashView.value ? undefined : () => moveToTrash([entry.id], true)
  })
}

function keyConfirmationLabel(entry: KeyEntry): string {
  const key = displayKey(entry.key)
  const note = displayNote(entry.note)
  return note ? `${note}（${key}）` : key
}

async function applySelection(entry: KeyEntry): Promise<void> {
  if (actionBusy(entry.id, 'select')) return
  setBusy(entry.id, 'select', true)
  try {
    const error = await store.select(entry.id)
    if (error) return void message.error(error)
    restartPrompt.value = {
      reason: 'key-selected',
      keyId: entry.id,
      needRestart: false
    }
  } finally {
    setBusy(entry.id, 'select', false)
  }
}

/**
 * 开启网关前先探测是否已被其它本地网关接管。
 * 返回 true 表示已弹出强制接管弹窗，调用方不要再走常规确认。
 */
async function guardConflict(keyId?: string): Promise<boolean> {
  inspectingConflict.value = true
  try {
    const result = await store.inspectConflict()
    if (result.conflict) {
      conflictPrompt.value = { conflict: result.conflict, keyId }
      return true
    }
    // 探测本身失败不阻断开启：真正冲突时主进程仍会拒绝，并在下方引导强制接管
    if (result.error) message.warning(result.error)
    return false
  } finally {
    inspectingConflict.value = false
  }
}

/** 开启失败时的兜底：竞态下别的网关抢先接管，仍给出强制接管入口 */
async function handleEnableError(error: string, keyId?: string): Promise<boolean> {
  if (error.includes('本地网关') && (await guardConflict(keyId))) return true
  message.error(`Could not enable gateway: ${error}`)
  return false
}

async function enableGatewayAndSelect(entry: KeyEntry): Promise<void> {
  if (actionBusy(entry.id, 'select')) return
  setBusy(entry.id, 'select', true)
  try {
    const error = await store.setEnabled(true, entry.id)
    if (error) {
      if (await handleEnableError(error, entry.id)) return
      throw new Error(error)
    }

    restartPrompt.value = {
      reason: 'gateway-enabled',
      keyId: entry.id,
      needRestart: status.value?.needRestart ?? true
    }
  } finally {
    setBusy(entry.id, 'select', false)
  }
}

async function confirmEnableGatewayAndSelect(entry: KeyEntry): Promise<void> {
  if (await guardConflict(entry.id)) return
  gatewayConfirm.value = { kind: 'select', entry }
}

const gatewayConfirmTitle = computed(() => {
  const prompt = gatewayConfirm.value
  if (prompt?.kind === 'select') return 'API key gateway is disabled'
  return prompt?.enabling ? 'Enable API key gateway' : 'Disable API key gateway'
})

const gatewayConfirmContent = computed(() => {
  const prompt = gatewayConfirm.value
  if (!prompt) return ''
  if (prompt.kind === 'select') {
    return `Enable the gateway before switching to ${keyConfirmationLabel(prompt.entry)}. Kiro IDE AI requests will use the local gateway.`
  }
  return prompt.enabling
    ? `Kiro IDE requests will use the local gateway and first API key: ${prompt.entry ? keyConfirmationLabel(prompt.entry) : ''}`
    : 'Disabling the gateway restores the official Kiro IDE endpoint.'
})

const gatewayConfirmOkText = computed(() => {
  const prompt = gatewayConfirm.value
  if (prompt?.kind === 'select') return 'Enable gateway and use this API key'
  return prompt?.enabling ? 'Enable gateway' : 'Disable gateway'
})

/** 关闭网关用红色确认按钮，开启用主色 */
const gatewayConfirmDanger = computed(
  () => gatewayConfirm.value?.kind === 'toggle' && !gatewayConfirm.value.enabling
)

/** 执行中不让关：请求已经发出去，关掉弹窗也撤不回 */
function closeGatewayConfirm(): void {
  if (!gatewayConfirmBusy.value) gatewayConfirm.value = null
}

/**
 * 确认后执行，完成即关掉弹窗。
 * enableGatewayAndSelect 失败且没转去强制接管时会抛错，此时保持弹窗打开（与原先 Modal.confirm 的行为一致），
 * 失败原因 handleEnableError 已经提示过，这里不再重复。
 */
async function submitGatewayConfirm(): Promise<void> {
  const prompt = gatewayConfirm.value
  if (!prompt || gatewayConfirmBusy.value) return
  gatewayConfirmBusy.value = true
  try {
    if (prompt.kind === 'select') await enableGatewayAndSelect(prompt.entry)
    else await toggleGateway(prompt.enabling, prompt.entry)
    gatewayConfirm.value = null
  } catch {
    /* 见上方注释 */
  } finally {
    gatewayConfirmBusy.value = false
  }
}

/** 结束占用旧端点的其它本地网关，并把端点强制改写到本应用 */
async function forceTakeover(): Promise<void> {
  const prompt = conflictPrompt.value
  if (!prompt || forcingTakeover.value) return
  forcingTakeover.value = true
  try {
    const error = await store.setEnabled(true, prompt.keyId, true)
    if (error) return void message.error(`Takeover failed: ${error}`)
    conflictPrompt.value = null
    message.success('Kiro IDE endpoint taken over')
    restartPrompt.value = {
      reason: 'gateway-enabled',
      keyId: prompt.keyId ?? data.value.activeKeyId ?? undefined,
      needRestart: status.value?.needRestart ?? true
    }
  } finally {
    forcingTakeover.value = false
  }
}

function select(entry: KeyEntry): void {
  if (entry.id === data.value.activeKeyId || actionBusy(entry.id, 'select')) return
  if (gatewayUnsupported.value) {
    showUnsupportedModal()
    return
  }
  if (!data.value.enabled) {
    void confirmEnableGatewayAndSelect(entry)
    return
  }
  confirmUseApiKey(keyConfirmationLabel(entry), () => applySelection(entry))
}

async function sync(entry: KeyEntry): Promise<void> {
  setBusy(entry.id, 'sync', true)
  try {
    const error = await store.sync(entry.id)
    if (error) return void message.error(error)
    message.success('Subscription and quota synced')
  } finally {
    setBusy(entry.id, 'sync', false)
  }
}

async function syncAll(): Promise<void> {
  // 与批量测活共用目标口径：勾选项同样只取界面上可见的那些
  const scope = batchTargets.value
  const isFullRun = !selectedIds.value.length

  // 全量刷新时跳过确定性失败的 Key（凭证被拒、403、封禁），省下必然白跑的请求。
  // 勾选场景不跳过：用户已经明确指定了目标。单个卡片的刷新按钮同样不受影响。
  const targets = isFullRun ? scope.filter((entry) => !shouldSkipKeyUsageRefresh(entry)) : scope
  const skipped = scope.length - targets.length
  if (!targets.length) {
    return void message.info(
      skipped ? `Skipped ${skipped} invalid API keys` : 'No API keys to refresh'
    )
  }

  syncingAll.value = true
  try {
    const result = await store.syncMany(targets.map((entry) => entry.id))
    if (result.error) return void message.error(result.error)
    // 只有刷了当前列表全部才算「刷了全量」，据此把自动刷新整轮往后顺延；被终止的不算
    if (isFullRun && !result.aborted) store.scheduleUsageRefresh()
    const skippedText = skipped ? `, skipped ${skipped}` : ''
    const verb = result.aborted ? 'stopped' : 'complete'
    const text = `Usage refresh ${verb}: ${result.success} succeeded, ${result.failed} failed${skippedText}`
    if (result.failed) message.warning(text)
    else if (result.aborted) message.info(text)
    else message.success(text)
  } finally {
    syncingAll.value = false
  }
}

function test(entry: KeyEntry): void {
  testTarget.value = entry
}

// ============ 右键菜单 ============

/**
 * 生成 API Key / 获取订阅链接要用账号的登录凭证，API Key 本身没有，
 * 所以 Key 卡片的右键菜单没有这两项。
 */
const normalMenu: ContextMenuItem[] = [
  { key: 'note', label: 'Set note', icon: EditOutlined },
  { key: 'group', label: 'Set groups', icon: AppstoreOutlined },
  { key: 'models', label: 'Fetch models', icon: BranchesOutlined },
  { key: 'trash', label: 'Move to trash', icon: RestOutlined, divided: true },
  { key: 'remove', label: 'Delete API key', icon: DeleteOutlined, danger: true }
]

/** 只作用于单个条目的菜单项：多选时也只查右键的那一个，文案不带数量 */
const SINGLE_ONLY = new Set(['models'])

/** 「查询可用模型」弹窗对应的 Key；按 id 在主进程取，明文不经渲染进程传 */
const modelsTarget = ref<KeyEntry | null>(null)

async function loadKeyModels(): Promise<KiroModelInfo[]> {
  const target = modelsTarget.value
  if (!target) return []
  const res = await window.api.listKeyModelDetails(target.id)
  if (!res.success) throw new Error(res.error || 'Could not fetch models')
  return res.data ?? []
}

const trashMenu: ContextMenuItem[] = [
  { key: 'restore', label: 'Restore from trash', icon: RollbackOutlined },
  { key: 'remove', label: 'Permanently delete', icon: DeleteOutlined, danger: true, divided: true }
]

/** 整页只有一个右键菜单实例；作用目标与高亮规则见 useCardContextMenu */
const contextMenu = useCardContextMenu<KeyEntry>({ selectedIds })
const menuTargetIds = contextMenu.targetIds
const contextIds = contextMenu.highlight

/** 卡片上「打开某个弹窗」类事件的稳定处理器：模板里写内联赋值会让每张可见卡片每次都重新渲染 */
const cardHandlers = {
  detail: (entry: KeyEntry) => (detailTarget.value = entry),
  usage: (entry: KeyEntry) => (usageTarget.value = entry),
  cli: (entry: KeyEntry) => (cliTarget.value = entry)
}

/** 作用于多项时，菜单文案带上数量 */
const contextMenuItems = computed<ContextMenuItem[]>(() => {
  const base = trashView.value ? trashMenu : normalMenu
  const count = menuTargetIds.value.length
  if (count <= 1) return base
  return base.map((item) => {
    if (SINGLE_ONLY.has(item.key)) return item
    return {
      ...item,
      label: item.key === 'remove' ? `${trashView.value ? 'Permanently delete' : 'Delete'} selected API keys (${count})` : `${item.label} (${count})`
    }
  })
})

function onContextMenu(key: string): void {
  const entry = contextMenu.target.value
  if (!entry) return
  const ids = menuTargetIds.value.length ? menuTargetIds.value : [entry.id]
  // 多项时勾选集合就是这批目标（见 useCardContextMenu），直接复用各个批量入口
  const multi = ids.length > 1
  if (key === 'note') multi ? (batchNoteOpen.value = true) : openEdit(entry)
  else if (key === 'group') multi ? (batchGroupOpen.value = true) : (groupTarget.value = entry)
  else if (key === 'models') modelsTarget.value = entry
  else if (key === 'trash') void moveToTrash([...ids], true)
  else if (key === 'restore') void moveToTrash([...ids], false)
  else if (key === 'remove') multi ? removeSelected() : remove(entry)
}

function removeSelected(): void {
  const ids = [...selectedIds.value]
  if (!ids.length) return void message.info('Select API keys first')
  const execute = async (): Promise<void> => {
    const deletedIds: string[] = []
    let failed = 0
    for (const id of ids) {
      const error = await store.remove(id)
      if (error) failed++
      else deletedIds.push(id)
    }
    const remaining = new Set(data.value.keys.map((entry) => entry.id))
    selectedIds.value = selectedIds.value.filter((id) => remaining.has(id))
    clearDeletedKeyUi(deletedIds)
    const text = `Deleted ${deletedIds.length}${failed ? `; ${failed} failed` : ''}`
    failed ? message.warning(text) : message.success(text)
  }
  if (!settingsStore.settings.confirmBeforeDeleteApiKey) return void execute()
  confirmDelete({
    title: trashView.value ? `Permanently delete ${ids.length} API keys` : `Delete ${ids.length} API keys`,
    content: trashView.value
      ? 'This cannot be undone.'
      : 'This cannot be undone. The active gateway key is protected. You can also move keys to trash.',
    onOk: execute,
    onTrash: trashView.value ? undefined : () => moveToTrash(ids, true)
  })
}

/** 「连接 Kiro CLI」弹窗对应的 Key */
const cliTarget = ref<KeyEntry | null>(null)

function copy(entry: KeyEntry): void {
  window.api.writeClipboard(entry.key)
  message.success('Full API key copied')
}

function exportKeys(): void {
  exportOpen.value = true
}

/** target 由确认弹窗传入，确保最终启用的就是弹窗里确认过的那个 Key */
async function toggleGateway(checked: boolean, target?: KeyEntry): Promise<void> {
  const targetKey = checked ? target ?? firstListedKey.value : undefined
  if (checked && !targetKey) {
    message.warning('Add an API key first')
    return
  }
  const error = await store.setEnabled(checked, targetKey?.id)
  if (error) {
    if (checked) await handleEnableError(error, targetKey?.id)
    else message.error(error)
    return
  }
  if (checked) {
    restartPrompt.value = {
      reason: 'gateway-enabled',
      keyId: targetKey?.id,
      needRestart: status.value?.needRestart ?? true
    }
  } else {
    restartPrompt.value = {
      reason: 'gateway-disabled',
      needRestart: status.value?.needRestart ?? true
    }
  }
}

/** 版本不支持弹窗：切换 Key 和开启网关共用 */
function showUnsupportedModal(): void {
  const ver = capability.value?.version
  Modal.warning({
    title: 'This Kiro version does not support the local gateway',
    content: h('div', [
      h('p', `Kiro ${ver || '(unknown version)'} does not support the local gateway.`),
      h('p', 'Update Kiro to version 0.12 or later.'),
      h(
        'a',
        {
          href: 'https://kiro.dev/downloads/',
          target: '_blank',
          rel: 'noopener noreferrer',
          style: 'display:inline-block;margin-top:8px'
        },
        'Download the latest Kiro version →'
      )
    ]),
    okText: 'OK'
  })
}

async function confirmToggleGateway(): Promise<void> {
  const enabling = !data.value.enabled
  const firstKey = firstListedKey.value
  if (enabling && gatewayUnsupported.value) {
    showUnsupportedModal()
    return
  }
  if (enabling && !firstKey) {
    message.warning('Add an API key first')
    return
  }
  if (enabling && (await guardConflict(firstKey?.id))) return
  gatewayConfirm.value = { kind: 'toggle', enabling, entry: firstKey }
}

function openConfig(): void {
  configKrs.value = data.value.ports.krs
  configCps.value = data.value.ports.cps
  configOpen.value = true
}

async function saveConfig(): Promise<void> {
  savingConfig.value = true
  try {
    const error = await store.configure(configKrs.value, configCps.value)
    if (error) return void message.error(error)
    configOpen.value = false
    message.success('Gateway settings saved')
  } finally {
    savingConfig.value = false
  }
}

// ============ 单个 Key 换区 ============

function openRegion(entry: KeyEntry): void {
  regionTarget.value = entry
  regionValue.value = entry.region
}

async function submitRegion(): Promise<void> {
  const target = regionTarget.value
  if (!target) return
  const next = regionValue.value.trim()
  if (!next) return void message.warning('Select or enter a region')
  if (next === target.region) {
    regionTarget.value = null
    return
  }
  savingRegion.value = true
  try {
    const error = await store.setRegion(target.id, next)
    if (error) return void message.error(error)
    regionTarget.value = null
    message.success(`Region changed to ${next}; quota resynced`)
  } finally {
    savingRegion.value = false
  }
}

async function restartIde(): Promise<boolean> {
  restartingIde.value = true
  try {
    const result = await window.api.restartKiroIde()
    if (!result.success || !result.data) {
      message.error(result.error || 'Could not restart Kiro IDE')
      return false
    }
    if (!result.data.started) {
      message.warning(result.data.message)
      return false
    }
    message.success(result.data.message)
    if (status.value) status.value = { ...status.value, needRestart: false }
    return true
  } catch (cause) {
    message.error(cause instanceof Error ? cause.message : 'Could not restart Kiro IDE')
    return false
  } finally {
    restartingIde.value = false
  }
}

async function confirmRestart(): Promise<void> {
  if (await restartIde()) restartPrompt.value = null
}

onMounted(() => {
  // Key 数据由 App 统一加载，避免进入本页时重复 IPC 和整表替换。
  void detectCapability()
})

/**
 * 统计已持久化，网关关闭时累计值依然要显示，所以进页面就先拉一次。
 * 但只有网关运行时才需要持续轮询（RPM 与新增请求会变），关闭后停掉定时器。
 */
watch(
  () => data.value.enabled,
  (enabled) => {
    if (enabled) store.startStatsPolling()
    else {
      store.stopStatsPolling()
      void store.refreshStats()
    }
  },
  { immediate: true }
)

onUnmounted(() => store.stopStatsPolling())
</script>

<template>
  <div class="keys-page">
    <a-card class="gateway-card" :bordered="false">
      <div class="gateway-row">
        <div class="gateway-main">
          <div class="gateway-title">
            <strong>API key gateway</strong>
            <a-tag :color="status?.ideTakenOver ? 'success' : data.enabled ? 'warning' : 'default'">
              {{ status?.ideTakenOver ? 'Running' : data.enabled ? 'Starting' : 'Disabled' }}
            </a-tag>
            <a-tooltip
              v-if="status?.endpointsHijacked"
              title="Kiro IDE reset the endpoint; the app restored the gateway. Check that settings.json is writable if this persists."
            >
              <a-tag color="warning">Endpoint automatically restored</a-tag>
            </a-tooltip>
          </div>
          <div class="gateway-desc">
            Current: {{
              displayNote(activeKey?.note) ||
              (activeKey ? displayKey(activeKey.key) : 'No key selected')
            }}
            · {{ activeKey?.region || status?.region || DEFAULT_REGION }}
            · KRS {{ data.ports.krs }} / CPS {{ data.ports.cps }}
          </div>
          <div class="gateway-hint">
            The gateway uses the current key for AI requests without changing the IDE account.
            Default ports: KRS 19830 / CPS 19831.
          </div>
        </div>
        <a-button
          :type="data.enabled ? 'primary' : 'default'"
          :danger="data.enabled"
          :loading="loading || inspectingConflict"
          @click="confirmToggleGateway"
        >
          <template #icon><PoweroffOutlined /></template>
          {{ data.enabled ? 'Disable gateway' : 'Enable gateway' }}
        </a-button>
        <a-tooltip :title="data.enabled ? 'Disable the gateway to edit' : 'Local gateway ports'">
          <a-button :disabled="data.enabled || loading" @click="openConfig">
            <template #icon><SettingOutlined /></template>
          </a-button>
        </a-tooltip>
      </div>

      <a-alert
        v-if="gatewayUnsupported"
        class="gateway-unsupported"
        type="warning"
        show-icon
        message="This Kiro version does not support the local gateway"
      >
        <template #description>
          <span>
            Kiro {{ capability?.version || '(unknown version)' }} does not support this gateway. Update to 0.12 or later.
          </span>
          <a
            href="https://kiro.dev/downloads/"
            target="_blank"
            rel="noopener noreferrer"
            style="margin-left: 8px"
          >Download latest version →</a>
        </template>
      </a-alert>
    </a-card>

    <div class="keys-header credential-browser">
      <div class="credential-command-row">
        <div class="credential-search-tools">
          <SearchScopeInput
            v-model:value="search"
            v-model:scope="searchScope"
            :options="SEARCH_SCOPES"
          />
          <a-button
            :size="toolbarSize"
            type="text"
            class="credential-text-control"
            :class="{ 'is-active': batchQuery.length }"
            @click="batchQueryOpen = true"
          >
            Bulk search…
          </a-button>
        </div>

        <div class="credential-primary-actions">
          <a-dropdown :trigger="['click']">
            <a-button :size="toolbarSize" type="text" class="credential-text-control">
              Import &amp; export <DownOutlined class="credential-chevron" />
            </a-button>
            <template #overlay>
              <a-menu>
                <a-menu-item key="import" @click="importOpen = true">Import API keys</a-menu-item>
                <a-menu-divider />
                <a-menu-item
                  key="export"
                  :disabled="!data.keys.length"
                  :title="selectedIds.length ? 'Export selected API keys' : 'Export all API keys'"
                  @click="exportKeys"
                >
                  {{ selectedIds.length ? `Export selected (${selectedIds.length})…` : 'Export all API keys…' }}
                </a-menu-item>
              </a-menu>
            </template>
          </a-dropdown>
          <a-button :size="toolbarSize" type="primary" @click="addOpen = true">Add API key</a-button>
        </div>
      </div>

      <div class="credential-list-bar">
        <div class="credential-result-controls">
          <a-button
            v-if="trashView"
            :size="toolbarSize"
            type="text"
            class="credential-text-control"
            @click="toggleTrashView"
          >
            Back to API keys
          </a-button>
          <a-checkbox
            class="credential-select-results"
            :checked="allVisibleSelected"
            :indeterminate="someVisibleSelected"
            :disabled="!filteredKeys.length"
            :aria-label="`Select all ${filteredKeys.length} results`"
            @change="toggleSelectVisible(Boolean($event.target.checked))"
          >
            {{ filteredKeys.length }} {{ filteredKeys.length === 1 ? 'API key' : 'API keys' }}
          </a-checkbox>

          <a-popover
            v-model:open="filterOpen"
            trigger="click"
            placement="bottomRight"
            :get-popup-container="bodyPopupContainer"
          >
            <template #title>
              <div class="credential-filter-title">
                <span>Filters</span>
                <span v-if="normalCount" class="credential-filter-summary">{{ normalCount }} healthy overall</span>
              </div>
            </template>
            <template #content>
              <ApiKeyFilterPanel
                v-if="filterOpen"
                :filter="filter"
                :by-subscription="keyStats.bySubscription"
                :by-status="keyStats.byStatus"
                :matched="filteredKeys.length"
                @reset="resetFilter"
              />
            </template>
            <a-button
              :size="toolbarSize"
              type="text"
              class="credential-text-control"
              :class="{ 'is-active': activeFilterCount }"
              :aria-expanded="filterOpen"
            >
              Filters<span v-if="activeFilterCount"> ({{ activeFilterCount }})</span> <DownOutlined class="credential-chevron" />
            </a-button>
          </a-popover>

          <a-popover
            :open="groupOpen"
            trigger="click"
            placement="bottomRight"
            :get-popup-container="bodyPopupContainer"
            @open-change="(open: boolean) => (groupOpen = open)"
          >
            <template #content>
              <GroupPanel
                v-if="groupOpen"
                :api="groupApi"
                :selected="filter.groupIds"
                :matched="filteredKeys.length"
                entity="Key"
                @toggle="toggleGroupFilter"
                @clear="filter.groupIds = []"
                @manage="openGroupManage"
              />
            </template>
            <a-button
              :size="toolbarSize"
              type="text"
              class="credential-text-control"
              :class="{ 'is-active': filter.groupIds.length }"
              :aria-expanded="groupOpen"
            >
              Groups
              <span v-if="filter.groupIds.length">({{ filter.groupIds.length }})</span>
              <DownOutlined class="credential-chevron" />
            </a-button>
          </a-popover>
        </div>

        <div class="credential-view-controls">
          <a-button
            :size="toolbarSize"
            type="text"
            class="credential-text-control"
            :class="{ 'is-active': syncing }"
            :loading="syncing"
            :title="syncing
              ? `Refreshing ${selectedIds.length ? selectedIds.length + ' API keys' : 'usage'}…`
              : selectedIds.length ? `Refresh usage for ${selectedIds.length} selected API keys` : `Refresh usage for ${filteredKeys.length} matching API keys`"
            @click="syncAll"
          >
            {{ syncing ? 'Refreshing…' : `Refresh usage${batchScopeSuffix}` }}
          </a-button>

          <ListViewOptions
            v-model:sort-key="sortKey"
            :fields="sortFields"
            :display-mode="displayMode"
            :size="toolbarSize"
            scope="key"
            @change-display-mode="setDisplayMode"
          >
            <template v-if="store.trashedCount || trashView" #footer>
              <TrashToggle
                :active="trashView"
                :count="store.trashedCount"
                :size="toolbarSize"
                @toggle="toggleTrashView"
              />
            </template>
          </ListViewOptions>
          <PrivacyToggleButton :size="toolbarSize" scope="key" variant="status" />
        </div>
      </div>

      <div
        v-if="errorCount || activeFilterCount || batchQuery.length"
        class="credential-query-state"
      >
        <a-tag v-if="errorCount" color="red" :bordered="false">Issues {{ errorCount }}</a-tag>
        <a-tag v-if="activeFilterCount" color="purple" closable @close="resetFilter">
          {{ activeFilterCount }} filters active
        </a-tag>
        <BatchQueryTag
          v-if="batchQuery.length"
          :total="batchQuery.length"
          :hits="batchQueryHits.hits"
          :missing="batchQueryHits.missing"
          @edit="batchQueryOpen = true"
          @clear="batchQuery = []"
        />
      </div>

      <BulkSelectionBar
        v-if="selectedIds.length"
        selection-only
        :all-selected="allVisibleSelected"
        :partially-selected="someVisibleSelected"
        :result-count="filteredKeys.length"
        :selected-count="selectedIds.length"
        :visible-selected-count="visibleSelectedCount"
        :size="toolbarSize"
        @toggle-results="toggleSelectVisible"
        @clear="selectedIds = []"
      >
        <a-button
          v-if="trashView"
          type="text"
          class="credential-text-control"
          :size="toolbarSize"
          @click="moveToTrash([...selectedIds], false)"
        >
          Restore ({{ selectedIds.length }})
        </a-button>

        <a-dropdown v-if="!trashView" :trigger="['click']">
          <a-button type="text" class="credential-text-control" :size="toolbarSize">
            Bulk actions
            <DownOutlined class="credential-chevron" />
          </a-button>
          <template #overlay>
            <a-menu>
              <a-menu-item key="test" @click="batchTestOpen = true">
                Test selected
              </a-menu-item>
              <a-menu-item key="models" @click="batchModelsOpen = true">
                Fetch models
              </a-menu-item>
              <a-menu-item key="note" @click="batchNoteOpen = true">
                Set notes
              </a-menu-item>
              <a-menu-item key="group" @click="batchGroupOpen = true">
                Set groups
              </a-menu-item>
              <a-menu-item key="export" @click="exportKeys">
                Export selected
              </a-menu-item>
            </a-menu>
          </template>
        </a-dropdown>
        <a-button
          v-if="!trashView"
          type="text"
          class="credential-text-control"
          :size="toolbarSize"
          @click="moveToTrash([...selectedIds], true)"
        >
          Move to trash
        </a-button>
        <a-button
          type="text"
          class="credential-text-control"
          :size="toolbarSize"
          danger
          @click="removeSelected"
        >
          {{ trashView ? 'Permanently delete' : 'Delete' }}
        </a-button>
      </BulkSelectionBar>
    </div>

    <!-- API Key 卡片同样使用虚拟网格：无论总数多少，只挂载视口附近的卡片。 -->
    <!--
      key 绑定展示形态：切换形态时行高相差很大，而虚拟滚动量到的高度只允许变高，
      重挂载一次让它重新测量。
    -->
    <VirtualGrid
      v-if="filteredKeys.length"
      :key="displayMode"
      class="key-grid"
      :items="filteredKeys"
      :item-key="keyItemKey"
      :item-extra="keyItemExtra"
      :min-column-width="gridLayout.minColumnWidth"
      :gap="displayMode === 'list' ? 8 : 10"
      :estimated-height="gridLayout.estimatedHeight"
    >
      <!-- 事件一律绑定稳定的方法引用，props 没变的卡片不会被重新渲染（见 KeyCard） -->
      <template #default="{ item: entry }">
        <KeyCard
          :entry="entry"
          :stats="store.gatewayStats[entry.id]"
          :active="entry.id === data.activeKeyId"
          :selected="selectedSet.has(entry.id)"
          :context-active="contextIds.has(entry.id)"
          :mode="displayMode"
          :selecting="actionBusy(entry.id, 'select')"
          :syncing="actionBusy(entry.id, 'sync')"
          @toggle-select="toggleSelect"
          @detail="cardHandlers.detail"
          @usage="cardHandlers.usage"
          @region="openRegion"
          @history="openGatewayHistory"
          @select="select"
          @sync="sync"
          @test="test"
          @copy="copy"
          @cli="cardHandlers.cli"
          @edit="openEdit"
          @remove="remove"
          @contextmenu="contextMenu.show"
        />
      </template>
    </VirtualGrid>
    <a-empty v-else-if="trashView" class="empty" :description="store.trashedCount ? 'No keys in trash match the filters' : 'Trash is empty'">
      <a-button @click="toggleTrashView">Back to API keys</a-button>
    </a-empty>
    <a-empty v-else class="empty" :description="store.count ? 'No matching keys' : 'No API keys yet. Add one to get started.'" />

    <KiroCliConnectModal
      v-if="cliTarget"
      :open="!!cliTarget"
      :api-key="cliTarget.key"
      :display-key="displayKey(cliTarget.key)"
      @update:open="(v) => !v && (cliTarget = null)"
    />

    <AddApiKeyModal v-if="addOpen" @close="addOpen = false" />

    <ImportApiKeysModal v-if="importOpen" @close="importOpen = false" />

    <a-modal
      v-if="regionTarget"
      :open="true"
      title="Change region"
      centered
      :confirm-loading="savingRegion"
      @ok="submitRegion"
      @cancel="regionTarget = null"
    >
      <a-form layout="vertical">
        <a-form-item label="API Key">
          <div class="token-box mono">{{ regionTarget ? displayKey(regionTarget.key) : '' }}</div>
        </a-form-item>
        <a-form-item label="Region" required>
          <RegionSelect v-model:value="regionValue" />
        </a-form-item>
      </a-form>
      <a-alert
        type="warning"
        show-icon
        message="Changing region clears cached subscription, quota, and credit history; sync again afterwards."
      />
    </a-modal>

    <!-- 备注用多行输入，与账号的编辑弹窗、批量设置备注保持一致：备注常写好几件事 -->
    <a-modal v-if="editOpen" v-model:open="editOpen" title="Edit note" @ok="submitEdit">
      <a-textarea
        v-model:value="editNote"
        :rows="3"
        placeholder="Leave blank for no note"
        allow-clear
      />
    </a-modal>

    <ExportApiKeysModal v-if="exportOpen" v-model:open="exportOpen" :selected-ids="selectedIds" />

    <ModelListModal
      v-if="modelsTarget"
      :subject="displayKey(modelsTarget.key)"
      :load="loadKeyModels"
      @close="modelsTarget = null"
    />

    <BatchKeyModelsModal
      v-if="batchModelsOpen"
      :keys="batchTargets"
      @close="batchModelsOpen = false"
    />

    <BatchNoteModal
      v-if="batchNoteOpen"
      :ids="selectedIds"
      entity="Key"
      placeholder="e.g. Local gateway / Review"
      :saving="savingNote"
      @submit="applyBatchNote"
      @close="batchNoteOpen = false"
    />

    <CardContextMenu
      :open="contextMenu.state.open"
      :x="contextMenu.state.x"
      :y="contextMenu.state.y"
      :items="contextMenuItems"
      @select="onContextMenu"
      @close="contextMenu.hide"
    />
    <BatchQueryModal
      v-if="batchQueryOpen"
      fields="API key, email, and note"
      :initial="batchQuery"
      placeholder="ksk_xxxxxxxx&#10;a@gmail.com&#10;keyword in note"
      @submit="applyBatchQuery"
      @close="batchQueryOpen = false"
    />
    <GroupPickerModal
      v-if="batchGroupOpen || groupTarget"
      :api="groupApi"
      :ids="groupPickIds"
      entity="Key"
      title-entity="API Key"
      @close="closeGroupPicker"
      @manage="groupManageOpen = true"
    />
    <GroupManageModal
      v-if="groupManageOpen"
      :api="groupApi"
      entity="Key"
      @close="groupManageOpen = false"
    />

    <!-- 目标取自 filteredKeys（勾选时只取勾选项）：顺序与内容都跟界面卡片保持一致 -->
    <ApiKeyBatchTestModal
      v-if="batchTestOpen"
      v-model:open="batchTestOpen"
      :keys="batchTargets"
    />

    <ApiKeyDetailDrawer
      v-if="detailTarget"
      :key-entry="detailTarget"
      @close="detailTarget = null"
      @test="(entry) => { testTarget = entry }"
      @edit="openEdit"
      @select="select"
    />
    <ApiKeyTestModal
      v-if="testTarget"
      :key-entry="testTarget"
      @close="testTarget = null"
    />
    <UsageHistoryModal
      v-if="usageSubject"
      :subject="usageSubject"
      @close="usageTarget = null"
    />
    <GatewayHistoryModal
      v-if="gatewayHistoryTarget"
      :key-entry="gatewayHistoryTarget"
      :metric="gatewayHistoryMetric"
      @close="closeGatewayHistory"
    />

    <!-- 宽度按控件尺寸取（settings 的 confirmWidth），按钮尺寸由 App 的 a-config-provider 统一给 -->
    <a-modal
      v-if="gatewayConfirm"
      :open="true"
      :width="settingsStore.confirmWidth"
      :mask-closable="false"
      :keyboard="!gatewayConfirmBusy"
      :closable="!gatewayConfirmBusy"
      :ok-text="gatewayConfirmOkText"
      :ok-button-props="{ danger: gatewayConfirmDanger }"
      :cancel-button-props="{ disabled: gatewayConfirmBusy }"
      :confirm-loading="gatewayConfirmBusy"
      cancel-text="Cancel"
      @ok="submitGatewayConfirm"
      @cancel="closeGatewayConfirm"
    >
      <template #title>
        <span class="restart-title">
          <ExclamationCircleFilled style="color: #faad14" />
          {{ gatewayConfirmTitle }}
        </span>
      </template>
      <p class="gateway-confirm-text">{{ gatewayConfirmContent }}</p>
    </a-modal>

    <a-modal
      v-if="restartPrompt"
      :open="true"
      width="520px"
      :footer="null"
      :mask-closable="false"
      :closable="!restartingIde"
      @cancel="restartPrompt = null"
    >
      <template #title>
        <span class="restart-title">
          <CheckCircleFilled style="color: #52c41a" />
          {{ restartPromptTitle }}
        </span>
      </template>

      <p v-if="restartPrompt?.reason === 'key-selected'" class="restart-lead">
        Credential switch complete.
      </p>
      <p v-else-if="restartPrompt?.reason === 'gateway-disabled'" class="restart-lead">
        The Kiro IDE endpoint has been restored.
      </p>
      <p v-else class="restart-lead">
        The Kiro IDE endpoint now uses the local API key gateway.
      </p>

      <a-alert
        :type="restartPrompt?.needRestart ? 'warning' : 'success'"
        show-icon
        :message="restartPromptMessage"
        style="margin-bottom: 14px"
      />

      <p class="muted restart-tip">
        {{
          restartPrompt?.reason === 'key-selected'
            ? 'The gateway reads the current key live. Restart the IDE to reconnect its session.'
            : 'The running IDE may cache the old endpoint. Restart to apply the change.'
        }}
      </p>

      <a-space style="width: 100%; justify-content: flex-end">
        <a-button :disabled="restartingIde" @click="restartPrompt = null">Restart later</a-button>
        <a-button type="primary" :loading="restartingIde" @click="confirmRestart">
          <template #icon><ReloadOutlined /></template>
          Restart Kiro IDE now
        </a-button>
      </a-space>
    </a-modal>

    <a-modal
      v-if="conflictPrompt"
      :open="true"
      width="560px"
      :footer="null"
      :mask-closable="false"
      :closable="!forcingTakeover"
      @cancel="conflictPrompt = null"
    >
      <template #title>
        <span class="restart-title">
          <ExclamationCircleFilled style="color: #faad14" />
          Another local gateway controls Kiro IDE
        </span>
      </template>

      <p class="restart-lead">
        Kiro IDE points to these local addresses, indicating another gateway is active:
      </p>
      <div class="conflict-endpoints">
        <span
          v-for="endpoint in conflictPrompt?.conflict.endpoints || []"
          :key="endpoint"
          class="mono conflict-endpoint"
        >{{ endpoint }}</span>
      </div>

      <a-alert
        type="warning"
        show-icon
        style="margin-bottom: 14px"
        message="Force takeover ends local processes using these ports and switches the endpoint to this gateway."
        description="Other tools will stop controlling the endpoint. IDE extension processes may also end; restart the IDE afterwards."
      />

      <p class="muted restart-tip">
        Conflicting ports: {{ (conflictPrompt?.conflict.ports || []).join('、') || 'Unknown' }}
        · App gateway ports: KRS {{ data.ports.krs }} / CPS {{ data.ports.cps }}
      </p>

      <a-space style="width: 100%; justify-content: flex-end">
        <a-button :disabled="forcingTakeover" @click="conflictPrompt = null">Cancel</a-button>
        <a-button type="primary" danger :loading="forcingTakeover" @click="forceTakeover">
          <template #icon><PoweroffOutlined /></template>
          Stop processes and take over
        </a-button>
      </a-space>
    </a-modal>

    <a-modal
      v-if="configOpen"
      v-model:open="configOpen"
      title="Gateway settings"
      centered
      :confirm-loading="savingConfig"
      @ok="saveConfig"
    >
      <a-form layout="vertical">
        <div class="port-row">
          <a-form-item label="KRS generation port" required>
            <a-input-number v-model:value="configKrs" :min="1024" :max="65535" />
          </a-form-item>
          <a-form-item label="CPS control port" required>
            <a-input-number v-model:value="configCps" :min="1024" :max="65535" />
          </a-form-item>
        </div>
      </a-form>
      <a-alert
        message="Use the default ports unless needed. Ports must be distinct integers from 1024 to 65535."
        type="info"
        show-icon
      />
    </a-modal>
  </div>
</template>

<style scoped>
/* 整页占满内容区：头部固定，Key 卡片区独立虚拟滚动。 */
.keys-page { display: flex; flex-direction: column; gap: 16px; height: 100%; min-height: 0; }
.gateway-card { flex: 0 0 auto; border: 1px solid color-mix(in srgb, var(--kal-primary) 35%, var(--kal-border)); background: color-mix(in srgb, var(--kal-primary) 5%, transparent); }
.gateway-row { display: flex; align-items: center; gap: 12px; }
.gateway-main { flex: 1 1 auto; min-width: 0; }
.gateway-title { display: flex; flex-wrap: wrap; align-items: center; gap: 9px; font-size: 17px; }
.gateway-title > strong { font-family: var(--desk-display-font); font-size: 18px; font-weight: 650; font-stretch: 108%; font-synthesis: none; line-height: 1.35; }
.gateway-desc { margin-top: 7px; font-size: 13px; }
.gateway-hint { margin-top: 4px; color: var(--kal-muted); font-size: 12px; }
.gateway-unsupported { margin-top: 14px; }
.keys-header { flex: 0 0 auto; }
.key-grid { flex: 1 1 auto; min-height: 0; }
.empty { margin: 70px 0; }
.port-row { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.port-row :deep(.ant-input-number) { width: 100%; }
.restart-title { display: inline-flex; align-items: center; gap: 8px; }
.restart-lead { margin: 0 0 12px; }
/* 隐私打码关闭时 Key 是一长串不带空格的字符，允许在任意处折行，免得撑出弹窗 */
.gateway-confirm-text { margin: 0; overflow-wrap: anywhere; }
.restart-tip { margin: 0 0 14px; font-size: 12px; }
.conflict-endpoints { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
.conflict-endpoint { padding: 3px 8px; border-radius: 6px; background: var(--kal-block-bg); font-size: 12px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
@media (max-width: 900px) {
  .gateway-row { align-items: flex-start; flex-wrap: wrap; }
}
</style>
