<script setup lang="ts">
import { computed, h, ref, toRef, watch } from 'vue'
import { message } from 'ant-design-vue'
import {
  AppstoreOutlined,
  CrownOutlined,
  DeleteOutlined,
  DownOutlined,
  UploadOutlined,
  EditOutlined,
  KeyOutlined,
  PlusOutlined,
  RestOutlined,
  RollbackOutlined,
  BranchesOutlined
} from '@ant-design/icons-vue'
import AccountCard from '@/components/accounts/AccountCard.vue'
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
import AccountFilterPanel from '@/components/accounts/AccountFilterPanel.vue'
import VirtualGrid from '@/components/common/VirtualGrid.vue'
import AddAccountModal from '@/components/accounts/AddAccountModal.vue'
import ImportAccountsFileModal from '@/components/accounts/ImportAccountsFileModal.vue'
import ImportAccountsTextModal from '@/components/accounts/ImportAccountsTextModal.vue'
import ExportAccountsModal from '@/components/accounts/ExportAccountsModal.vue'
import EditAccountModal from '@/components/accounts/EditAccountModal.vue'
import BatchNoteModal from '@/components/common/BatchNoteModal.vue'
import GroupPickerModal from '@/components/common/GroupPickerModal.vue'
import GroupPanel from '@/components/common/GroupPanel.vue'
import GroupManageModal from '@/components/common/GroupManageModal.vue'
import BatchCreateApiKeyModal from '@/components/accounts/BatchCreateApiKeyModal.vue'
import BatchSubscriptionModal from '@/components/accounts/BatchSubscriptionModal.vue'
import BatchModelsModal from '@/components/accounts/BatchModelsModal.vue'
import ModelListModal from '@/components/common/ModelListModal.vue'
import { freshAccount } from '@/utils/freshAccount'
import ListViewOptions from '@/components/common/ListViewOptions.vue'
import { SORT_FIELDS, compareBy, persistentSortKey, type SortField } from '@/utils/listSort'
import AccountDetailDrawer from '@/components/accounts/AccountDetailDrawer.vue'
import AccountTestModal from '@/components/accounts/AccountTestModal.vue'
import CreateApiKeyModal from '@/components/accounts/CreateApiKeyModal.vue'
import UsageHistoryModal from '@/components/accounts/UsageHistoryModal.vue'
import SubscriptionModal from '@/components/accounts/SubscriptionModal.vue'
import SwitchResultModal from '@/components/accounts/SwitchResultModal.vue'
import KiroToolsCheckModal from '@/components/accounts/KiroToolsCheckModal.vue'
import { useAccountsStore, type AccountLoginAction } from '@/stores/accounts'
import { useSettingsStore } from '@/stores/settings'
import { displayEmail as maskedEmail } from '@/utils/display'
import { usePrivacy } from '@/composables/usePrivacy'
import { NO_BATCH_QUERY_HITS, notifyBatchQueryResult } from '@/utils/batchQuery'
import { accountGroupApi } from '@/utils/groupApi'
import { toPlain } from '@/utils/ipc'
import { buildExportContent } from '@/utils/transfer'
import type { CliLoginOutcome } from '@/utils/kiroToolsCheck'
import {
  bodyPopupContainer,
  confirmDanger,
  confirmDelete,
  copyText,
  notifyResult
} from '@/utils/ui'
import { shouldSkipAccountUsageRefresh } from '@shared/refreshPolicy'
import { isTrashed } from '@shared/itemGroups'
import type {
  Account,
  AccountDisplayMode,
  KiroCliLoginResult,
  KiroModelInfo,
  SwitchAccountResult
} from '@shared/types'

const accountsStore = useAccountsStore()
const settingsStore = useSettingsStore()

/**
 * 工具栏那一排的控件尺寸：大尺寸下用标准尺寸，默认尺寸下仍用 small。
 * 写死 small 时，选了大尺寸后这排和上方的添加 / 导入 / 导出差两档，看着不像一个页面。
 */
const toolbarSize = computed(() => settingsStore.toolbarSize)

const addOpen = ref(false)
/** 导入拆成两个入口：拖拽文件、粘贴文本 */
const importFileOpen = ref(false)
const importTextOpen = ref(false)

/** 「添加账号」弹窗里的导入入口：它会先关掉自己，这里只负责打开对应的导入弹窗 */
function openImport(kind: 'file' | 'text'): void {
  if (kind === 'file') importFileOpen.value = true
  else importTextOpen.value = true
}
const exportOpen = ref(false)
/** 右键「导出」指定的账号；为 null 时导出弹窗按工具栏规则（勾选项或全部） */
const exportIds = ref<string[] | null>(null)
/** 导出弹窗实际的目标：右键指定优先，否则用列表勾选 */
const exportSelectedIds = computed(() => exportIds.value ?? accountsStore.selectedIds)

/** 工具栏导出：清掉右键指定，走勾选/全部规则 */
function openExport(): void {
  exportIds.value = null
  exportOpen.value = true
}
const batchNoteOpen = ref(false)
const batchGroupOpen = ref(false)
const batchApiKeyOpen = ref(false)
const batchSubscriptionOpen = ref(false)
const batchModelsOpen = ref(false)

/** 批量生成 Key / 订阅链接的目标：全部勾选项，按界面当前排序，被筛掉的勾选项排在后面 */
const batchTargets = computed(() => {
  const selected = new Set(accountsStore.selectedIds)
  const visible = sorted.value.filter((account) => selected.has(account.id))
  const shown = new Set(visible.map((account) => account.id))
  // 被筛选挡住的勾选项也算，但只取当前所在的一边（正常列表 / 回收站）
  const side = accountsStore.trashView
  return [
    ...visible,
    ...accountsStore.accounts.filter(
      (a) => selected.has(a.id) && !shown.has(a.id) && isTrashed(a) === side
    )
  ]
})
const editTarget = ref<Account | null>(null)
const detailTarget = ref<Account | null>(null)
const testTarget = ref<Account | null>(null)
const apiKeyTarget = ref<Account | null>(null)
const usageTarget = ref<Account | null>(null)
/** 每个账号当前进行中的操作 key，用于只给被点的按钮加载态 */
const rowBusy = ref<Record<string, string | undefined>>({})

const sortKey = persistentSortKey('kal:accounts-sort', SORT_FIELDS)

/**
 * 密钥刷新与用量刷新各走一条通道，可以同时跑；自动刷新与手动批量刷新共用 runBatch，
 * 所以这里能同时覆盖两种触发方式。菜单里正在跑的那项置灰，另一项仍可点。
 */
const keyRefreshing = computed(() => accountsStore.tasks.key.running)
const usageRefreshing = computed(() => accountsStore.tasks.usage.running)
const fullRefreshing = computed(() => accountsStore.fullRefreshRunning)
const refreshing = computed(() => keyRefreshing.value || usageRefreshing.value)

/** 菜单按钮上直接反映正在跑的任务，不必展开菜单才知道进度 */
const refreshButtonText = computed(() => {
  if (fullRefreshing.value) return 'Refreshing credentials and credits…'
  if (keyRefreshing.value && usageRefreshing.value) return 'Refreshing credentials and usage…'
  if (keyRefreshing.value) return 'Refreshing credentials…'
  if (usageRefreshing.value) {
    const count = accountsStore.selectedIds.length
    const scope = count ? `${count} accounts` : ''
    return `Refreshing ${scope} usage…`
  }
  return `Refresh credentials and usage${batchScopeSuffix.value}`
})

const stats = computed(() => accountsStore.stats)

const filterOpen = ref(false)
const groupOpen = ref(false)
const groupManageOpen = ref(false)

/** 打开分组管理弹窗：先收起筛选浮层，免得两层叠在一起 */
function openGroupManage(): void {
  groupOpen.value = false
  groupManageOpen.value = true
}

/** 筛选面板里生效的条件数量，显示在筛选按钮的角标上 */
const activeFilterCount = computed(() => {
  const f = accountsStore.filter
  return (
    f.statuses.length +
    f.subscriptions.length +
    f.idps.length +
    f.tokenStates.length +
    // 分组筛选另有独立按钮与角标，这里不重复计入，只在「清除筛选」时一并清掉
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

function clearFilter(): void {
  accountsStore.applyFilter({ search: accountsStore.filter.search })
}

/** 隐私打码：与设置页同一个开关，按字段生效；工具栏上的开关与打码范围见 PrivacyToggleButton */
const { maskAccount } = usePrivacy()

/** 展示形态：卡片 / 紧凑卡片 / 列表，和隐私打码一样持久化在设置里 */
const displayMode = computed(() => settingsStore.settings.accountDisplayMode)

function setDisplayMode(mode: AccountDisplayMode): void {
  void settingsStore.update({ accountDisplayMode: mode })
}

/** 分组读写门面：面板与批量弹窗都用它，屏蔽「账号同步写 / Key 走 IPC」的差异 */
const groupApi = accountGroupApi()

function toggleGroupFilter(id: string): void {
  const list = accountsStore.filter.groupIds
  accountsStore.filter.groupIds = list.includes(id)
    ? list.filter((v) => v !== id)
    : [...list, id]
}

/** 搜索范围：默认智能搜索（邮箱 + 昵称 + 备注），也可以只搜某一个字段 */
const SEARCH_SCOPES: SearchScopeOption[] = [
  { value: 'all', label: 'Search all', placeholder: 'Search email, nickname, or note' },
  { value: 'email', label: 'Email', placeholder: 'Search email' },
  { value: 'nickname', label: 'Nickname', placeholder: 'Search nickname' },
  { value: 'note', label: 'Note', placeholder: 'Search notes' }
]

// ============ 批量查询 ============
const batchQueryOpen = ref(false)

/** 命中 / 未找到的统计，口径见 store 的 batchQuery（只看当前所在的一边，不受其它筛选影响） */
const batchQueryHits = computed(() => accountsStore.batchQuery ?? NO_BATCH_QUERY_HITS)

function applyBatchQuery(values: string[]): void {
  accountsStore.filter.queries = values
  batchQueryOpen.value = false
  notifyBatchQueryResult(values.length, batchQueryHits.value)
}

/**
 * 右键「设置备注 / 设置分组」只作用于那一个账号，和批量入口共用同一个弹窗。
 * 有值时弹窗的目标就是它，否则是全部勾选项。
 */
const noteTarget = ref<Account | null>(null)
const groupTarget = ref<Account | null>(null)
const noteIds = computed(() => (noteTarget.value ? [noteTarget.value.id] : accountsStore.selectedIds))
const groupPickIds = computed(() =>
  groupTarget.value ? [groupTarget.value.id] : accountsStore.selectedIds
)

function closeNote(): void {
  batchNoteOpen.value = false
  noteTarget.value = null
}

function closeGroupPicker(): void {
  batchGroupOpen.value = false
  groupTarget.value = null
}

/** 批量备注：覆盖式改写所选账号的备注，留空即清空 */
function applyBatchNote(note: string): void {
  const changed = accountsStore.setNoteForAccounts(noteIds.value, note)
  message.success(note.trim() ? `Set notes for ${changed} accounts` : `Cleared notes for ${changed} accounts`)
  closeNote()
}

/**
 * 一张带报错的卡片比同类卡片高出多少像素 = 报错行本身 + 它上面那道间距。
 *
 * 与 AccountCard 里 .error-line 的样式硬绑定，改那边的行高 / padding / 间距
 * 必须同步改这里，否则虚拟滚动算出的行高会和实际差一截：
 *   卡片   28（18 行高 + 上下 5px padding）+ 12（卡片竖向间距）= 40
 *   紧凑   28 + 8（紧凑模式收紧后的间距）= 36
 *   列表   24（padding 收成 3px）+ 8（折行间距，报错独占一行）= 32
 */
const ERROR_ROW_EXTRA: Record<AccountDisplayMode, number> = { card: 40, compact: 36, list: 32 }

/**
 * 有了这个值，虚拟滚动就只给「真的有报错卡片」的那一行加高，
 * 而不是一见到报错就把所有行一起抬高。
 */
function gridItemExtra(item: GridItem): number {
  if (item.kind !== 'account' || !item.account.lastError) return 0
  return ERROR_ROW_EXTRA[displayMode.value]
}

/**
 * 每种形态的单元格预估高度与最小列宽。
 *
 * 列宽给 list 一个不可能满足的值，列数就恒为 1 —— 虚拟滚动那边
 * 「宽度算列数」的逻辑不用为列表模式开分支。
 */
const gridLayout = computed(() => {
  switch (displayMode.value) {
    case 'compact':
      // 用量块压成两行后比卡片模式矮不少，首帧的预估值跟着调低
      return { minColumnWidth: 320, estimatedHeight: 235 }
    case 'list':
      // 用量块两行排布，一条约 70px，预估值按此取
      return { minColumnWidth: 100000, estimatedHeight: 76 }
    default:
      return { minColumnWidth: 320, estimatedHeight: 330 }
  }
})

/*
 * 近半小时 / 近 1 小时积分用量：只在选了这两种排序时向主进程批量取。
 * 账号数据整组替换即表示有刷新结果写回（用量可能变了），据此重取。
 */
const recentUsage = useRecentUsage({
  sortKey,
  subjectIds: () => accountsStore.filtered.map((a) => a.id),
  version: () => accountsStore.accounts
})

/** 排序取值：重置取剩余天数，Token 取 access token 过期时刻 */
function accountSortValue(account: Account, field: SortField): number | string | undefined {
  if (field === 'email') return account.email
  // 没有积分变化记录的账号算缺值，排到最后；有记录但这段时间没消耗的是 0
  if (field === 'recent30' || field === 'recent60') return recentUsage.valueOf(account.id, field)
  // 没拉到过额度（limit 为 0）的账号三项积分都算缺值，排到最后
  const synced = account.usage.limit > 0
  if (field === 'usage') return synced ? account.usage.percentUsed : undefined
  if (field === 'usedCredits') return synced ? account.usage.current : undefined
  if (field === 'remainingCredits') return synced ? account.usage.limit - account.usage.current : undefined
  if (field === 'reset') return account.subscription.daysRemaining ?? undefined
  if (field === 'token') return account.credentials.expiresAt || undefined
  return account.createdAt || 0
}

const sorted = computed(() => {
  const compare = compareBy(sortKey.value, accountSortValue, (a: Account) => a.createdAt || 0)
  // IDE / Kiro CLI 当前账号都置顶（两端是不同账号时各占一行）；IDE 排在 CLI 之前
  const pinRank = (a: Account): number => Number(!!a.isActive) * 2 + Number(!!a.isActiveCli)
  return [...accountsStore.filtered].sort((a, b) => pinRank(b) - pinRank(a) || compare(a, b))
})

/** 网格数据：账号卡片 + 末尾一张「添加账号」卡 */
type GridItem = { kind: 'account'; account: Account } | { kind: 'add' }

const gridItems = computed<GridItem[]>(() => [
  ...sorted.value.map((account) => ({ kind: 'account' as const, account })),
  // 回收站里不提供「添加账号」卡
  ...(accountsStore.trashView ? [] : [{ kind: 'add' as const }])
])

function gridItemKey(item: GridItem): string {
  return item.kind === 'add' ? '__add__' : item.account.id
}

const gridRef = ref<{ scrollToTop: () => void } | null>(null)

/**
 * 回到顶部的触发条件：筛选条件（含搜索词）或排序方式变化。
 *
 * 这里必须用「值快照」而不是把 sorted.length 之类的派生值塞进 watch 源：
 * 自动刷新会整体替换账号数据，派生的计算属性随之重算，
 * 只要 watch 源是每次新建的对象/数组，回调就会被触发，
 * 表现就是滚动中莫名跳回顶部。
 */
const scrollResetKey = computed(() =>
  JSON.stringify([accountsStore.filter, sortKey.value, accountsStore.trashView])
)

watch(scrollResetKey, () => gridRef.value?.scrollToTop())

// 页头「IDE / Kiro CLI 当前」标签点进来：打开对应账号的详情抽屉
watch(
  () => accountsStore.detailRequest,
  (req) => {
    if (!req) return
    const account = accountsStore.get(req.id)
    if (account) detailTarget.value = account
  }
)

/**
 * 勾选：全选 / 半选状态、单击与 Shift 范围勾选、Ctrl / Cmd + A 勾选当前筛选结果（见 useListSelection）。
 * 勾选的 id 存在 store 里。
 *
 * batchScopeSuffix 是批量刷新按钮的范围后缀：有勾选时只刷勾选的账号，把数量带到按钮上。
 * 取全部勾选数（含被筛选挡住的），与 batch() 实际处理的条数、「批量操作（N个）」一致。
 */
const {
  selectedSet: selectedIdSet,
  allVisibleSelected,
  someVisibleSelected,
  visibleSelectedCount,
  batchScopeSuffix,
  toggleSelect,
  toggleSelectVisible
} = useListSelection<Account>({
  selectedIds: toRef(accountsStore, 'selectedIds'),
  items: () => sorted.value
})

function displayEmail(email: string): string {
  return maskedEmail(email, maskAccount('email'))
}

function setBusy(id: string, action?: string): void {
  rowBusy.value = { ...rowBusy.value, [id]: action }
}

async function withBusy(id: string, action: string, fn: () => Promise<void>): Promise<void> {
  setBusy(id, action)
  try {
    await fn()
  } finally {
    setBusy(id, undefined)
  }
}

async function refreshKey(account: Account): Promise<void> {
  await withBusy(account.id, 'refresh-key', async () => {
    const res = await accountsStore.refreshToken(account.id)
    notifyResult(res, {
      success: res.syncedToIde ? 'Credentials refreshed and synced to Kiro IDE' : 'Credentials refreshed',
      failPrefix: 'Credential refresh failed'
    })
  })
}

async function refreshUsage(account: Account): Promise<void> {
  await withBusy(account.id, 'refresh-usage', async () => {
    const res = await accountsStore.checkStatus(account.id)
    notifyResult(res, { success: 'Usage updated', failPrefix: 'Usage refresh failed' })
  })
}

/** 用该账号凭证在私密窗口打开官网后台，与详情抽屉走同一个通道 */
async function openPortal(account: Account): Promise<void> {
  await withBusy(account.id, 'portal', async () => {
    const res = await window.api.openAccountPortal(toPlain(account))
    if (!res.success) message.error(res.error || 'Could not open website')
  })
}

/**
 * 点订阅标签要看的账号。
 * 查询与分流（开账单页 / 列档位 / 报错重试）都在弹窗里做，这里只负责挂弹窗，
 * 于是「点了就有反应」，不用先在卡片上干等一个小转圈。
 */
const subscriptionTarget = ref<Account | null>(null)

/**
 * 复制凭证 JSON。
 *
 * 内容直接复用导出弹窗的精简 JSON 格式（buildExportContent 的 'oidc' 分支），
 * 两处保持同一份字段定义：以后加字段只改 transfer.ts，不会出现「导出有、复制没有」。
 * 结果是单元素数组，能原样粘进批量添加，也被各家管理器认。
 */
function copyToken(account: Account): void {
  const { accessToken, refreshToken, clientId, clientSecret } = account.credentials
  if (!accessToken && !refreshToken && !clientId && !clientSecret) {
    return void message.warning('No credentials available to copy')
  }
  const content = buildExportContent('oidc', [account], {
    includeCredentials: true,
    appVersion: settingsStore.appInfo?.version ?? '1.0.0',
    groups: accountsStore.groups
  })
  copyText(content, 'Credential JSON copied')
}

const switchResult = ref<SwitchAccountResult | null>(null)
const switchLabel = ref('')
const switchModalOpen = ref(false)

async function switchTo(account: Account): Promise<void> {
  await withBusy(account.id, 'switch', async () => {
    const res = await accountsStore.switchTo(account.id)
    if (!res.ok || !res.result) return void message.error(`Switch failed: ${res.error}`)
    switchResult.value = res.result
    switchLabel.value = accountLabel(account)
    switchModalOpen.value = true
  })
}

/** 展示用的账号名：昵称被打码时不显示昵称，只留（按设置打码或不打码的）邮箱 */
function accountLabel(account: Account): string {
  const email = displayEmail(account.email)
  if (!account.nickname || maskAccount('nickname')) return email
  return `${account.nickname}（${email}）`
}

/**
 * 登录 Kiro CLI（含 KiroCrew）的弹窗。点菜单就立刻打开：先在弹窗里做安装检测，
 * 通过后在同一个弹窗里执行登录（卡片上照常转圈），结果也在弹窗里显示。
 * 「全部登录」同样先检测：kiro-cli 没装时不该先把 IDE 切过去，两端账号会对不上。
 */
const cliLogin = ref<{ account: Account; mode: 'cli' | 'all' } | null>(null)

function loginToCli(account: Account): void {
  cliLogin.value = { account, mode: 'cli' }
}

function loginAll(account: Account): void {
  cliLogin.value = { account, mode: 'all' }
}

/** 交给弹窗执行的登录动作：按模式登录，并把结果整理成弹窗要显示的样子 */
async function runCliLogin(): Promise<CliLoginOutcome> {
  const target = cliLogin.value
  if (!target) return { status: 'error', title: 'No account selected', paths: [] }
  const { account, mode } = target
  let outcome: CliLoginOutcome = { status: 'error', title: 'Kiro CLI sign-in failed', paths: [] }
  await withBusy(account.id, mode === 'cli' ? 'cli-login' : 'login-all', async () => {
    outcome = mode === 'cli' ? await doLoginToCli(account) : await doLoginAll(account)
  })
  return outcome
}

async function doLoginToCli(account: Account): Promise<CliLoginOutcome> {
  const res = await accountsStore.loginToCli(account.id)
  if (!res.ok || !res.result) {
    return {
      status: 'error',
      title: 'Kiro CLI sign-in failed',
      lead: { before: 'Account ', strong: accountLabel(account), after: ' was not written to kiro-cli; previous credentials are unchanged.' },
      alert: { type: 'error', message: String(res.error ?? 'Unknown error') },
      paths: []
    }
  }
  return cliOutcome(account, res.result, false)
}

/** 依次登录 Kiro IDE 与 kiro-cli；前者失败就不再写 CLI，避免两端账号不一致 */
async function doLoginAll(account: Account): Promise<CliLoginOutcome> {
  const label = accountLabel(account)
  const ide = await accountsStore.switchTo(account.id)
  if (!ide.ok || !ide.result) {
    return {
      status: 'error',
      title: 'Kiro IDE sign-in failed',
      lead: { before: 'Account ', strong: label, after: ' was not written to Kiro IDE; Kiro CLI is unchanged.' },
      alert: { type: 'error', message: String(ide.error ?? 'Unknown error') },
      paths: []
    }
  }

  const cli = await accountsStore.loginToCli(account.id)
  if (!cli.ok || !cli.result) {
    return {
      status: 'warning',
      title: 'Kiro IDE signed in; Kiro CLI failed',
      lead: { before: 'Account ', strong: label, after: ' was written to Kiro IDE but not kiro-cli.' },
      alert: { type: 'error', message: `Kiro CLI error: ${cli.error ?? 'Unknown error'}` },
      paths: []
    }
  }
  return cliOutcome(account, cli.result, true)
}

/** 把 CLI 写入结果整理成弹窗内容：whoami 校验通过为成功，未通过为警告 */
function cliOutcome(account: Account, r: KiroCliLoginResult, withIde: boolean): CliLoginOutcome {
  const paths = [{ label: 'Credential store', path: r.dbPath }]
  if (r.backupPath) paths.push({ label: 'Previous credential backup', path: r.backupPath })

  const target = withIde ? 'Kiro IDE and kiro-cli' : 'kiro-cli'
  const recognized = r.accountType ? `, recognized as ${r.accountType}` : ''
  return {
    status: r.verified ? 'success' : 'warning',
    title: r.verified ? 'Signed in' : 'Written, but verification failed',
    lead: { before: 'Account ', strong: accountLabel(account), after: ` credentials were written to ${target}.` },
    alert: r.verified
      ? { type: 'success', message: `Verified using kiro-cli whoami${recognized}` }
      : {
          type: 'warning',
          message: `Verification failed: ${r.verifyError || 'whoami returned no recognizable result'}`,
          description: 'Credentials were written. Run kiro-cli whoami to verify, or refresh the account and retry.'
        },
    paths,
    tip: 'Running kiro-cli / KiroCrew sessions will pick up credentials on their next read.'
  }
}

function clearDeletedAccountUi(ids: string[]): void {
  const deleted = new Set(ids)
  if (editTarget.value && deleted.has(editTarget.value.id)) editTarget.value = null
  if (detailTarget.value && deleted.has(detailTarget.value.id)) detailTarget.value = null
  if (testTarget.value && deleted.has(testTarget.value.id)) testTarget.value = null
  if (usageTarget.value && deleted.has(usageTarget.value.id)) usageTarget.value = null
  const nextBusy = { ...rowBusy.value }
  for (const id of deleted) delete nextBusy[id]
  rowBusy.value = nextBusy
}

/** 放入 / 移出回收站，统一提示 */
function moveToTrash(ids: string[], trashed: boolean): void {
  const result = accountsStore.setTrashed(ids, trashed)
  if (result.error) return void message.error(result.error)
  clearDeletedAccountUi(ids)
  message.success(
    trashed ? `Moved ${result.changed} accounts to trash` : `Restored ${result.changed} accounts`
  )
}

/**
 * 删除确认：正常列表里多一个「放入回收站」，冷藏起来以后还能移回；
 * 已经在回收站里的再删就是彻底删除，不再给这个选项。
 */
function confirmRemove(ids: string[], title: string, content: string | ReturnType<typeof h>): void {
  const doRemove = async (): Promise<void> => {
    const result = await accountsStore.removeAccounts(ids)
    if (result.error) return void message.error(result.error)
    if (!result.removed) return void message.warning('Account no longer exists')
    clearDeletedAccountUi(ids)
    message.success(ids.length === 1 ? 'Deleted' : `Deleted ${result.removed} accounts`)
  }
  confirmDelete({
    title,
    content,
    onOk: doRemove,
    onTrash: accountsStore.trashView ? undefined : () => moveToTrash(ids, true)
  })
}

function removeOne(account: Account): void {
  const inTrash = accountsStore.trashView
  // 关了删除确认时照旧直接删；放入回收站要走确认框里的按钮或右键菜单
  if (!settingsStore.settings.confirmBeforeDelete) {
    void accountsStore.removeAccounts([account.id]).then((result) => {
      if (result.error) return void message.error(result.error)
      clearDeletedAccountUi([account.id])
      message.success('Deleted')
    })
    return
  }
  confirmRemove(
    [account.id],
    inTrash ? 'Permanently delete account' : 'Delete account',
    h('span', {}, [
      inTrash
        ? `Permanently delete ${displayEmail(account.email)}? This cannot be undone.`
        : `Delete ${displayEmail(account.email)}? This cannot be undone. You can also move it to trash.`
    ])
  )
}

function removeSelected(): void {
  const ids = [...accountsStore.selectedIds]
  if (ids.length === 0) return void message.info('Select accounts first')
  const inTrash = accountsStore.trashView
  confirmRemove(
    ids,
    inTrash ? `Permanently delete ${ids.length} accounts` : `Delete ${ids.length} accounts`,
    inTrash ? 'This cannot be undone. Export a backup first.' : 'This cannot be undone. Export a backup first or move to trash.'
  )
}

// ============ 回收站 ============

/** 进出回收站时清空勾选：两边条目互不可见，勾选状态跨视图没有意义 */
function toggleTrashView(): void {
  accountsStore.trashView = !accountsStore.trashView
  accountsStore.selectedIds = []
}

// ============ 右键菜单 ============

const normalMenu: ContextMenuItem[] = [
  { key: 'note', label: 'Set note', icon: EditOutlined },
  { key: 'group', label: 'Set groups', icon: AppstoreOutlined },
  { key: 'apikey', label: 'Generate API key', icon: KeyOutlined },
  { key: 'subscription', label: 'Get subscription links', icon: CrownOutlined },
  { key: 'models', label: 'Fetch models', icon: BranchesOutlined },
  { key: 'export', label: 'Export', icon: UploadOutlined, divided: true },
  { key: 'trash', label: 'Move to trash', icon: RestOutlined, divided: true },
  { key: 'remove', label: 'Delete account', icon: DeleteOutlined, danger: true }
]

/** 「查询可用模型」弹窗对应的账号 */
const modelsTarget = ref<Account | null>(null)

/** 非 IDE 当前登录的账号 Token 多半已过期，按需续一次再拉 */
async function loadAccountModels(): Promise<KiroModelInfo[]> {
  const target = modelsTarget.value
  if (!target) return []
  const account = await freshAccount(target)
  const res = await window.api.listKiroModels({
    accessToken: account.credentials.accessToken ?? '',
    profileArn: account.profileArn || account.credentials.profileArn,
    region: account.credentials.region,
    idp: account.idp,
    authMethod: account.credentials.authMethod
  })
  if (!res.success) throw new Error(res.error || 'Could not fetch models')
  return res.data ?? []
}

const trashMenu: ContextMenuItem[] = [
  { key: 'restore', label: 'Restore from trash', icon: RollbackOutlined },
  { key: 'remove', label: 'Permanently delete', icon: DeleteOutlined, danger: true, divided: true }
]

/** 整页只有一个右键菜单实例；作用目标与高亮规则见 useCardContextMenu */
const contextMenu = useCardContextMenu<Account>({ selectedIds: toRef(accountsStore, 'selectedIds') })
const menuTargetIds = contextMenu.targetIds
const contextIds = contextMenu.highlight

/**
 * 卡片上「打开某个弹窗」类事件的稳定处理器。
 * 模板里写 `@detail="detailTarget = item.account"` 会在每次渲染生成新的箭头函数，
 * 虚拟滚动里每张可见卡片都因此被判定 props 变化而整卡重新 patch；
 * 用这里固定的函数引用，只有数据真正变了的卡片才会更新。
 */
const cardHandlers = {
  detail: (account: Account) => (detailTarget.value = account),
  createApiKey: (account: Account) => (apiKeyTarget.value = account),
  subscription: (account: Account) => (subscriptionTarget.value = account),
  edit: (account: Account) => (editTarget.value = account),
  test: (account: Account) => (testTarget.value = account),
  usage: (account: Account) => (usageTarget.value = account)
}

/** 作用于多项时，菜单文案带上数量 */
const contextMenuItems = computed<ContextMenuItem[]>(() => {
  const base = accountsStore.trashView ? trashMenu : normalMenu
  const count = menuTargetIds.value.length
  if (count <= 1) return base
  return base.map((item) => ({
    ...item,
    label: item.key === 'remove' ? `${accountsStore.trashView ? 'Permanently delete' : 'Delete'} selected accounts (${count})` : `${item.label} (${count})`
  }))
})

function onContextMenu(key: string): void {
  const account = contextMenu.target.value
  if (!account) return
  const ids = menuTargetIds.value.length ? menuTargetIds.value : [account.id]
  // 多项时勾选集合就是这批目标（见 useCardContextMenu），直接复用各个批量入口
  const multi = ids.length > 1
  if (key === 'note') multi ? (batchNoteOpen.value = true) : (noteTarget.value = account)
  else if (key === 'group') multi ? (batchGroupOpen.value = true) : (groupTarget.value = account)
  else if (key === 'apikey') multi ? (batchApiKeyOpen.value = true) : (apiKeyTarget.value = account)
  else if (key === 'subscription') {
    multi ? (batchSubscriptionOpen.value = true) : (subscriptionTarget.value = account)
  } else if (key === 'models') {
    // 多个账号走批量获取（按模型数量归类），单个直接看模型详情
    multi ? (batchModelsOpen.value = true) : (modelsTarget.value = account)
  } else if (key === 'export') {
    exportIds.value = [...ids]
    exportOpen.value = true
  } else if (key === 'trash') moveToTrash([...ids], true)
  else if (key === 'restore') moveToTrash([...ids], false)
  else if (key === 'remove') multi ? removeSelected() : removeOne(account)
}

/**
 * refresh：只刷新密钥；check：只刷新用量与积分；
 * both：逐个账号先刷新密钥、紧接着刷新它的用量与积分，再处理下一个账号。
 * 进度显示在标题栏右侧（可在那里终止），这里不再弹进度提示，只在结束时给一条结果。
 */
async function batch(kind: 'refresh' | 'check' | 'both'): Promise<void> {
  /*
   * 有勾选时刷全部勾选项，包括被当前筛选挡住、看不见的那些——
   * 与「批量操作（N个）」的口径一致。顺序按界面当前排序，看不见的排在后面。
   * 没有勾选时刷当前列表里的全部。
   */
  const selected = new Set(accountsStore.selectedIds)
  const scope = selected.size ? batchTargets.value : sorted.value

  // 没有勾选时才算「刷了全部」，这种情况刷完把自动刷新整轮往后顺延
  const isFullRun = selected.size === 0

  // 全量刷新时跳过确定性失败的账号（封禁、凭证失效），省下必然白跑的请求。
  // 勾选场景不跳过：用户已经明确指定了目标，替他做决定反而困惑；
  // 卡片上的单个刷新按钮同样不受影响，异常账号始终留有手动重试的入口。
  const runnable = isFullRun ? scope.filter((a) => !shouldSkipAccountUsageRefresh(a)) : scope
  const skipped = scope.length - runnable.length
  const ids = runnable.map((a) => a.id)
  if (ids.length === 0) {
    return void message.info(
      skipped ? `Skipped ${skipped} banned or invalid accounts` : 'No eligible accounts'
    )
  }

  const label = { refresh: 'Credential refresh', check: 'Usage refresh', both: 'Credential and usage refresh' }[kind]

  // 节奏只受批量并发与频率限制约束（设置 → 账号刷新）
  const res = await accountsStore.runBatch(ids, kind)

  // 刚全量刷完，下一轮自动刷新从现在起重新计时，避免紧接着又刷一遍；被终止的不算刷完
  if (isFullRun && !res.aborted) {
    if (kind !== 'check') accountsStore.scheduleKeyRefresh()
    if (kind !== 'refresh') accountsStore.scheduleUsageRefresh()
  }

  const skippedText = skipped ? `, skipped ${skipped}` : ''
  const verb = res.aborted ? 'stopped' : 'complete'
  if (res.failed) {
    message.warning(`${label}${verb}: ${res.success} succeeded, ${res.failed} failed${skippedText}`)
    console.warn(res.messages)
  } else if (res.aborted) {
    message.info(`${label}${verb}: ${res.success} succeeded${skippedText}`)
  } else {
    message.success(`${label}${verb}: ${res.success} succeeded${skippedText}`)
  }
}

/**
 * 详情抽屉与首页发来的登录 / 退出动作：和卡片下拉走同一套处理，
 * 安装检测、切号结果弹窗与卡片上的转圈在两处完全一致。
 */
function runLoginAction(action: AccountLoginAction, account: Account): void {
  if (action === 'switch') void switchTo(account)
  else if (action === 'cli-login') loginToCli(account)
  else if (action === 'login-all') loginAll(account)
  else if (action === 'logout') logoutIde(account)
  else logoutCli(account)
}

// 首页详情抽屉里点了登录 / 退出：跳到本页后在这里执行；immediate 让刚挂载时也能接到
watch(
  () => accountsStore.loginRequest,
  (req) => {
    if (!req) return
    accountsStore.clearLoginRequest()
    const account = accountsStore.get(req.id)
    if (account) runLoginAction(req.action, account)
  },
  { immediate: true }
)

/**
 * 退出 IDE 登录。入口只在账号卡片上，因此 account 必传。
 * 实际动作与账号无关（清空整个 sso cache 目录），account 只用于弹窗标题和行级加载态。
 */
function logoutIde(account: Account): void {
  confirmDanger({
    title: `Sign out ${displayEmail(account.email)}`,
    content: 'Credentials in ~/.aws/sso/cache will be removed. The IDE will need to sign in or switch accounts again.',
    okText: 'Continue',
    onOk: async () => {
      setBusy(account.id, 'logout')
      try {
        const res = await accountsStore.logoutIde()
        notifyResult(res, { success: `Removed ${res.deleted} credential files` })
      } finally {
        setBusy(account.id, undefined)
      }
    }
  })
}

/**
 * 退出 Kiro CLI / KiroCrew 登录。
 * 清空本机 kiro-cli 凭证库（钥匙串 + data.sqlite3），已运行的 kiro-cli / KiroCrew
 * 下次读取凭证时即为未登录；account 用于弹窗标题与行级加载态。
 */
function logoutCli(account: Account): void {
  confirmDanger({
    title: `Sign out ${displayEmail(account.email)} from Kiro CLI`,
    content: 'Local kiro-cli credentials (keychain and data.sqlite3) will be removed. Kiro CLI / KiroCrew must sign in again.',
    okText: 'Continue',
    onOk: async () => {
      setBusy(account.id, 'logout-cli')
      try {
        const res = await accountsStore.logoutCli()
        notifyResult(res, { success: 'Signed out of Kiro CLI' })
      } finally {
        setBusy(account.id, undefined)
      }
    }
  })
}
</script>

<template>
  <div class="accounts-page">
    <div class="accounts-header credential-browser">
      <div class="credential-command-row">
        <div class="credential-search-tools">
          <SearchScopeInput
            v-model:value="accountsStore.filter.search"
            v-model:scope="accountsStore.filter.searchScope"
            :options="SEARCH_SCOPES"
          />
          <a-button
            :size="toolbarSize"
            type="text"
            class="credential-text-control"
            :class="{ 'is-active': accountsStore.filter.queries.length }"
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
                <a-menu-item key="file" @click="importFileOpen = true">Import files</a-menu-item>
                <a-menu-item key="text" @click="importTextOpen = true">Import pasted text</a-menu-item>
                <a-menu-divider />
                <a-menu-item
                  key="export"
                  :title="accountsStore.selectedIds.length ? 'Export selected accounts' : 'Export all accounts'"
                  @click="openExport"
                >
                  {{ accountsStore.selectedIds.length ? `Export selected (${accountsStore.selectedIds.length})…` : 'Export all accounts…' }}
                </a-menu-item>
              </a-menu>
            </template>
          </a-dropdown>
          <a-button :size="toolbarSize" type="primary" @click="addOpen = true">Add account</a-button>
        </div>
      </div>

      <div class="credential-list-bar">
        <div class="credential-result-controls">
          <a-button
            v-if="accountsStore.trashView"
            :size="toolbarSize"
            type="text"
            class="credential-text-control"
            @click="toggleTrashView"
          >
            Back to accounts
          </a-button>
          <a-checkbox
            class="credential-select-results"
            :checked="allVisibleSelected"
            :indeterminate="someVisibleSelected"
            :disabled="!sorted.length"
            :aria-label="`Select all ${sorted.length} results`"
            @change="toggleSelectVisible(Boolean($event.target.checked))"
          >
            {{ sorted.length }} {{ sorted.length === 1 ? 'account' : 'accounts' }}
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
                <span v-if="stats.byStatus.active" class="credential-filter-summary">{{ stats.byStatus.active }} active overall</span>
              </div>
            </template>
            <template #content>
              <AccountFilterPanel v-if="filterOpen" />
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
                :selected="accountsStore.filter.groupIds"
                :matched="accountsStore.filtered.length"
                entity="accounts"
                @toggle="toggleGroupFilter"
                @clear="accountsStore.filter.groupIds = []"
                @manage="openGroupManage"
              />
            </template>
            <a-button
              :size="toolbarSize"
              type="text"
              class="credential-text-control"
              :class="{ 'is-active': accountsStore.filter.groupIds.length }"
              :aria-expanded="groupOpen"
            >
              Groups
              <span v-if="accountsStore.filter.groupIds.length">
                ({{ accountsStore.filter.groupIds.length }})
              </span>
              <DownOutlined class="credential-chevron" />
            </a-button>
          </a-popover>
        </div>

        <div class="credential-view-controls">
          <a-dropdown :trigger="['click']">
            <a-button
              :size="toolbarSize"
              type="text"
              class="credential-text-control"
              :class="{ 'is-active': refreshing }"
              :title="refreshing ? refreshButtonText : accountsStore.selectedIds.length ? `Refresh ${accountsStore.selectedIds.length} selected accounts` : `Refresh ${sorted.length} matching accounts`"
            >
              {{ refreshing ? 'Refreshing…' : `Refresh${batchScopeSuffix}` }}
              <DownOutlined class="credential-chevron" />
            </a-button>
            <template #overlay>
              <a-menu>
                <a-menu-item key="refresh" :disabled="keyRefreshing" @click="batch('refresh')">
                  Refresh credentials{{ batchScopeSuffix }}
                </a-menu-item>
                <a-menu-item key="check" :disabled="usageRefreshing" @click="batch('check')">
                  Refresh usage{{ batchScopeSuffix }}
                </a-menu-item>
                <a-menu-item key="both" :disabled="refreshing" @click="batch('both')">
                  Refresh credentials and usage{{ batchScopeSuffix }}
                </a-menu-item>
              </a-menu>
            </template>
          </a-dropdown>

          <ListViewOptions
            v-model:sort-key="sortKey"
            :fields="SORT_FIELDS"
            :display-mode="displayMode"
            :size="toolbarSize"
            scope="account"
            @change-display-mode="setDisplayMode"
          >
            <template v-if="accountsStore.trashedCount || accountsStore.trashView" #footer>
              <TrashToggle
                :active="accountsStore.trashView"
                :count="accountsStore.trashedCount"
                :size="toolbarSize"
                @toggle="toggleTrashView"
              />
            </template>
          </ListViewOptions>
          <PrivacyToggleButton :size="toolbarSize" variant="status" />
        </div>
      </div>

      <div
        v-if="
          stats.byStatus.error || stats.byStatus.banned ||
          stats.expiringSoon || activeFilterCount || accountsStore.filter.queries.length
        "
        class="credential-query-state"
      >
        <a-tag v-if="stats.byStatus.error + stats.byStatus.banned" color="red" :bordered="false">
          Issues {{ stats.byStatus.error + stats.byStatus.banned }}
        </a-tag>
        <a-tag v-if="stats.expiringSoon" color="orange" :bordered="false">
          Resets in 7 days {{ stats.expiringSoon }}
        </a-tag>
        <a-tag v-if="activeFilterCount" color="purple" closable @close="clearFilter">
          {{ activeFilterCount }} filters active
        </a-tag>
        <BatchQueryTag
          v-if="accountsStore.filter.queries.length"
          :total="accountsStore.filter.queries.length"
          :hits="batchQueryHits.hits"
          :missing="batchQueryHits.missing"
          @edit="batchQueryOpen = true"
          @clear="accountsStore.filter.queries = []"
        />
      </div>

      <BulkSelectionBar
        v-if="accountsStore.selectedIds.length"
        selection-only
        :all-selected="allVisibleSelected"
        :partially-selected="someVisibleSelected"
        :result-count="sorted.length"
        :selected-count="accountsStore.selectedIds.length"
        :visible-selected-count="visibleSelectedCount"
        :size="toolbarSize"
        @toggle-results="toggleSelectVisible"
        @clear="accountsStore.selectedIds = []"
      >
        <a-button
          v-if="accountsStore.trashView"
          type="text"
          class="credential-text-control"
          :size="toolbarSize"
          @click="moveToTrash([...accountsStore.selectedIds], false)"
        >
          Restore ({{ accountsStore.selectedIds.length }})
        </a-button>

        <a-dropdown v-if="!accountsStore.trashView" :trigger="['click']">
          <a-button type="text" class="credential-text-control" :size="toolbarSize">
            Bulk actions
            <DownOutlined class="credential-chevron" />
          </a-button>
          <template #overlay>
            <a-menu>
              <a-menu-item key="note" @click="batchNoteOpen = true">
                Set notes
              </a-menu-item>
              <a-menu-item key="group" @click="batchGroupOpen = true">
                Set groups
              </a-menu-item>
              <a-menu-item key="apikey" @click="batchApiKeyOpen = true">
                Generate API keys
              </a-menu-item>
              <a-menu-item key="subscription" @click="batchSubscriptionOpen = true">
                Generate subscription links
              </a-menu-item>
              <a-menu-item key="models" @click="batchModelsOpen = true">
                Fetch models
              </a-menu-item>
              <a-menu-item key="export" @click="openExport">
                Export selected
              </a-menu-item>
            </a-menu>
          </template>
        </a-dropdown>

        <a-button
          v-if="!accountsStore.trashView"
          type="text"
          class="credential-text-control"
          :size="toolbarSize"
          @click="moveToTrash([...accountsStore.selectedIds], true)"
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
          {{ accountsStore.trashView ? 'Permanently delete' : 'Delete' }}
        </a-button>
      </BulkSelectionBar>
    </div>

    <div v-if="accountsStore.loading" class="grid-placeholder">
      <a-spin />
    </div>

    <!-- 没有任何账号时不铺网格，直接给引导 -->
    <div v-else-if="!accountsStore.accounts.length" class="grid-placeholder">
      <a-empty description="No accounts yet. Add or import one.">
        <a-button type="primary" @click="addOpen = true">Add account</a-button>
      </a-empty>
    </div>

    <div v-else-if="accountsStore.trashView && !sorted.length" class="grid-placeholder">
      <a-empty
        :description="accountsStore.trashedCount ? 'No accounts in trash match the filters' : 'Trash is empty'"
      >
        <a-button @click="toggleTrashView">Back to accounts</a-button>
      </a-empty>
    </div>

    <!-- 全量渲染交给虚拟滚动，上千个账号也只保留视口内的 DOM -->
    <!--
      key 绑定展示形态：切换形态时行高相差很大，而虚拟滚动量到的高度只允许变高，
      重挂载一次让它重新测量，省掉一套「重置测量」的对外接口。
    -->
    <VirtualGrid
      v-else
      ref="gridRef"
      :key="displayMode"
      :items="gridItems"
      :item-key="gridItemKey"
      :item-extra="gridItemExtra"
      :min-column-width="gridLayout.minColumnWidth"
      :gap="displayMode === 'list' ? 8 : 14"
      :estimated-height="gridLayout.estimatedHeight"
    >
      <template #default="{ item }">
        <AccountCard
          v-if="item.kind === 'account'"
          :account="item.account"
          :selected="selectedIdSet.has(item.account.id)"
          :context-active="contextIds.has(item.account.id)"
          :busy-action="rowBusy[item.account.id]"
          :mode="displayMode"
          @toggle-select="toggleSelect"
          @detail="cardHandlers.detail"
          @create-api-key="cardHandlers.createApiKey"
          @portal="openPortal"
          @subscription="cardHandlers.subscription"
          @edit="cardHandlers.edit"
          @remove="removeOne"
          @switch="switchTo"
          @cli-login="loginToCli"
          @login-all="loginAll"
          @logout="logoutIde"
          @logout-cli="logoutCli"
          @refresh-key="refreshKey"
          @refresh-usage="refreshUsage"
          @copy-token="copyToken"
          @test="cardHandlers.test"
          @usage="cardHandlers.usage"
          @contextmenu="contextMenu.show"
        />
        <button
          v-else
          class="add-card"
          :class="{ 'add-card-row': displayMode === 'list' }"
          @click="addOpen = true"
        >
          <PlusOutlined class="add-card-icon" />
          <span class="add-card-title">Add account</span>
          <span class="add-card-sub muted">Sign in online or paste credentials</span>
        </button>
      </template>
    </VirtualGrid>

    <div
      v-if="!accountsStore.trashView && !sorted.length && accountsStore.accounts.length"
      class="no-match muted"
    >
      No accounts match the filters
    </div>

    <!-- 所有重型弹层仅在用户实际打开时挂载，避免列表首帧执行其 setup 与监听逻辑。 -->
    <AddAccountModal v-if="addOpen" v-model:open="addOpen" @open-import="openImport" />
    <ImportAccountsFileModal v-if="importFileOpen" v-model:open="importFileOpen" />
    <ImportAccountsTextModal v-if="importTextOpen" v-model:open="importTextOpen" />
    <ExportAccountsModal
      v-if="exportOpen"
      v-model:open="exportOpen"
      :selected-ids="exportSelectedIds"
    />
    <CardContextMenu
      :open="contextMenu.state.open"
      :x="contextMenu.state.x"
      :y="contextMenu.state.y"
      :items="contextMenuItems"
      @select="onContextMenu"
      @close="contextMenu.hide"
    />
    <EditAccountModal v-if="editTarget" :account="editTarget" @close="editTarget = null" />
    <BatchQueryModal
      v-if="batchQueryOpen"
      fields="email, nickname, and note"
      :initial="accountsStore.filter.queries"
      placeholder="a@gmail.com&#10;@outlook.com&#10;keyword in note"
      @submit="applyBatchQuery"
      @close="batchQueryOpen = false"
    />
    <BatchNoteModal
      v-if="batchNoteOpen || noteTarget"
      :ids="noteIds"
      :initial="noteTarget?.note"
      entity="accounts"
      @submit="applyBatchNote"
      @close="closeNote"
    />
    <BatchCreateApiKeyModal
      v-if="batchApiKeyOpen"
      :accounts="batchTargets"
      @close="batchApiKeyOpen = false"
    />
    <BatchSubscriptionModal
      v-if="batchSubscriptionOpen"
      :accounts="batchTargets"
      @close="batchSubscriptionOpen = false"
    />
    <BatchModelsModal
      v-if="batchModelsOpen"
      :accounts="batchTargets"
      @close="batchModelsOpen = false"
    />
    <ModelListModal
      v-if="modelsTarget"
      :subject="displayEmail(modelsTarget.email)"
      :load="loadAccountModels"
      @close="modelsTarget = null"
    />
    <GroupPickerModal
      v-if="batchGroupOpen || groupTarget"
      :api="groupApi"
      :ids="groupPickIds"
      entity="accounts"
      title-entity="accounts"
      @close="closeGroupPicker"
      @manage="groupManageOpen = true"
    />
    <GroupManageModal
      v-if="groupManageOpen"
      :api="groupApi"
      entity="accounts"
      @close="groupManageOpen = false"
    />
    <AccountDetailDrawer
      v-if="detailTarget"
      :account="detailTarget"
      :busy-action="rowBusy[detailTarget.id]"
      @close="detailTarget = null"
      @login="runLoginAction"
    />
    <AccountTestModal v-if="testTarget" :account="testTarget" @close="testTarget = null" />
    <CreateApiKeyModal
      v-if="apiKeyTarget"
      :account="apiKeyTarget"
      @close="apiKeyTarget = null"
    />
    <UsageHistoryModal
      v-if="usageTarget"
      :account="usageTarget"
      @close="usageTarget = null"
    />
    <SubscriptionModal
      v-if="subscriptionTarget"
      :account="subscriptionTarget"
      @close="subscriptionTarget = null"
    />
    <KiroToolsCheckModal
      v-if="cliLogin"
      :mode="cliLogin.mode"
      :run="runCliLogin"
      @close="cliLogin = null"
    />
    <SwitchResultModal
      v-if="switchModalOpen && switchResult"
      v-model:open="switchModalOpen"
      :account-label="switchLabel"
      :result="switchResult"
    />
  </div>
</template>

<style scoped>
/* 整页占满内容区，让顶栏固定、卡片区独立滚动 */
.accounts-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

/* 固定顶栏：搜索筛选 + 全选统计 */
.accounts-header {
  flex: 0 0 auto;
  background: var(--kal-body-bg);
}

/* 加载中 / 空状态占位：占满剩余高度并居中 */
.grid-placeholder {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  place-items: center;
}

.no-match {
  flex: 0 0 auto;
  padding: 6px 0 2px;
  text-align: center;
  font-size: 13px;
}
/* 末尾的「添加账号」卡片：虚线框，高度跟着单元格走 */
.add-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 20px;
  cursor: pointer;
  border: 1px dashed var(--kal-border);
  border-radius: 16px;
  /* 和账号卡片同一个底色，只用虚线边框区分 */
  background: var(--kal-card-bg);
  color: inherit;
  transition:
    border-color 0.16s ease,
    box-shadow 0.16s ease;
}

.add-card:hover {
  border-color: var(--kal-primary);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.08);
}

/* 列表模式下它是一条通栏，图标与文字横排，高度与账号行看齐 */
.add-card-row {
  flex-direction: row;
  gap: 8px;
  padding: 10px;
  border-radius: 12px;
}

.add-card-row .add-card-icon {
  font-size: 18px;
}

.add-card-row .add-card-title {
  font-size: 13.5px;
}

.add-card-icon {
  font-size: 26px;
  color: var(--kal-primary);
}

.add-card-title {
  font-size: 15px;
  font-weight: 600;
}

.add-card-sub {
  font-size: 12px;
}
</style>
