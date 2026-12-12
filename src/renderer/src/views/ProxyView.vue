<script setup lang="ts">
import DeskPaneNav from '@/components/tools/DeskPaneNav.vue'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import { ExclamationCircleFilled } from '@ant-design/icons-vue'
import { useProxyStore } from '@/stores/proxy'
import { useAccountsStore } from '@/stores/accounts'
import { useSettingsStore } from '@/stores/settings'
import { useKeysStore } from '@/stores/keys'
import { confirmDanger, copyText } from '@/utils/ui'
import { displayEmail, displayKey, displayNote, endpointName, maskKey } from '@/utils/display'
import { usePrivacy } from '@/composables/usePrivacy'
import { formatCheckedAt, formatCredits, formatLogTime, maskEmail } from '@/utils/format'
import { withDefaultEffort, type CascaderModel } from '@/utils/models'
import ModelCascader from '@/components/common/ModelCascader.vue'
import PathMenu from '@/components/common/PathMenu.vue'
import ProxyKeysModal from '@/components/proxy/ProxyKeysModal.vue'
import ProxyEndpointsModal from '@/components/proxy/ProxyEndpointsModal.vue'
import {
  DEFAULT_PROXY_CONFIG,
  HEARTBEAT_MAX_SEC,
  HEARTBEAT_MIN_SEC,
  KEEP_ALIVE_MAX_SEC,
  KEEP_ALIVE_MIN_SEC,
  PAYLOAD_LIMIT_MAX_KB,
  PAYLOAD_LIMIT_MIN_KB
} from '@shared/types'
import { FALLBACK_MODEL_IDS } from '@shared/proxyModels'
import { groupIdsOf, type Groupable } from '@shared/itemGroups'
import type {
  ProxyClientTarget,
  ProxyConfig,
  ProxyInputType,
  ProxyLogEntry,
  ProxyOutputType
} from '@shared/types'

const store = useProxyStore()
const accountsStore = useAccountsStore()
const settingsStore = useSettingsStore()
const keysStore = useKeysStore()

/** 隐私打码按字段生效：账号与 API Key 各自的打码范围 */
const { maskAccount, maskKey: maskKeyField } = usePrivacy()
/**
 * 卡片标题栏的按钮组跟随设置里的控件尺寸，口径与两个列表页的工具栏一致
 * （默认尺寸用 small，大尺寸用 middle）；参数里的选择器不写 size，直接跟随全局尺寸。
 */
const toolbarSize = computed(() => settingsStore.toolbarSize)
const config = computed(() => store.config)

/*
 * 风险细则的展开 / 收起。
 * 记在 localStorage：只是一个界面偏好，不值得进主进程的配置；
 * 不记的话每次进页面都得再点一次收起。首次默认展开——没看过的人必须先看到。
 */
const RISK_OPEN_KEY = 'proxy.riskOpen'
const riskOpen = ref(localStorage.getItem(RISK_OPEN_KEY) !== '0')

function toggleRisk(): void {
  riskOpen.value = !riskOpen.value
  localStorage.setItem(RISK_OPEN_KEY, riskOpen.value ? '1' : '0')
}

/** 账号下拉：打码跟随全局隐私开关 */
const accountOptions = computed(() =>
  // 回收站里的账号不会被选用，下拉里也不列
  accountsStore.liveAccounts.map((account) => ({
    value: account.id,
    label: `${displayEmail(account.email, maskAccount('email'))}${account.nickname && !maskAccount('nickname') ? ` · ${account.nickname}` : ''}`,
    disabled: account.status === 'banned'
  }))
)

/**
 * 模型选择：与账号测活同一个级联选择器，一级模型、二级推理档位。
 * 模型与档位都来自「刷新模型」拉回的真实列表（档位是每个模型自己的 schema），
 * 还没拉过时用兜底表，那时没有档位这一层。
 */
const cascaderModels = computed<CascaderModel[]>(() => {
  const list = store.models?.models ?? FALLBACK_MODEL_IDS.map((modelId) => ({ modelId }))
  const models: CascaderModel[] = list.map((model) => ({
    id: model.modelId,
    name: 'modelName' in model ? model.modelName : undefined,
    rate: 'rate' in model ? model.rate : undefined,
    effort: 'effort' in model ? model.effort : undefined
  }))
  // 当前选中的模型不在新列表里（换了账号或上游下架）：保留一项，免得选择器显示成空白
  if (!models.some((m) => m.id === config.value.defaultModel)) {
    models.push({ id: config.value.defaultModel, name: `${config.value.defaultModel} (unavailable for current account)` })
  }
  return models
})

const modelSelection = computed(() =>
  config.value.defaultEffort
    ? [config.value.defaultModel, config.value.defaultEffort]
    : [config.value.defaultModel]
)

/** 选中模型的档位 schema，用于说明文字 */
const selectedEffort = computed(
  () => cascaderModels.value.find((m) => m.id === config.value.defaultModel)?.effort
)

function onModelChange(path: string[]): void {
  const [defaultModel, defaultEffort = ''] = path
  if (!defaultModel) return
  void patch({ defaultModel, defaultEffort })
}

/**
 * 刷新模型后校正档位：新 schema 里不再有这个档位时回落到默认档位，
 * 否则界面显示的档位与实际发出去的对不上（反代会就近取值，但用户看不出来）。
 */
watch(
  () => store.models?.fetchedAt,
  () => {
    const effort = selectedEffort.value
    const current = config.value.defaultEffort
    if (!effort?.options.length) {
      if (current) void patch({ defaultEffort: '' })
      return
    }
    if (current && effort.options.includes(current)) return
    const next = withDefaultEffort(cascaderModels.value, [config.value.defaultModel])
    if ((next[1] ?? '') !== current) void patch({ defaultEffort: next[1] ?? '' })
  }
)

/**
 * 模型列表来自哪个账号、什么时候拉的。
 * 来源邮箱一律打码（不看隐私开关）：这行说明文字常被截图，点一下即可复制明文。
 * 来源是 API Key 时这里可能是备注或已打码的 Key，不是邮箱就原样显示。
 */
const modelSource = computed(() => {
  const cache = store.models
  if (!cache) return null
  const owner = cache.accountEmail
  return {
    count: cache.models.length,
    owner,
    isEmail: owner.includes('@'),
    ownerText: owner.includes('@') ? maskEmail(owner) : owner,
    at: formatCheckedAt(cache.fetchedAt, Date.now())
  }
})

/** 当前来源的叫法，界面文案统一用它 */
const sourceNoun = computed(() => (config.value.accountSource === 'apiKey' ? 'API Key' : 'account'))

/** Key 下拉的展示名：绑定邮箱 > 备注 > Key 本身，打码都跟随隐私开关 */
function keyOptionLabel(entry: { key: string; note?: string; email?: string }): string {
  const key = displayKey(entry.key, maskKeyField('apiKey'))
  if (entry.email) return `${displayEmail(entry.email, maskKeyField('email'))} · ${key}`
  const note = displayNote(entry.note, maskKeyField('note'))
  return note ? `${note} · ${key}` : key
}

/** 指定账号 / 指定 Key 的候选 */
const memberOptions = computed(() =>
  config.value.accountSource === 'apiKey'
    ? keysStore.liveKeys.map((entry) => ({ value: entry.id, label: keyOptionLabel(entry) }))
    : accountOptions.value
)

/**
 * 指定分组的候选：账号与 Key 各有一套分组，名字后面带上成员数。
 * 分组数量与成员都直接取自两个 store，在账号管理 / API Key 页增删成员、改分组时这里跟着变；
 * 反代每个请求都现读主进程里的分组成员，所以选中的分组不用重新保存就会按新成员轮询。
 */
const groupOptions = computed(() => {
  const apiKey = config.value.accountSource === 'apiKey'
  const groups = apiKey ? keysStore.groups : accountsStore.groups
  const counts = apiKey ? keysStore.groupCounts : accountsStore.groupCounts
  return groups.map((group) => ({
    value: group.id,
    label: `${group.name}（${counts[group.id] ?? 0}）`
  }))
})

/** 当前来源下还存在的分组 / 成员 id，用来滤掉已被删除的 */
const liveGroupIds = computed(
  () => new Set((config.value.accountSource === 'apiKey' ? keysStore.groups : accountsStore.groups).map((g) => g.id))
)
const liveMemberIds = computed(
  () =>
    new Set(
      (config.value.accountSource === 'apiKey' ? keysStore.data.keys : accountsStore.accounts).map((m) => m.id)
    )
)

/**
 * 两个来源的选择分开存，切换来源时互不覆盖。
 * 已被删除的分组 / 账号不显示：否则下拉框里会出现一串认不出的 id。
 */
const selectedGroupIds = computed(() =>
  (config.value.accountSource === 'apiKey' ? config.value.keyGroupIds : config.value.groupIds).filter((id) =>
    liveGroupIds.value.has(id)
  )
)
const selectedMemberIds = computed(() =>
  (config.value.accountSource === 'apiKey' ? config.value.keyIds : config.value.accountIds).filter((id) =>
    liveMemberIds.value.has(id)
  )
)

/*
 * 分组或账号在别的页面被删了，就把它从反代配置里摘掉，配置与界面保持一致。
 * 只在两个 store 都已加载出数据时做，避免启动瞬间列表还是空的就把选择全清掉。
 */
watch(
  [selectedGroupIds, selectedMemberIds],
  () => {
    const apiKey = config.value.accountSource === 'apiKey'
    const loaded = apiKey ? keysStore.data.keys.length > 0 : accountsStore.accounts.length > 0
    if (!loaded) return
    const rawGroups = apiKey ? config.value.keyGroupIds : config.value.groupIds
    const rawMembers = apiKey ? config.value.keyIds : config.value.accountIds
    const next: Partial<ProxyConfig> = {}
    if (rawGroups.length !== selectedGroupIds.value.length) Object.assign(next, groupPatch(selectedGroupIds.value))
    if (rawMembers.length !== selectedMemberIds.value.length) Object.assign(next, memberPatch(selectedMemberIds.value))
    if (Object.keys(next).length) void patch(next)
  },
  // 进页面时也检查一次：上次关应用前删掉的分组，这里要一并清理
  { immediate: true }
)

function groupPatch(ids: string[]): Partial<ProxyConfig> {
  return config.value.accountSource === 'apiKey' ? { keyGroupIds: ids } : { groupIds: ids }
}

function memberPatch(ids: string[]): Partial<ProxyConfig> {
  return config.value.accountSource === 'apiKey' ? { keyIds: ids } : { accountIds: ids }
}

/**
 * 当前策略圈定的账号 / Key id，与主进程 poolMembers 的范围口径一致
 * （状态过滤只在主进程做，这里只用来显示数量、判断模型列表是否要重拉）。
 */
const scopeIds = computed<string[]>(() => {
  const apiKey = config.value.accountSource === 'apiKey'
  // 回收站里的账号 / Key 反代不会选用，这里同样排除，数字才和实际可用范围一致
  const items = (apiKey ? keysStore.liveKeys : accountsStore.liveAccounts) as ({ id: string } & Groupable)[]
  if (config.value.accountMode === 'group') {
    const groups = new Set(selectedGroupIds.value)
    return items.filter((item) => groupIdsOf(item).some((id) => groups.has(id))).map((item) => item.id)
  }
  if (config.value.accountMode === 'selected') {
    const ids = new Set(selectedMemberIds.value)
    return items.filter((item) => ids.has(item.id)).map((item) => item.id)
  }
  return items.map((item) => item.id)
})

const scopeCount = computed(() => scopeIds.value.length)

/**
 * 改了来源 / 策略 / 选择后，模型列表不是来自当前范围里的号就自动重拉：
 * 不同订阅档位能用的模型不一样，继续用旧列表会让下拉里出现当前号根本调不了的模型。
 */
async function changePool(next: Partial<ProxyConfig>): Promise<void> {
  await patch(next)
  const cache = store.models
  if (!scopeIds.value.length) return
  if (!cache || !scopeIds.value.includes(cache.accountId)) await store.refreshModels(true)
}

/**
 * 客户端元信息。
 *
 * 名字、厂商、官网：卡片上只显示「提供商：厂商」，官网放在详情弹窗里点；
 * 改哪些文件在详情弹窗的「配置文件」里一目了然，不用再配一段说明。
 * 命令行版和桌面版同名时靠所在分组区分，桌面版不再挂「桌面版」后缀。
 */
const clientMeta: Record<ProxyClientTarget, { name: string; vendor: string; site: string }> = {
  claudeCode: {
    name: 'Claude Code CLI',
    vendor: 'Anthropic',
    site: 'https://claude.com/product/claude-code'
  },
  codex: {
    name: 'Codex CLI',
    vendor: 'OpenAI',
    site: 'https://developers.openai.com/codex/cli'
  },
  codexApp: {
    name: 'Codex',
    vendor: 'OpenAI',
    site: 'https://openai.com/codex'
  },
  claudeApp: {
    name: 'Claude Code',
    vendor: 'Anthropic',
    site: 'https://claude.ai/download'
  },
  vscode: {
    name: 'VS Code',
    vendor: 'Microsoft',
    site: 'https://code.visualstudio.com'
  },
  deepseek: {
    name: 'DeepSeek Harness Web',
    vendor: 'DeepSeek',
    // Web 版就是开源仓库里的 dsh，安装和用法都在 README 里
    site: 'https://github.com/deepseek-ai/deepseek-harness'
  },
  deepseekApp: {
    name: 'DeepSeek Harness',
    vendor: 'DeepSeek',
    site: 'https://deepseek.com/harness'
  },
  workbuddy: {
    name: 'WorkBuddy',
    vendor: 'Tencent',
    site: 'https://www.workbuddy.cn'
  },
  qoder: {
    name: 'Qoder CN',
    vendor: 'Alibaba',
    site: 'https://qoder.com.cn'
  },
  cursor: {
    name: 'Cursor',
    vendor: 'Anysphere',
    site: 'https://cursor.com'
  },
  zcode: {
    name: 'ZCode',
    vendor: 'Z.ai',
    site: 'https://zcode.z.ai'
  },
  kimi: {
    name: 'Kimi Code',
    vendor: 'Moonshot AI',
    site: 'https://www.kimi.com/code'
  }
}

/** 官网链接展示成去掉协议的短域名，卡片上不占地方 */
function siteLabel(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '')
}

function openSite(url: string): void {
  void window.api.openExternal(url)
}

/**
 * 每个目标的「重启才生效」提示。
 * 三个客户端都只在启动时读一次配置，桌面版还得完全退出（Cmd+Q / 托盘退出）才会重读。
 */
/** 一句话说明重启的必要性，不铺开讲原理 */
const RESTART_HINTS: Record<ProxyClientTarget, string> = {
  claudeCode: 'Exit the session and run claude again.',
  codex: 'Exit and restart the current codex session.',
  codexApp: 'Configuration is read at startup; quit and reopen the app.',
  cursor: 'Configuration is read at startup; quit and reopen the app.',
  claudeApp: '3P configuration is read at startup; quit and reopen the app.',
  vscode: 'Select a Kiro model in Chat; restart VS Code if it is missing.',
  deepseek: 'Exit dsh web and restart it with the command below, or use the terminal button.',
  deepseekApp: 'The desktop app normally reloads this configuration automatically. Restart below if needed.',
  workbuddy: 'WorkBuddy reloads automatically. Select a Kiro model; restart if it is missing.',
  qoder: 'Restart Qoder CN and select a Kiro model. Sign-in and permission to use custom models are required.',
  zcode: 'ZCode reloads automatically. Select a model under Kiro Manager Lite; restart if needed.',
  kimi: 'Restart Kimi Code and select a Kiro model.'
}

// ============ 配置保存 ============
const saving = ref('')

async function patch(next: Record<string, unknown>, tip?: string): Promise<void> {
  const key = Object.keys(next)[0] ?? ''
  saving.value = key
  try {
    if (await store.save(next as never)) {
      if (tip) message.success(tip)
      await store.loadClients()
    }
  } finally {
    saving.value = ''
  }
}

// ============ 监听地址与端口 ============
//
// 监听地址只有两种有意义的取值：127.0.0.1（只有本机能连）和 0.0.0.0（局域网也能连），
// 对应配置里的 allowLan。给个自由输入框反而容易填出一个本机根本没有的网卡地址，
// 服务起不来还不好查，所以用单选。

const listenOpen = ref(false)
const listenHost = ref<'127.0.0.1' | '0.0.0.0'>('127.0.0.1')
const listenPort = ref<number | null>(null)
const listenSaving = ref(false)

function openListen(): void {
  listenHost.value = config.value.allowLan ? '0.0.0.0' : '127.0.0.1'
  listenPort.value = config.value.port
  listenOpen.value = true
}

/** 改端口后已写入各客户端的地址会失效，界面要提醒重新写入 */
const listenPortChanged = computed(
  () => listenPort.value !== null && listenPort.value !== config.value.port
)

async function saveListen(): Promise<void> {
  // 清空输入框时 a-input-number 给 null，不能照单全收变成 0
  const raw = listenPort.value
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return void message.warning('Enter a port')
  }
  const port = Math.min(65535, Math.max(1024, Math.round(raw)))
  const allowLan = listenHost.value === '0.0.0.0'
  if (port === config.value.port && allowLan === config.value.allowLan) {
    listenOpen.value = false
    return
  }
  listenSaving.value = true
  try {
    // 主进程的 applyProxyConfig 会判断端口 / 监听范围变了就重启服务
    const ok = await store.save({ port, allowLan })
    if (!ok) return
    listenOpen.value = false
    await store.loadClients()
    message.success(store.running ? 'Saved; service restarted on the new address' : 'Saved')
  } finally {
    listenSaving.value = false
  }
}

// ============ API Key ============

const regenerating = ref(false)
/**
 * 默认打码（保留首尾几位，能认出是哪个 Key），点小眼睛才显示完整值；
 * 只影响页面显示，复制按钮始终复制完整 Key。不记忆，每次进页面都回到打码，免得截图时露出来。
 */
const keyRevealed = ref(false)
const keysOpen = ref(false)
const endpointsOpen = ref(false)
/** 自定义 Key 的数量，显示在默认 Key 旁边提醒用户还有别的 */
const extraKeyCount = ref(0)

async function loadKeyCount(): Promise<void> {
  const res = await window.api.listProxyKeys()
  if (res.success && res.data) extraKeyCount.value = res.data.filter((k) => !k.isDefault).length
}

async function doRegenerate(): Promise<void> {
  regenerating.value = true
  try {
    const res = await window.api.regenerateProxyDefaultKey()
    if (!res.success || !res.data) return void message.error(res.error || 'Generation failed')
    store.config = res.data.config
    store.status = res.data.status
    message.success('API key regenerated')
    // 已写入的客户端里还是旧 Key，卡片状态会变成「未配置」，要刷一下
    await store.loadClients()
  } finally {
    regenerating.value = false
  }
}

/**
 * 重新生成默认 Key。
 * 已经一键写入过的客户端里存的是旧 Key，换掉之后它们全都会 401，
 * 所以有旧 Key 时要先确认；第一次生成（还没有 Key）直接做。
 */
function regenerateKey(): void {
  if (!config.value.apiKey) return void doRegenerate()
  const applied = store.clients.filter((c) => c.applied).map((c) => clientMeta[c.target].name)
  confirmDanger({
    title: 'Regenerate API key?',
    content: applied.length
      ? `The old key will stop working immediately. Reapply configuration for ${applied.join(', ')} afterwards.`
      : 'The old key will stop working immediately. Update clients to use the new key.',
    okText: 'Regenerate',
    onOk: doRegenerate
  })
}

/** Key 管理弹窗里增删了 Key：刷新计数，有 Key 被删也可能影响客户端状态 */
function onKeysChanged(): void {
  void loadKeyCount()
}

/*
 * 每次手动启动都要先确认一遍风险：页面顶部的风险提示可以收起，看过一次的人很容易忘，
 * 而一旦启动，账号额度和客户端发来的数据就都走这条链路了。
 * 应用启动时的「自动启动」在主进程里直接起，不经过这里，也就不弹这个框。
 */
const startConfirmOpen = ref(false)

function requestStart(): void {
  startConfirmOpen.value = true
}

async function confirmStart(): Promise<void> {
  startConfirmOpen.value = false
  await store.start()
}

function stopProxy(): void {
  void store.stop()
}

// ============ 客户端接入 ============

/**
 * 写入 / 还原之后的「重启客户端」引导。
 *
 * 这两个客户端都只在启动时读一次配置文件，已经开着的会话不会跟着变，
 * 所以完成后必须明确告诉用户去重启，而不是只弹一句 toast 就完事。
 */
interface ClientPrompt {
  target: ProxyClientTarget
  action: 'apply' | 'restore'
  /**
   * confirm：先说清楚要改什么，等用户点确认；
   * running：正在写入（可能要装 CCursor，耗时较长）；
   * done / failed：已有结果。
   */
  stage: 'confirm' | 'running' | 'done' | 'failed'
  command?: string
  warning?: string
  error?: string
}
const clientPrompt = ref<ClientPrompt | null>(null)

/**
 * 写入过程的实时日志。
 * Cursor 首次写入要下载安装 CCursor（33MB + 给 Cursor 的大文件打补丁），
 * 要一两分钟，不显示进度用户会以为卡死了。
 */
const applyProgress = ref<{ target: ProxyClientTarget; lines: string[] } | null>(null)
let stopProgress: (() => void) | null = null

onMounted(() => {
  stopProgress = window.api.onProxyClientProgress(({ target, line }) => {
    if (!applyProgress.value || applyProgress.value.target !== target) {
      applyProgress.value = { target, lines: [] }
    }
    // 只留最近 200 行，安装日志很长
    const lines = applyProgress.value.lines
    lines.push(line)
    if (lines.length > 200) lines.splice(0, lines.length - 200)
  })
})

onUnmounted(() => stopProgress?.())

const promptTitle = computed(() => {
  const prompt = clientPrompt.value
  if (!prompt) return ''
  const name = clientMeta[prompt.target].name
  const verb = prompt.action === 'apply' ? 'Apply' : 'Restore'
  if (prompt.stage === 'confirm') return `${verb} ${name} configuration`
  if (prompt.stage === 'running') return `${verb} ${name} configuration`
  return `${name} configuration ${verb} ${prompt.stage === 'failed' ? 'failed' : 'complete'}`
})

/** Cursor 卡片：CCursor 已就绪（已写入过就说明装好了）时不再提示安装耗时 */
const cursorReady = computed(
  () => !store.clients.find((c) => c.target === 'cursor')?.warning
)

/**
 * 确认这一步要讲清楚的事：改哪些文件、能不能撤销、有没有额外副作用。
 * 只说会影响用户决定的，不铺开讲原理。
 */
const confirmLines = computed<string[]>(() => {
  const prompt = clientPrompt.value
  if (!prompt) return []
  const name = clientMeta[prompt.target].name

  if (prompt.action === 'restore') {
    const lines = [`Restore ${name} to its previous configuration, removing changes made by this app.`]
    if (prompt.target === 'codexApp') {
      lines.push('The desktop app will close first if running; you can reopen it afterwards.')
    }
    if (prompt.target === 'cursor') {
      lines.push('Remove the Kiro provider and disable BYOK. The CCursor patch remains; run npx @cometix/ccursor uninstall to remove it.')
    }
    return lines
  }

  const lines = [`Modify local ${name} configuration. The original is backed up and can be restored.`]
  // 桌面版没有 profile 机制，只能改全局默认；而且运行时它会回写配置，必须先退出
  if (prompt.target === 'codexApp') {
    lines.push(
      'The desktop app uses the global default provider, so model and model_provider in ~/.codex/config.toml will change. Codex commands without --profile will also use the proxy.'
    )
    lines.push('The app writes this file while running, so it will close first.')
  }
  // Cursor 首次写入会联网装 CCursor 并给 Cursor 的内核文件打补丁，这事得提前讲清楚
  if (prompt.target === 'cursor' && !cursorReady.value) {
    lines.push(
      'The first apply downloads and installs CCursor (about 33 MB; requires Node.js and network access) and patches Cursor for custom models. Restore disables BYOK but leaves the patch installed.'
    )
  }
  if (prompt.target === 'claudeApp') {
    lines.push('Enable Claude desktop 3P mode and replace api.anthropic.com with the local proxy.')
  }
  if (prompt.target === 'vscode') {
    lines.push('Add Kiro Manager Lite endpoints to chatLanguageModels.json; other groups remain unchanged.')
    lines.push('The API key is included automatically.')
  }
  // 桌面版和命令行版是两份互不相干的 profile，这点不说清楚用户会以为写一次就都通了
  if (prompt.target === 'deepseekApp') {
    lines.push('The desktop profile is separate from the CLI and needs its own configuration.')
    lines.push('Set the default model to Kiro to avoid the built-in route and missing-key errors.')
    lines.push('The desktop app normally reloads this file automatically.')
  }
  if (prompt.target === 'qoder') {
    lines.push('Add a Kiro Manager Lite provider and API key to settings.json; existing providers and plugin settings remain unchanged.')
    lines.push('Qoder shows custom models only when signed in with permission to use them.')
  }
  if (prompt.target === 'kimi') {
    lines.push('Add the kiro-manager-lite provider, API key, and model settings to config.toml; Kimi defaults remain unchanged.')
  }
  if (prompt.target === 'zcode') {
    lines.push('Add the Kiro Manager Lite provider, API key, and model settings to provider_config.json; existing providers remain unchanged.')
  }
  if (prompt.target === 'workbuddy') {
    lines.push('Add Kiro models and an API key to models.json; existing custom models remain unchanged.')
  }
  return lines
})

/**
 * 客户端详情弹窗。
 * 列表卡片只放图标、名字、官网，配置文件路径与写入/还原/启动按钮都收进这里，
 * 免得八个客户端把整页撑成一堵字墙。
 */
const clientDetail = ref<ProxyClientTarget | null>(null)

const detailState = computed(() => {
  const target = clientDetail.value
  if (!target) return null
  return store.clients.find((c) => c.target === target) ?? null
})

/** 开弹窗，停在确认这一步；真正的写入由 runClientAction 触发 */
function applyClient(target: ProxyClientTarget): void {
  if (!config.value.apiKey.trim()) {
    return void message.warning('Generate an API key first; clients need it to connect')
  }
  clientDetail.value = null
  clientPrompt.value = { target, action: 'apply', stage: 'confirm' }
}

function restoreClient(target: ProxyClientTarget): void {
  clientDetail.value = null
  clientPrompt.value = { target, action: 'restore', stage: 'confirm' }
}

/**
 * 执行写入 / 还原。
 * 过程与结果都留在同一个弹窗里：Cursor 首次要装 CCursor，
 * 一两分钟的等待必须有进度，结果也不该飘一下就没。
 */
async function runClientAction(): Promise<void> {
  const prompt = clientPrompt.value
  if (!prompt) return
  const { target, action } = prompt

  applyProgress.value = { target, lines: [] }
  clientPrompt.value = { target, action, stage: 'running' }

  const { state, error } =
    action === 'apply' ? await store.applyClient(target) : await store.restoreClient(target)

  clientPrompt.value = {
    target,
    action,
    stage: error ? 'failed' : 'done',
    command: action === 'apply' ? state?.command : undefined,
    warning: state?.warning,
    error
  }
}

/**
 * 首字耗时拆成三段：准备账号 → 上游接收（发出请求到返回响应头）→ 模型出字（响应头到第一个事件）。
 * 主进程记的 prepareMs / upstreamHeadersMs 是从请求开始的累计时间点，直接并列展示会让人误以为能相加。
 */
function firstTokenSegments(entry: ProxyLogEntry): string {
  const { prepareMs, upstreamHeadersMs, firstTokenMs } = entry
  if (prepareMs == null || upstreamHeadersMs == null || firstTokenMs == null) return ''
  return [
    `Prepare account ${prepareMs}ms`,
    `Upstream headers ${Math.max(0, upstreamHeadersMs - prepareMs)}ms`,
    `First token ${Math.max(0, firstTokenMs - upstreamHeadersMs)}ms`
  ].join(' · ')
}

/**
 * 成功率的颜色，和账号卡片用量条同一套绿 / 橙 / 红：
 *  - ≥ 95%：绿，偶发失败（客户端断开、个别限流）属正常
 *  - 80% ～ 95%：橙，有成批失败，值得看一眼日志
 *  - < 80%：红，账号池或上游有明显问题
 * 阈值与 API Key 管理、网关历史里的成功率一致。还没有请求时不上色。
 */
const successRateColor = computed(() => {
  if (!store.status.requests) return 'inherit'
  const rate = store.successRate
  if (rate >= 95) return '#52c41a'
  if (rate >= 80) return '#faad14'
  return '#ff4d4f'
})

/**
 * auto 的请求里，上游回报的实际模型；其余请求（本来就点名了模型）不重复显示。
 * 回报值是 auto 本身时也不显示，免得出现 auto → auto。
 * 实测官方目前对 auto 不回具体模型，这里平时不会出现；留着是为了官方以后回报时直接可见。
 */
function routedTo(entry: ProxyLogEntry): string {
  if (entry.kiroModel !== 'auto') return ''
  return entry.upstreamModel && entry.upstreamModel !== 'auto' ? entry.upstreamModel : ''
}

/** 流详情：上游各类事件块数 + 请求体大小；老日志没有这些字段时不显示这一行 */
function streamDetail(entry: ProxyLogEntry): string {
  const ev = entry.streamEvents
  if (!ev && entry.requestBytes == null) return ''
  const parts: string[] = []
  if (ev) {
    parts.push(
      `Text chunks ${ev.text}`,
      `Reasoning chunks ${ev.thinking}`,
      `Tool calls ${ev.toolCalls}`,
      `Hosted searches ${ev.searchCalls}`
    )
  }
  if (entry.requestBytes != null) {
    const kb = entry.requestBytes / 1024
    parts.push(`Request body ${kb >= 1024 ? `${(kb / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(kb))}KB`}`)
  }
  return parts.join(' · ')
}

/**
 * 秒数输入框的统一处理：清空或输错时回落默认值，不让「没填」变成 0 或 NaN 存下去。
 * 合法值夹到范围内并取整。
 */
const SECONDS_RANGE = {
  upstreamKeepAliveSec: [KEEP_ALIVE_MIN_SEC, KEEP_ALIVE_MAX_SEC],
  heartbeatIntervalSec: [HEARTBEAT_MIN_SEC, HEARTBEAT_MAX_SEC]
} as const

function patchSeconds(key: keyof typeof SECONDS_RANGE, v: unknown): void {
  const [min, max] = SECONDS_RANGE[key]
  const value =
    typeof v === 'number' && Number.isFinite(v)
      ? Math.min(max, Math.max(min, Math.round(v)))
      : DEFAULT_PROXY_CONFIG[key]
  void patch({ [key]: value })
}

/** 当前弹窗对应客户端的进度日志 */
const failLogLines = computed(() => {
  const prompt = clientPrompt.value
  const progress = applyProgress.value
  return prompt && progress && progress.target === prompt.target ? progress.lines : []
})

/** 复制写入/还原失败的完整日志，方便用户反馈排查 */
function copyFailLog(): void {
  const prompt = clientPrompt.value
  if (!prompt) return
  const parts: string[] = [
    `[${clientMeta[prompt.target].name}] configuration${prompt.action === 'apply' ? 'Apply' : 'Restore'} failed`,
    `Time: ${new Date().toLocaleString()}`,
    `Platform: ${navigator.userAgent}`
  ]
  if (prompt.error) parts.push(`Error: ${prompt.error}`)
  // 只取这次操作的进度：别的客户端的日志混进来会误导排查
  const lines = failLogLines.value
  if (lines.length) parts.push('', '--- Detailed log ---', ...lines)
  copyText(parts.join('\n'), 'Log copied')
}

/**
 * 客户端分两组展示。
 *
 * Codex / Claude 的命令行版与桌面版是两件不同的事：前者各自读自己的配置文件，
 * 后者只认全局默认或专门的 3P 配置。混在一堆里用户会以为写一个另一个也跟着走反代，
 * 所以按运行形态分组，各自独立写入 / 还原。
 */
const clientGroups = computed(() => {
  const groups: { title: string; hint: string; targets: ProxyClientTarget[] }[] = [
    {
      title: 'Command-line agents',
      hint: 'Run in terminal',
      targets: ['claudeCode', 'codex', 'deepseek']
    },
    {
      title: 'Desktop apps',
      hint: 'Graphical clients',
      targets: [
        'claudeApp',
        'codexApp',
        'deepseekApp',
        'cursor',
        'vscode',
        'workbuddy',
        'qoder',
        'zcode',
        'kimi'
      ]
    }
  ]
  return groups
    .map((group) => ({
      ...group,
      /*
       * 按 targets 的顺序排，而不是主进程返回的顺序：
       * 只 filter 的话卡片顺序取决于主进程列表，这里改 targets 顺序不会生效。
       */
      items: group.targets
        .map((target) => store.clients.find((item) => item.target === target))
        .filter((item): item is NonNullable<typeof item> => !!item)
    }))
    .filter((group) => group.items.length)
})

/**
 * 代为打开 / 重启客户端。
 * 图形界面的由主进程退出再拉起，命令行的开一个新终端窗口跑对应命令。
 */
const launching = ref(false)

async function openClient(target: ProxyClientTarget): Promise<void> {
  launching.value = true
  try {
    const res = await window.api.openProxyClient(target)
    if (res.success) {
      message.success(`${clientMeta[target].name} started`)
      clientPrompt.value = null
      clientDetail.value = null
    } else {
      message.error(res.error || 'Could not start')
    }
  } finally {
    launching.value = false
  }
}

/** 能由本应用代为启动的客户端：图形界面的退出再拉起，命令行的开新终端跑启动命令 */
const OPENABLE: ProxyClientTarget[] = [
  'vscode',
  'claudeCode',
  'deepseek',
  'codex',
  'claudeApp',
  'codexApp',
  'cursor',
  'deepseekApp',
  'workbuddy',
  'qoder',
  'zcode',
  'kimi'
]

/**
 * 按钮文案。
 * 图形界面客户端能探测进程，据此说「重启」还是「打开」；
 * 命令行客户端没有常驻进程，一律是「打开终端」。
 */
function openVerb(target: ProxyClientTarget): string {
  if (target === 'claudeCode' || target === 'codex' || target === 'deepseek') return 'Open terminal'
  const state = store.clients.find((c) => c.target === target)
  return state?.appRunning ? 'Restart' : 'Open'
}

/** 确认这一步展示的文件列表，比一句「本地配置文件」具体 */
const promptPaths = computed(() => {
  const target = clientPrompt.value?.target
  if (!target) return []
  return store.clients.find((c) => c.target === target)?.paths ?? []
})

/** 步骤条：确认 → 执行 → 完成 */
const promptStep = computed(() => {
  const stage = clientPrompt.value?.stage
  if (stage === 'confirm') return 0
  if (stage === 'running') return 1
  return 2
})

/** 弹窗底部按钮：只在写入/还原成功后出现 */
const promptApp = computed(() => {
  const prompt = clientPrompt.value
  if (!prompt || prompt.stage !== 'done') return null
  const target = prompt.target
  if (!OPENABLE.includes(target)) return null
  return { verb: `${openVerb(target)} ${clientMeta[target].name}`, target }
})

/**
 * 手动指定安装位置。选择框由主进程弹出并校验（选错了应用会直接报错、不保存），
 * 这里只负责把刷新后的状态放回 store；用户点取消时 data 为 null，不提示。
 */
async function pickInstallPath(target: ProxyClientTarget): Promise<void> {
  const res = await window.api.pickProxyClientPath(target)
  if (!res.success) return void message.error(res.error || 'Could not set path')
  if (!res.data) return
  store.clients = res.data
  message.success(`Set installation path for ${clientMeta[target].name}`)
}

const rechecking = ref(false)

async function recheckInstall(): Promise<void> {
  const target = clientDetail.value
  if (!target) return
  rechecking.value = true
  try {
    await store.loadClients(true)
    const installed = store.clients.find((c) => c.target === target)?.installed
    if (installed) message.success(`Detected ${clientMeta[target].name}`)
    else message.warning(`${clientMeta[target].name} not found; set its location manually`)
  } finally {
    rechecking.value = false
  }
}

async function clearInstallPath(target: ProxyClientTarget): Promise<void> {
  const res = await window.api.clearProxyClientPath(target)
  if (!res.success || !res.data) return void message.error(res.error || 'Operation failed')
  store.clients = res.data
  message.success('Automatic detection restored')
}

async function revealPath(target: ProxyClientTarget, index: number): Promise<void> {
  const res = await window.api.revealProxyClientFile(target, index)
  if (!res.success) message.error(res.error || 'Could not open folder')
}

// ============ 日志 ============
const logDetail = ref<ProxyLogEntry | null>(null)

const stateMeta: Record<ProxyLogEntry['state'], { color: string; text: string }> = {
  pending: { color: 'default', text: 'Queued' },
  streaming: { color: 'processing', text: 'Streaming' },
  success: { color: 'success', text: 'Success' },
  error: { color: 'error', text: 'failed' }
}

function accountLabel(entry: ProxyLogEntry): string {
  if (!entry.accountEmail) return '-'
  return displayEmail(entry.accountEmail, maskAccount('email'))
}

/** a-table 的 bodyCell 给的 record 是 any，绕一层函数把类型接回来 */
function logState(entry: ProxyLogEntry): { color: string; text: string } {
  return stateMeta[entry.state]
}

/**
 * 日志表列。
 * 输入 / 输出只写类型（文本、图片、工具调用……），不放内容预览：
 * 内容会把行撑得参差不齐，而且客户端发来的是源码、密钥这类东西，
 * 主进程那边也不采集输出内容。token 数放进详情里。
 */
/*
 * 表格的这几个配置提成常量：写在模板里每次渲染都会生成新对象 / 新函数，
 * 流式期间日志每 150ms 刷一次，a-table 会把它们当成 props 变化重新处理一遍。
 */
const LOG_PAGINATION = { pageSize: 20, size: 'small', showSizeChanger: false, hideOnSinglePage: true } as const
// x 等于各列宽之和：小于它时固定列会和普通列重叠
const LOG_SCROLL = { x: 1252, y: 420 }
function logRowProps(record: ProxyLogEntry): { onClick: () => void } {
  return { onClick: () => (logDetail.value = record) }
}
function logRowClass(record: ProxyLogEntry): string {
  return `log-tr ${record.state}`
}

const logColumns = [
  // 时间是 MM-DD HH:mm:ss.SSS 共 18 个等宽字符，约 130px 加单元格内边距，窄了会被截成省略号
  { title: 'Time', key: 'at', width: 160 },
  { title: 'Status', key: 'state', width: 78 },
  { title: 'Protocol', key: 'kind', width: 132 },
  { title: 'Model', key: 'model', width: 210, ellipsis: true },
  { title: 'account', key: 'account', width: 168, ellipsis: true },
  { title: 'Input tokens', key: 'inputTokens', width: 110, align: 'right' as const },
  { title: 'Output tokens', key: 'outputTokens', width: 110, align: 'right' as const },
  // 「7825ms（首字 5796ms）」约 20 个字符，按五位数毫秒留足，单元格禁止换行
  { title: 'Duration', key: 'duration', width: 200, className: 'log-duration' },
  // 固定在右侧：表格横向滚动时积分始终可见
  { title: 'Credits', key: 'credits', width: 84, fixed: 'right' as const }
]

const INPUT_LABEL: Record<ProxyInputType, string> = {
  text: 'Text',
  image: 'Image',
  toolResult: 'Tool result'
}

const OUTPUT_LABEL: Record<ProxyOutputType, string> = {
  text: 'Text',
  thinking: 'Reasoning',
  toolUse: 'Tool calls',
  webSearch: 'Web search'
}

/**
 * 日志里的 token 数。
 * 输出 token 要等请求结束才算得出来，还在进行中的显示省略号而不是 0，免得像是「没有输出」。
 * 数字加千分位：几十万的输入 token 在一排数字里才分得清量级。
 */
function tokenCell(entry: ProxyLogEntry, field: 'inputTokens' | 'outputTokens'): string {
  const value = entry[field]
  if (value == null) return entry.state === 'pending' || entry.state === 'streaming' ? '…' : '-'
  return value.toLocaleString('en-US')
}

/** 累计的输入 + 输出；读回旧版本的统计时没有这两个字段，按 0 算 */
const totalTokens = computed(
  () => (store.status.inputTokens ?? 0) + (store.status.outputTokens ?? 0)
)

/** 统计格里空间小，上万用「万」、上亿用「亿」 */
function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}

/** 没有内容时给个短横，比空格子好认 */
function inputLabel(entry: ProxyLogEntry): string {
  return entry.inputTypes?.length ? entry.inputTypes.map((t) => INPUT_LABEL[t]).join(' · ') : '-'
}

/** 还在排队 / 刚开始流式时输出类型为空，用省略号表示「还没出来」而不是「没有」 */
function outputLabel(entry: ProxyLogEntry): string {
  if (entry.outputTypes?.length) return entry.outputTypes.map((t) => OUTPUT_LABEL[t]).join(' · ')
  return entry.state === 'pending' || entry.state === 'streaming' ? '…' : '-'
}

const PROTOCOL_LABEL: Record<ProxyLogEntry['protocol'], string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  responses: 'Responses',
  gemini: 'Gemini'
}

/** 协议 + 流式与否，就是这条请求的「输入输出类型」 */
function kindLabel(entry: ProxyLogEntry): string {
  return `${PROTOCOL_LABEL[entry.protocol]} · ${entry.stream ? 'Streaming' : 'Non-streaming'}`
}

let stop: (() => void) | null = null

onMounted(async () => {
  await store.load()
  stop = store.subscribe()
  void loadKeyCount()
  // 第一次打开且从没拉过模型：静默拉一次，用户不用先去点刷新
  if (!store.models && accountsStore.accounts.length) void store.refreshModels(true)
})

onUnmounted(() => stop?.())
const proxyPanes = [{ id: 'config', label: 'Configuration' }, { id: 'clients', label: 'Clients' }, { id: 'activity', label: 'Activity' }] as const
const proxyPane = ref<string>('config')
</script>

<template>
  <div class="proxy-page">
    <section class="risk-disclosure" aria-labelledby="proxy-risk-title">
      <div class="risk-head"><h2 id="proxy-risk-title">Review proxy risks before use</h2>
        <button type="button" class="inline-action" aria-controls="proxy-risks" :aria-expanded="riskOpen" @click="toggleRisk">{{ riskOpen ? 'Hide risks' : 'Show risks' }}</button></div>
      <ul v-show="riskOpen" id="proxy-risks" class="risk-notes">
        <li><strong>Accounts.</strong> This unofficial proxy may violate service terms. Unusual traffic can lead to rate limits or account suspension.</li>
        <li><strong>Credits.</strong> Agent clients may use substantial credits through repeated requests.</li>
        <li><strong>Network exposure.</strong> Keep API key validation enabled, especially when listening on the local network.</li>
        <li><strong>Data.</strong> Client content is forwarded upstream. Request metadata is kept in local logs.</li>
        <li><strong>Configuration.</strong> Client setup changes local files. Originals are backed up and can be restored.</li>
      </ul>
    </section>
    <section class="service-overview" aria-labelledby="proxy-service-title">
      <div class="service-head">
        <div><h2 id="proxy-service-title">Proxy service</h2>
          <p class="service-state" role="status">{{ store.running ? 'Running' : 'Stopped' }}<span v-if="store.status.error" class="service-error"> · {{ store.status.error }}</span></p>
        </div>
        <a-button v-if="store.running" type="primary" danger :loading="store.busy === 'stop'" @click="stopProxy">Stop proxy</a-button>
        <a-button v-else type="primary" :loading="store.busy === 'start'" @click="requestStart">Start proxy</a-button>
      </div>
      <dl class="service-data">
        <div class="service-row">
          <dt>Client URLs</dt>
          <dd class="url-lines">
            <div class="protocol-row"><span>Anthropic</span><code>{{ store.baseUrl }}</code><button type="button" class="inline-action" aria-label="Copy Anthropic client URL" @click="copyText(store.baseUrl, 'Address copied')">Copy</button></div>
            <div class="protocol-row"><span>OpenAI</span><code>{{ store.openAiBaseUrl }}</code><button type="button" class="inline-action" aria-label="Copy OpenAI client URL" @click="copyText(store.openAiBaseUrl, 'Address copied')">Copy</button></div>
            <span v-if="config.allowLan" class="lan-note">Accessible on local network</span>
          </dd>
          <dd class="service-actions"><a-button type="link" size="small" @click="endpointsOpen = true">API endpoints</a-button><a-button type="link" size="small" @click="openListen">Change address</a-button></dd>
        </div>
        <div class="service-row">
          <dt>API key</dt>
          <dd class="key-reading">
            <a-tooltip v-if="config.apiKey" title="Copy full API key"><button type="button" class="key-copy" aria-label="Copy full API key" @click="copyText(config.apiKey, 'API key copied')">{{ keyRevealed ? config.apiKey : maskKey(config.apiKey) }}</button></a-tooltip>
            <span v-else>Not set. Select Regenerate to create a key.</span>
            <span v-if="extraKeyCount" class="key-count">{{ extraKeyCount }} additional custom {{ extraKeyCount === 1 ? 'key' : 'keys' }}</span>
          </dd>
          <dd class="service-actions">
            <a-button type="link" size="small" :disabled="!config.apiKey" @click="keyRevealed = !keyRevealed">{{ keyRevealed ? 'Hide' : 'Show' }}</a-button>
            <a-button type="link" size="small" :loading="regenerating" @click="regenerateKey">Regenerate</a-button>
            <a-button type="link" size="small" @click="keysOpen = true">Manage keys</a-button>
          </dd>
        </div>
      </dl>
    </section>
    <DeskPaneNav v-model="proxyPane" :panes="proxyPanes" id-base="proxy" label="Local proxy" />
    <section v-show="proxyPane === 'config'" id="proxy-pane-config" role="tabpanel" aria-labelledby="proxy-tab-config" tabindex="0" class="pane-content">
      <section class="config-group"><h2>Accounts and models</h2>
        <div class="config-row"><h3 id="proxy-field-0">Account source</h3>
          <div class="field-controls" role="group" aria-labelledby="proxy-field-0">
            <a-radio-group
            :value="config.accountSource"
            button-style="solid"
            @change="(e: any) => changePool({ accountSource: e.target.value })"
          >
            <a-radio-button value="account">Accounts</a-radio-button>
            <a-radio-button value="apiKey">API Key</a-radio-button>
          </a-radio-group>
          <span class="field-hint muted">
            {{
              config.accountSource === 'apiKey'
                ? 'Use Kiro API keys (ksk_)'
                : 'Use accounts'
            }}
          </span>
          </div>
        </div>
        <div class="config-row"><h3 id="proxy-field-1">Selection strategy</h3>
          <div class="field-controls" role="group" aria-labelledby="proxy-field-1">
            <a-radio-group
            :value="config.accountMode"
            button-style="solid"
            @change="(e: any) => changePool({ accountMode: e.target.value })"
          >
            <a-radio-button value="roundRobin">Round robin</a-radio-button>
            <a-radio-button value="group">Selected groups</a-radio-button>
            <a-radio-button value="selected">Selected {{ sourceNoun }}</a-radio-button>
          </a-radio-group>
          <a-select
            v-if="config.accountMode === 'group'"
            :value="selectedGroupIds"
            :options="groupOptions"
            mode="multiple"
            show-search
            option-filter-prop="label"
            :placeholder="`Select ${sourceNoun} groups`"
            :not-found-content="`No ${sourceNoun} groups`"
            style="width: 320px"
            max-tag-count="responsive"
            @change="(v: any) => changePool(groupPatch(v))"
          />
          <a-select
            v-else-if="config.accountMode === 'selected'"
            :value="selectedMemberIds"
            :options="memberOptions"
            mode="multiple"
            show-search
            option-filter-prop="label"
            :placeholder="`Select one or more ${sourceNoun}`"
            style="width: 420px"
            max-tag-count="responsive"
            @change="(v: any) => changePool(memberPatch(v))"
          />
          <span class="field-hint muted">
            Requests rotate through {{ scopeCount }} selected {{ sourceNoun }} entries. Exhausted keys are tried last; banned or invalid accounts are skipped.
          </span>
          </div>
        </div>
        <div class="config-row"><h3 id="proxy-field-2">Model</h3>
          <div class="field-controls" role="group" aria-labelledby="proxy-field-2">
            <div class="model-picker">
            <ModelCascader
              :models="cascaderModels"
              :value="modelSelection"
              :disabled="store.modelsLoading"
              placeholder="Select model and reasoning level"
              @change="onModelChange"
            />
          </div>
          <a-tooltip title="Refresh models using the selected account">
            <a-button :loading="store.modelsLoading" @click="store.refreshModels()">

              Refresh models
            </a-button>
          </a-tooltip>
          <span class="field-hint muted">
            Models: <template v-if="modelSource">{{ modelSource.count }} from <a-tooltip :title="modelSource.isEmail ? 'Copy email' : 'Copy'"><button type="button" class="copy-owner" @click="copyText(modelSource.owner, 'Copied')">{{ modelSource.ownerText }}</button></a-tooltip> · {{ modelSource.at }}</template><template v-else>Using built-in models until refreshed.</template> Client-requested models take precedence when recognized.
          </span>
          <span class="field-hint muted">Reasoning: {{ selectedEffort?.options.length ? `Available: ${selectedEffort.options.join(' / ')}; default: ${selectedEffort.default ?? 'not specified'}` : 'No adjustable reasoning levels' }}. Client requests take precedence when supported.
          </span>
          </div>
        </div>
      </section>
      <section class="config-group"><h2>Connection settings</h2>
        <div class="config-row"><h3 id="proxy-field-3">Upstream endpoint</h3>
          <div class="field-controls" role="group" aria-labelledby="proxy-field-3">
            <a-radio-group
            class="boxed-radio"
            :value="config.endpoint"
            @change="(e: any) => patch({ endpoint: e.target.value })"
          >
            <a-radio value="auto">Auto</a-radio>
            <a-radio value="amazonq">Amazon Q</a-radio>
            <a-radio value="codewhisperer">CodeWhisperer</a-radio>
          </a-radio-group>
          <span class="field-hint muted">Auto tries Amazon Q, then CodeWhisperer.</span>
          </div>
        </div>
        <div class="config-row"><h3 id="proxy-field-4">Automatic retry</h3>
          <div class="field-controls" role="group" aria-labelledby="proxy-field-4">
            <span class="switch-item">
            <a-switch
              size="small"
              aria-label="Retry on failure"
                :checked="config.retryEnabled"
              @change="(v: any) => patch({ retryEnabled: !!v })"
            />
            <a-tooltip
              :title="`Retry the same ${sourceNoun} before trying the next. Invalid or exhausted entries are skipped.`"
            >
              <span class="switch-label">Retry on failure</span>
            </a-tooltip>
          </span>
          <!-- 次数与间隔单独一行，只在开启时出现：关闭时它们不起作用，留着只会让人以为还在重试 -->
          <div v-if="config.retryEnabled" class="field-sub">
            <span class="muted">Retries per {{ sourceNoun }}</span>
            <a-input-number
              :value="config.maxRetries"
              :min="0"
              :max="10"
              style="width: 110px"
              @change="(v: any) => typeof v === 'number' && patch({ maxRetries: Math.round(v) })"
            />
            <span class="muted">times</span>
            <a-divider type="vertical" style="margin: 0 4px" />
            <span class="muted">Interval</span>
            <a-input-number
              :value="config.retryDelayMs"
              :min="0"
              :max="10000"
              :step="100"
              style="width: 120px"
              @change="(v: any) => typeof v === 'number' && patch({ retryDelayMs: Math.round(v) })"
            />
            <span class="muted">ms</span>
          </div>
          <span class="field-hint muted">
            {{
              config.retryEnabled
                ? `Retry each ${sourceNoun} up to ${config.maxRetries} times`
                : `Report failures immediately; exhausted or banned entries are skipped`
            }}. Responses already streaming are not retried.
          </span>
          </div>
        </div>
        <div class="config-row"><h3 id="proxy-field-5">Connection keep-alive</h3>
          <div class="field-controls" role="group" aria-labelledby="proxy-field-5">
            <!--
            控件直接跟在标签后面，和「载荷」一样。别包 field-sub：它占满整行（flex-basis 100%），
            会把输入框挤到第二行，标签那一行就只剩一个字，空出一大块。
          -->
          <span class="muted">Upstream idle</span>
          <a-input-number
              :value="config.upstreamKeepAliveSec"
              :min="KEEP_ALIVE_MIN_SEC"
              :max="KEEP_ALIVE_MAX_SEC"
              :placeholder="String(DEFAULT_PROXY_CONFIG.upstreamKeepAliveSec)"
              style="width: 120px"
              @change="(v: unknown) => patchSeconds('upstreamKeepAliveSec', v)"
            />
          <span class="muted">seconds before disconnect</span>
          <span class="field-hint muted">
            Connections are reused within this idle period. Leave blank for the default {{ DEFAULT_PROXY_CONFIG.upstreamKeepAliveSec }} seconds.
          </span>
          </div>
        </div>
        <div class="config-row"><h3 id="proxy-field-6">Heartbeat</h3>
          <div class="field-controls" role="group" aria-labelledby="proxy-field-6">
            <span class="switch-item">
            <a-switch
              size="small"
              aria-label="Streaming heartbeat"
                :checked="config.heartbeatEnabled"
              @change="(v: any) => patch({ heartbeatEnabled: !!v })"
            />
            <a-tooltip
              title="Send keep-alive messages during long pauses after streaming starts."
            >
              <span class="switch-label">Streaming heartbeat</span>
            </a-tooltip>
          </span>
          <!-- 间隔只在开启时出现，和自动重试一致 -->
          <div v-if="config.heartbeatEnabled" class="field-sub">
            <span class="muted">After idle</span>
            <a-input-number
              :value="config.heartbeatIntervalSec"
              :min="HEARTBEAT_MIN_SEC"
              :max="HEARTBEAT_MAX_SEC"
              :placeholder="String(DEFAULT_PROXY_CONFIG.heartbeatIntervalSec)"
              style="width: 120px"
              @change="(v: unknown) => patchSeconds('heartbeatIntervalSec', v)"
            />
            <span class="muted">seconds</span>
          </div>
          <span class="field-hint muted">
            {{
              config.heartbeatEnabled
                ? `Send a heartbeat after ${config.heartbeatIntervalSec} seconds of silence; default ${DEFAULT_PROXY_CONFIG.heartbeatIntervalSec} seconds`
                : 'No heartbeat is sent; clients with idle timeouts may reconnect'
            }}. Heartbeats start only after the response begins so errors retain their status codes.
          </span>
          </div>
        </div>
      </section>
      <section class="config-group"><h2>Requests and access</h2>
        <div class="config-row"><h3 id="proxy-field-7">Tool calls</h3>
          <div class="field-controls" role="group" aria-labelledby="proxy-field-7">
            <span class="switch-item">
            <a-switch
              size="small"
              aria-label="Tool execution mode"
              :checked="config.managedToolExecution"
              :disabled="config.disableTools"
              @change="(v: any) => patch({ managedToolExecution: !!v })"
            />
            <a-tooltip>
              <template #title>
                <div class="switch-tip">
                  <div><b>On: </b>The proxy provides Kiro web search to the model.</div>
                  <div><b>Off: </b>The client handles tools.</div>
                </div>
              </template>
              <span class="switch-label">Tool execution mode</span>
            </a-tooltip>
          </span>
          <span class="switch-item">
            <a-switch
              size="small"
              aria-label="Disable tool calls"
                :checked="config.disableTools"
              @change="(v: any) => patch({ disableTools: !!v })"
            />
            <a-tooltip>
              <template #title>
                <div class="switch-tip">
                  <div><b>On: </b>Remove tools from requests and convert historical calls to text.</div>
                  <div><b>Off: </b>Pass client tools to the model unchanged.</div>
                </div>
              </template>
              <span class="switch-label">Disable tool calls</span>
            </a-tooltip>
          </span>
          <span v-if="config.disableTools" class="field-hint warn">
            Tools are disabled; agents cannot access files or run commands.
          </span>
          </div>
        </div>
        <div class="config-row"><h3 id="proxy-field-8">Request logs</h3>
          <div class="field-controls" role="group" aria-labelledby="proxy-field-8">
            <span class="switch-item">
            <a-switch
              size="small"
              aria-label="Request logging"
              :checked="config.logRequests"
              @change="(v: any) => patch({ logRequests: !!v })"
            />
            <a-tooltip title="Requests and totals continue, but individual requests are not logged; failures are still recorded.">
              <span class="switch-label">Request logging</span>
            </a-tooltip>
          </span>
          <span class="switch-item">
            <a-switch
              size="small"
              aria-label="Streaming logs"
                :checked="config.logStreamEvents"
              @change="(v: any) => patch({ logStreamEvents: !!v })"
            />
            <a-tooltip title="Log a streaming summary for each request for troubleshooting.">
              <span class="switch-label">Streaming logs</span>
            </a-tooltip>
          </span>
          </div>
        </div>
        <div class="config-row"><h3 id="proxy-field-9">Payload limit (KB)</h3>
          <div class="field-controls" role="group" aria-labelledby="proxy-field-9">
            <a-input-number
            :value="config.payloadLimitKB"
            :min="PAYLOAD_LIMIT_MIN_KB"
            :max="PAYLOAD_LIMIT_MAX_KB"
            :step="128"
            :precision="0"
            style="width: 140px"
            @change="
              (v: any) =>
                typeof v === 'number' &&
                patch({
                  payloadLimitKB: Math.min(PAYLOAD_LIMIT_MAX_KB, Math.max(PAYLOAD_LIMIT_MIN_KB, Math.round(v)))
                })
            "
          />
          <span class="field-hint muted">
            Maximum request body size sent to Kiro. Older history is trimmed first; system instructions and the latest four messages are retained.
          </span>
          </div>
        </div>
        <div class="config-row"><h3 id="proxy-field-10">Startup and access</h3>
          <div class="field-controls" role="group" aria-labelledby="proxy-field-10">
            <a-checkbox
            :checked="config.autoStart"
            @change="(e: any) => patch({ autoStart: e.target.checked })"
          >
            Start proxy when the app starts
          </a-checkbox>
          <a-checkbox
            :checked="config.requireApiKey"
            @change="(e: any) => patch({ requireApiKey: e.target.checked })"
          >
            Require API key
          </a-checkbox>
          <span v-if="!config.requireApiKey" class="field-hint warn">
            Without validation, local programs can use your credits.
          </span>
          </div>
        </div>
      </section>
    </section>
    <section v-show="proxyPane === 'clients'" id="proxy-pane-clients" role="tabpanel" aria-labelledby="proxy-tab-clients" tabindex="0" class="pane-content">
      <div v-for="group in clientGroups" :key="group.title" class="client-group">
        <h2>{{ group.title }}</h2><p class="section-note">{{ group.hint }}</p>
        <div class="table-scroll"><table class="client-table">
          <thead><tr><th scope="col">Client</th><th scope="col">Provider</th><th scope="col">Configuration</th></tr></thead>
          <tbody><tr v-for="item in group.items" :key="item.target">
            <td><button type="button" class="client-name inline-action" :aria-label="'View configuration for ' + clientMeta[item.target].name" @click="clientDetail = item.target">{{ clientMeta[item.target].name }}</button></td>
            <td>{{ clientMeta[item.target].vendor }}</td><td class="client-status">{{ !item.installed ? 'Not installed' : item.applied ? 'Configured' : 'Not configured' }}</td>
          </tr></tbody>
        </table></div>
      </div>
      <p class="section-note">Select a client to view, apply, or restore its configuration. Other OpenAI-compatible clients can use <code>{{ store.openAiBaseUrl }}</code> and the API key.</p>
    </section>
    <section v-show="proxyPane === 'activity'" id="proxy-pane-activity" role="tabpanel" aria-labelledby="proxy-tab-activity" tabindex="0" class="pane-content">
      <section class="activity-group">
        <div class="log-head"><div><h2>Request log</h2><p class="section-note">{{ store.logs.length }} {{ store.logs.length === 1 ? 'entry' : 'entries' }} · Live</p></div>
        <a-space>
          <a-button :size="toolbarSize" :loading="store.loading" @click="store.load()">

            Refresh
          </a-button>
          <a-button :size="toolbarSize" :disabled="!store.logs.length" @click="store.clearLogs()">

            Clear log
          </a-button>
          <a-button :size="toolbarSize" @click="store.resetStats()">

            Reset statistics
          </a-button>
        </a-space>

        </div>
        <dl class="traffic-totals">
          <div><dt>Requests</dt><dd>{{ store.status.requests }}</dd></div>
          <div><dt>Succeeded</dt><dd>{{ store.status.succeeded }}</dd></div>
          <div><dt>Failed</dt><dd>{{ store.status.failed }}</dd></div>
          <div><dt>Success rate</dt><dd>{{ store.successRate.toFixed(1) }}%</dd></div>
          <div><dt>Tokens used</dt><dd>{{ formatTokens(totalTokens) }}</dd></div>
          <div><dt>Credits used</dt><dd>{{ formatCredits(store.status.credits, true) }}</dd></div>
        </dl>
      <a-table
        class="log-table"
        :columns="logColumns"
        :data-source="store.logs"
        :bordered="false"
        row-key="id"
        size="small"
        :pagination="LOG_PAGINATION"
        :scroll="LOG_SCROLL"
        :custom-row="logRowProps"
        :row-class-name="logRowClass"
      >
        <template #emptyText>
          <div class="empty muted">
            No requests yet. Start the proxy and send a message from a client.
          </div>
        </template>
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'at'">
            <button type="button" class="inline-action log-time" :aria-label="'View request at ' + formatLogTime(record.at)" @click.stop="logDetail = record">{{ formatLogTime(record.at) }}</button>
          </template>
          <template v-else-if="column.key === 'state'">
            <span class="log-state">{{ logState(record).text }}</span>
          </template>
          <template v-else-if="column.key === 'kind'">
            <span class="muted">{{ kindLabel(record) }}</span>
          </template>
          <template v-else-if="column.key === 'model'">
            <span class="mono log-model">{{ record.kiroModel }}</span>
            <!-- auto 时把 Kiro 实际路由到的模型跟在后面，一眼看出这条请求用了谁 -->
            <span v-if="routedTo(record)" class="log-effort mono"> → {{ routedTo(record) }}</span>
            <span v-if="record.effort" class="log-effort mono"> · {{ record.effort }}</span>
          </template>
          <template v-else-if="column.key === 'account'">{{ accountLabel(record) }}</template>
          <template v-else-if="column.key === 'inputTokens'">
            <span class="num">{{ tokenCell(record, 'inputTokens') }}</span>
          </template>
          <template v-else-if="column.key === 'outputTokens'">
            <span class="num">{{ tokenCell(record, 'outputTokens') }}</span>
          </template>
          <template v-else-if="column.key === 'duration'">
            <span class="num">{{ record.durationMs != null ? `${record.durationMs}ms` : '…' }}</span>
            <span v-if="record.firstTokenMs != null" class="muted num">
              (first token {{ record.firstTokenMs }}ms)
            </span>
          </template>
          <template v-else-if="column.key === 'credits'">
            <span v-if="record.credits" class="credit num">
              {{ formatCredits(record.credits, true) }}
            </span>
            <span v-else class="muted">-</span>
          </template>
        </template>
      </a-table>

      </section>
      <section v-if="store.usage.length" class="activity-group">
        <h2>Usage by account</h2>
        <div class="table-scroll"><table class="usage-table"><thead><tr><th scope="col">Account</th><th scope="col">Requests</th><th scope="col">Failed</th><th scope="col">Credits</th></tr></thead>
          <tbody><tr v-for="item in store.usage" :key="item.accountId"><td>{{ displayEmail(item.email, maskAccount('email')) }}</td><td>{{ item.requests }}</td><td>{{ item.failed || 0 }}</td><td>{{ formatCredits(item.credits, true) }}</td></tr></tbody>
        </table></div>
      </section>
    </section>
    <!--
      客户端详情：状态 + 官网 + 配置文件目录 + 写入/还原/启动。
      列表上只留图标、名字和官网，这些细节等用户真要动手时再给。
    -->
    <a-modal
      :open="!!detailState"
      :width="640"
      centered
      :footer="null"
      @cancel="clientDetail = null"
    >
      <template #title>
        <span class="modal-title">

          {{ detailState ? clientMeta[detailState.target].name : '' }}
        </span>
      </template>

      <div v-if="detailState" class="client-detail">
        <div class="cd-top">
          <span v-if="!detailState.installed" class="quiet-state">Not installed</span>
          <span v-else class="quiet-state">{{ detailState.applied ? 'Using this proxy' : 'Not configured' }}</span>
          <button type="button"
            class="cd-site inline-action"
            :title="clientMeta[detailState.target].site"
            @click="openSite(clientMeta[detailState.target].site)"
          >
            {{ siteLabel(clientMeta[detailState.target].site) }}
          </button>
        </div>

        <a-alert
          v-if="detailState.warning"
          :type="detailState.installed ? 'info' : 'warning'"
          show-icon
        >
          <template #message>
            {{ detailState.warning }}
            <!-- 装在非默认位置时自动检测会漏，让用户自己指一次 -->
            <template v-if="!detailState.installed">
            If installed, <a
              class="pick-link"
              role="button"
              tabindex="0"
              @click="pickInstallPath(detailState.target)"
              @keydown.enter="pickInstallPath(detailState.target)"
            >set its location</a>
            </template>
          </template>
        </a-alert>

        <!-- 认的是哪一份：同一台机器上装了多份（或便携版）时，用户得能看出来、能改 -->
        <div v-if="detailState.installPath" class="cd-sect">
          <div class="cd-title">
            Installation path
            <span v-if="detailState.customPath" class="quiet-state">
              Set manually
            </span>
          </div>
          <div class="client-path">
            <span class="mono">{{ detailState.installPath }}</span>
            <a-button type="link" size="small" @click="pickInstallPath(detailState.target)">
              {{ detailState.customPath ? 'Choose again' : 'Change' }}
            </a-button>
            <a-button
              v-if="detailState.customPath"
              type="link"
              size="small"
              @click="clearInstallPath(detailState.target)"
            >
              Restore auto-detection
            </a-button>
          </div>
        </div>

        <!-- Codex 走 profile，不带参数不会用到我们的配置，这行必须给出来 -->
        <div v-if="detailState.command" class="cd-sect">
          <div class="cd-title">Launch command</div>
          <div class="restart-cmd">
            <span class="mono">{{ detailState.command }}</span>
            <a-button
              type="text"
              size="small"
              @click="copyText(detailState.command, 'Command copied')"
            >
              Copy
            </a-button>
          </div>
        </div>

        <div v-if="detailState.paths.length" class="cd-sect">
          <div class="cd-title">Configuration file</div>
          <div v-for="(path, index) in detailState.paths" :key="path" class="client-path">
            <PathMenu :path="path" @reveal="revealPath(detailState.target, index)" />
          </div>
        </div>

        <!-- 要不要重启在写入成功那一步再说，这里只放操作 -->
        <div class="cd-actions">
          <!-- 刚装完不用关弹窗再开：点一下重新查。已装的用不上，不显示 -->
          <a-button
            v-if="!detailState.installed"
            class="cd-recheck"
            :loading="rechecking"
            @click="recheckInstall"
          >
            Detect again
          </a-button>
          <!-- 没装就禁掉：写下去只会给不存在的客户端造出配置文件 -->
          <a-tooltip :title="detailState.installed ? '' : detailState.warning">
            <a-button
              type="primary"
              :disabled="!detailState.installed"
              :loading="store.busy === `apply:${detailState.target}`"
              @click="applyClient(detailState.target)"
            >
              Apply configuration
            </a-button>
          </a-tooltip>
          <a-button
            :disabled="!detailState.hasBackup"
            :loading="store.busy === `restore:${detailState.target}`"
            @click="restoreClient(detailState.target)"
          >
            Restore
          </a-button>
          <!-- 代为打开 / 重启：图形界面退出再拉起，命令行开新终端 -->
          <a-button
            v-if="OPENABLE.includes(detailState.target)"
            :disabled="!detailState.installed"
            :loading="launching"
            @click="openClient(detailState.target)"
          >
            {{ openVerb(detailState.target) }}
          </a-button>
        </div>
      </div>
    </a-modal>

    <!--
      写入 / 还原的过程与结果。
      尺寸、居中、固定高度都与「订阅管理」弹窗一致：加载完不会整块跳一下。
    -->
    <a-modal
      v-if="clientPrompt"
      :open="true"
      centered
      width="820px"
      :footer="null"
      :mask-closable="clientPrompt.stage !== 'running'"
      :closable="clientPrompt.stage !== 'running'"
      @cancel="clientPrompt = null"
    >
      <template #title>
        <span class="modal-title">

          {{ promptTitle }}
        </span>
      </template>

      <div class="modal-body">
        <a-steps
          class="prompt-steps"
          size="small"
          :current="promptStep"
          :status="clientPrompt.stage === 'failed' ? 'error' : 'process'"
          :items="[
            { title: 'Review changes' },
            { title: clientPrompt.action === 'apply' ? 'Apply configuration' : 'Restore configuration' },
            { title: 'complete' }
          ]"
        />

        <!-- 第一步：说清楚要改什么、能不能撤销，再让用户点 -->
        <div v-if="clientPrompt.stage === 'confirm'" class="stage">
          <a-result
            status="warning"
            :title="promptTitle"
            :sub-title="`Files to change: ${clientMeta[clientPrompt.target].name}`"
          >
            <template #extra>
              <div class="result-extra">
                <ul class="confirm-list">
                  <li v-for="(line, i) in confirmLines" :key="i">{{ line }}</li>
                </ul>

                <!-- 把实际会动到的文件列出来，比一句「本地配置文件」具体得多 -->
                <div v-if="promptPaths.length" class="confirm-paths">
                  <div v-for="p in promptPaths" :key="p" class="mono">{{ p }}</div>
                </div>

                <a-space>
                  <a-button @click="clientPrompt = null">Cancel</a-button>
                  <a-button
                    type="primary"
                    :danger="clientPrompt.action === 'restore'"
                    @click="runClientAction()"
                  >
                    {{ clientPrompt.action === 'apply' ? 'Apply' : 'Restore' }}
                  </a-button>
                </a-space>
              </div>
            </template>
          </a-result>
        </div>

        <!-- 进行中：转圈 + 实时日志，Cursor 首次要装 CCursor，这段可能一两分钟 -->
        <div v-else-if="clientPrompt.stage === 'running'" class="stage">
          <a-spin size="large" />
          <span class="stage-text muted">
            {{
              applyProgress && applyProgress.lines.length
                ? applyProgress.lines[applyProgress.lines.length - 1]
                : 'Applying configuration…'
            }}
          </span>
          <div v-if="applyProgress && applyProgress.lines.length > 1" class="stage-log">
            <div v-for="(line, i) in applyProgress.lines.slice(-8)" :key="i" class="mono">
              {{ line }}
            </div>
          </div>
        </div>

        <!-- 失败：原始报错留在屏幕上，给关闭 / 重试 -->
        <div v-else-if="clientPrompt.stage === 'failed'" class="stage">
          <a-result
            status="error"
            :title="`${clientMeta[clientPrompt.target].name} configuration ${clientPrompt.action === 'apply' ? 'Apply' : 'Restore'} failed`"
            :sub-title="clientPrompt.error"
          >
            <template #extra>
              <!-- 报错里常写「详见上面的日志」，失败时把最后几行留在屏幕上，完整内容走复制 -->
              <div v-if="failLogLines.length" class="stage-log fail-log">
                <div v-for="(line, i) in failLogLines.slice(-8)" :key="i" class="mono">
                  {{ line }}
                </div>
              </div>
              <a-space>
                <a-button @click="clientPrompt = null">Close</a-button>
                <a-button @click="copyFailLog()">

                  Copy log
                </a-button>
                <a-button
                  type="primary"
                  @click="
                    clientPrompt.action === 'apply'
                      ? applyClient(clientPrompt.target)
                      : restoreClient(clientPrompt.target)
                  "
                >
                  Retry
                </a-button>
              </a-space>
            </template>
          </a-result>
        </div>

        <!-- 成功：图标 + 标题 + 说明 + 打开/重启 -->
        <div v-else class="stage">
          <a-result
            status="success"
            :title="`${clientMeta[clientPrompt.target].name} configuration ${clientPrompt.action === 'apply' ? 'applied' : 'restored'}`"
            :sub-title="RESTART_HINTS[clientPrompt.target]"
          >
            <template #extra>
              <div class="result-extra">
                <!-- 命令行版靠 --profile 生效，这条命令必须给出来 -->
                <div v-if="clientPrompt.action === 'apply' && clientPrompt.command" class="restart-cmd">
                  <!-- 标签只是说明，复制按钮只复制命令本身 -->
                  <span class="cmd-label">Run in terminal: </span>
                  <span class="mono">{{ clientPrompt.command }}</span>
                  <a-button
                    type="text"
                    size="small"
                    @click="copyText(clientPrompt.command, 'Command copied')"
                  >
                    Copy
                  </a-button>
                </div>

                <!-- 只有真正会导致连不上的问题才提示 -->
                <a-alert
                  v-if="clientPrompt.warning"
                  type="warning"
                  show-icon
                  :message="clientPrompt.warning"
                />

                <!--
                  按钮直接作 a-space 的子节点，别再包一层 <template v-if>：
                  a-space 按子节点逐个加间距，包起来的两个按钮会被当成一个节点，中间一点空隙都没有。
                -->
                <a-space :size="12" class="result-actions">
                  <a-button v-if="promptApp" :disabled="launching" @click="clientPrompt = null">
                    Later
                  </a-button>
                  <a-button
                    v-if="promptApp"
                    type="primary"
                    :loading="launching"
                    @click="openClient(promptApp.target)"
                  >
                    {{ promptApp.verb }} now
                  </a-button>
                  <a-button v-else type="primary" @click="clientPrompt = null">OK</a-button>
                </a-space>
              </div>
            </template>
          </a-result>
        </div>
      </div>
    </a-modal>

    <!-- API 端点与在线调试 -->
    <ProxyEndpointsModal
      v-if="endpointsOpen"
      :base-url="store.baseUrl"
      :api-key="config.apiKey"
      :model="config.defaultModel"
      :running="store.running"
      @close="endpointsOpen = false"
    />

    <!-- 多 API Key 管理 -->
    <ProxyKeysModal v-if="keysOpen" @close="keysOpen = false" @changed="onKeysChanged" />

    <!-- 监听地址与端口 -->
    <a-modal
      :open="listenOpen"
      centered
      width="520px"
      title="Local proxy URL"
      ok-text="Save"
      cancel-text="Cancel"
      :confirm-loading="listenSaving"
      @ok="saveListen"
      @cancel="listenOpen = false"
    >
      <a-form layout="vertical" class="listen-form">
        <a-form-item label="Listen address">
          <a-radio-group v-model:value="listenHost" class="listen-hosts">
            <a-radio value="127.0.0.1">
              <span class="mono">127.0.0.1</span>
              <span class="muted">　Local device only (recommended)</span>
            </a-radio>
            <a-radio value="0.0.0.0">
              <span class="mono">0.0.0.0</span>
              <span class="muted">　Devices on the local network can connect</span>
            </a-radio>
          </a-radio-group>
        </a-form-item>
        <a-form-item label="Port">
          <a-input-number
            v-model:value="listenPort"
            :min="1024"
            :max="65535"
            :step="1"
            :precision="0"
            style="width: 160px"
          />
        </a-form-item>
      </a-form>
      <!-- 只在真会出问题的时候提示 -->
      <a-alert
        v-if="listenHost === '0.0.0.0' && !config.requireApiKey"
        type="error"
        show-icon
        message="Without API key validation, any device on the local network can use your credits."
      />
      <a-alert
        v-else-if="listenPortChanged && store.clients.some((c) => c.applied)"
        type="warning"
        show-icon
        message="Reapply client configuration after changing the port."
      />
    </a-modal>

    <!-- 手动启动前的风险确认；应用启动时的自动启动不走这里 -->
    <a-modal
      v-model:open="startConfirmOpen"
      centered
      :width="480"
      :mask-closable="true"
    >
      <template #title>
        <span class="modal-title start-risk-title">
          <ExclamationCircleFilled />
          Review proxy risks before use
        </span>
      </template>
      <ul class="start-risk-list">
        <li>This unofficial use may trigger rate limits or account suspension.</li>
        <li>Requests use your credits; agents may consume them quickly.</li>
        <li>Client content is forwarded upstream. Keep API key validation enabled.</li>
      </ul>
      <template #footer>
        <a-button @click="startConfirmOpen = false">Cancel</a-button>
        <a-button type="primary" :loading="store.busy === 'start'" @click="confirmStart">
          I understand; enable
        </a-button>
      </template>
    </a-modal>

    <!-- 单条日志详情 -->
    <a-modal
      :open="!!logDetail"
      :width="900"
      centered
      :footer="null"
      title="Request details"
      @cancel="logDetail = null"
    >
      <a-descriptions v-if="logDetail" class="log-detail-desc" :column="2" size="small" bordered>
        <a-descriptions-item label="Time">
          {{ formatLogTime(logDetail.at) }}
        </a-descriptions-item>
        <a-descriptions-item label="Status">
          {{ stateMeta[logDetail.state].text }}（HTTP {{ logDetail.httpStatus ?? '-' }}）
        </a-descriptions-item>
        <a-descriptions-item label="Protocol">
          {{ logDetail.protocol }} {{ logDetail.stream ? 'Streaming' : 'Non-streaming' }}
        </a-descriptions-item>
        <a-descriptions-item label="Path">
          <span class="mono">{{ logDetail.path }}</span>
        </a-descriptions-item>
        <a-descriptions-item label="Client model">
          <span class="mono">{{ logDetail.model }}</span>
        </a-descriptions-item>
        <a-descriptions-item label="Actual model">
          <span class="mono">{{ logDetail.kiroModel }}</span>
          <span class="muted"> · {{ logDetail.effort || 'Upstream default' }}</span>
        </a-descriptions-item>
        <a-descriptions-item label="account">{{ accountLabel(logDetail) }}</a-descriptions-item>
        <a-descriptions-item label="Attempts">{{ logDetail.attempts }}</a-descriptions-item>
        <a-descriptions-item label="Duration">
          {{ logDetail.durationMs != null ? `${logDetail.durationMs}ms` : '-' }}
        </a-descriptions-item>
        <a-descriptions-item label="First token">
          {{ logDetail.firstTokenMs != null ? `${logDetail.firstTokenMs}ms` : '-' }}
          <!-- 拆开看慢在哪：账号准备（刷 token / 查 profile）、上游接收请求、模型出第一个字 -->
          <!-- 记录的是从请求开始的时间点，这里换算成三段各自的耗时，相加正好等于首字 -->
          <span v-if="firstTokenSegments(logDetail)" class="muted num">
            （{{ firstTokenSegments(logDetail) }}）
          </span>
        </a-descriptions-item>
        <a-descriptions-item label="Input type">{{ inputLabel(logDetail) }}</a-descriptions-item>
        <a-descriptions-item label="Output type">{{ outputLabel(logDetail) }}</a-descriptions-item>
        <a-descriptions-item label="Token">
          In {{ logDetail.inputTokens ?? '-' }} / out {{ logDetail.outputTokens ?? '-' }}
        </a-descriptions-item>
        <a-descriptions-item label="Credits">
          {{ logDetail.credits != null ? formatCredits(logDetail.credits, true) : '-' }}
        </a-descriptions-item>
        <!-- 只看成功的：进行中还没收完事件，失败的没有完整响应，都不能下「没回报」的结论 -->
        <a-descriptions-item v-if="logDetail.state === 'success'" label="Upstream model" :span="2">
          <template v-if="logDetail.upstreamModel && logDetail.upstreamModel !== 'auto'">
            <span class="mono">{{ logDetail.upstreamModel }}</span>
            <span v-if="logDetail.kiroModel === 'auto'" class="muted">(model selected by auto)</span>
          </template>
          <!-- 实测 Kiro 对 auto 要么不回 modelId，要么原样回一个 "auto"，都拿不到具体模型 -->
          <span v-else class="muted">
            {{ logDetail.upstreamModel ? 'Upstream reported auto without a specific model' : 'Upstream did not report a specific model' }}
          </span>
        </a-descriptions-item>
        <a-descriptions-item label="Upstream endpoint" :span="2">
          <template v-if="logDetail.endpoint">
            {{ endpointName(logDetail.endpoint) }}
            <span class="mono muted">（{{ logDetail.endpoint }}）</span>
          </template>
          <span v-else class="muted">-</span>
        </a-descriptions-item>
        <!-- 和「记录流事件」写进系统日志的汇总同一份数据，不开那个开关也能在这里看到 -->
        <a-descriptions-item v-if="streamDetail(logDetail)" label="Stream details" :span="2">
          <span class="num">{{ streamDetail(logDetail) }}</span>
        </a-descriptions-item>
        <!-- 独占最后一行（标签 + 3 格值）：显示完整密钥而不是名称，名称可改、可能重名，认不准；排查时要能直接比对整串 -->
        <a-descriptions-item label="Key used" :span="2">
          <a-tooltip
            v-if="logDetail.keyValue"
            :title="logDetail.keyName ? `「${logDetail.keyName}」· Click to copy` : 'Click to copy'"
          >
            <button type="button" class="copy-owner mono" @click="copyText(logDetail.keyValue, 'API key copied')">
              {{ logDetail.keyValue }}
            </button>
          </a-tooltip>
          <span v-else-if="logDetail.keyName">{{ logDetail.keyName }}</span>
          <span v-else class="muted">No key provided (validation disabled)</span>
        </a-descriptions-item>
      </a-descriptions>

      <div v-if="logDetail?.retries.length" class="detail-block">
        <div class="detail-title">Retry history</div>
        <div v-for="(line, index) in logDetail.retries" :key="index" class="detail-line warn">
          {{ line }}
        </div>
      </div>

      <div v-if="logDetail?.error" class="detail-block">
        <div class="detail-title">Error</div>
        <div class="detail-line bad">{{ logDetail.error }}</div>
      </div>

    </a-modal>
  </div>
</template>

<style scoped>
.proxy-page { width: 100%; min-width: 0; container: proxy-page / inline-size; color: var(--desk-text); }
.proxy-page h2 { margin: 0; color: var(--desk-section-ink); font-family: var(--desk-display-font); font-size: clamp(19px,1.55vw,22px); font-weight: 680; font-stretch: 110%; font-synthesis: none; letter-spacing: 0; line-height: 1.35; overflow-wrap: break-word; text-shadow: 0 0 7px var(--desk-section-glow); }
.risk-disclosure { border-inline-start: 2px solid var(--ant-color-warning, #af7223); padding-inline-start: 14px; margin-bottom: 24px; }
.risk-head, .service-head, .log-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 20px; }
.proxy-page .risk-head h2 { font-family: inherit; font-size: 14px; font-weight: 600; font-stretch: normal; letter-spacing: 0; color: var(--desk-text); text-shadow: none; }
.risk-notes { padding-inline-start: 17px; margin: 7px 0 0; max-width: 100ch; color: var(--desk-secondary); font-size: 12.5px; line-height: 1.6; }
.risk-notes li + li { margin-top: 3px; }
.inline-action, .key-copy, button.copy-owner { padding: 0; background: none; border: 0; color: var(--desk-accent); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
.inline-action:hover, .key-copy:hover { text-decoration: underline; }
.inline-action:focus-visible, .key-copy:focus-visible, button.copy-owner:focus-visible, .pane-content:focus-visible { outline: 2px solid var(--desk-accent); outline-offset: 2px; }
.service-overview { padding-bottom: 23px; }
.service-head { align-items: center; }
.service-state { margin: 3px 0 0; color: var(--desk-secondary); font-size: 13px; }
.service-error { color: var(--ant-color-error, #b6394e); }
.service-data { margin: 16px 0 0; }
.service-row { display: grid; grid-template-columns: minmax(110px, .4fr) minmax(230px, 1.7fr) minmax(180px, .9fr); gap: 4px 20px; align-items: baseline; border-top: 1px solid var(--desk-line); padding: 12px 0; }
.service-row dt, .config-row h3 { margin: 0; color: var(--desk-text); font-size: 14px; font-weight: 550; }
.service-row dd { min-width: 0; margin: 0; }
.protocol-row { display: grid; grid-template-columns: 64px minmax(0, max-content) max-content; gap: 4px 12px; align-items: baseline; }
.protocol-row + .protocol-row { margin-top: 4px; }
.protocol-row > span, .key-count, .lan-note { color: var(--desk-secondary); font-size: 12px; }
.lan-note, .key-count { display: block; margin-top: 4px; }
.service-data code, .key-copy { font: 13px/1.6 ui-monospace, Consolas, monospace; color: var(--desk-text); overflow-wrap: anywhere; }
.key-copy { border-bottom: 1px dashed var(--desk-muted); }
.service-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 4px 14px; }
.service-actions :deep(.ant-btn-link) { padding: 0; line-height: 1.45; height: auto; }
.pane-content { min-width: 0; }
.config-group, .client-group, .activity-group { padding: 26px 0 10px; }
.config-group h2, .client-group h2, .activity-group h2 { margin-bottom: 10px; }
.config-row { display: grid; grid-template-columns: minmax(136px, .4fr) minmax(0, 2.6fr); gap: 6px 20px; align-items: baseline; padding: 13px 0; border-bottom: 1px solid var(--desk-line); }
.field-controls { display: flex; flex-wrap: wrap; align-items: center; min-width: 0; gap: 7px 10px; font-size: 13px; }
.field-controls :deep(.ant-select), .field-controls :deep(.ant-cascader-picker) { max-width: 100%; }
.field-controls .field-hint, .field-sub { flex: 1 1 100%; }
.field-sub { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; }
.field-hint, .section-note { color: var(--desk-secondary); font-size: 12.5px; line-height: 1.6; }
.field-hint { max-width: 95ch; }
.section-note { margin: 4px 0 12px; overflow-wrap: anywhere; }
.client-group + .client-group, .activity-group + .activity-group { border-top: 1px solid var(--desk-line); }
.table-scroll { width: 100%; overflow-x: auto; }
.client-table, .usage-table { border-collapse: collapse; width: 100%; text-align: left; }
.client-table th, .usage-table th, .client-table td, .usage-table td { padding: 10px 14px 10px 0; border-bottom: 1px solid var(--desk-line); }
.client-table th, .usage-table th { color: var(--desk-muted); font-size: 12px; font-weight: 500; }
.client-table td, .usage-table td { font-size: 13px; overflow-wrap: anywhere; }
.client-table th:first-child { width: 40%; }
.client-table th:nth-child(2) { width: 30%; }
.client-name { font-weight: 550; }
.client-status { color: var(--desk-secondary); }
.log-head { align-items: center; }
.log-head h2 { margin: 0; }
.log-head :deep(.ant-space) { flex-wrap: wrap; }
.traffic-totals { display: flex; flex-wrap: wrap; gap: 12px clamp(20px, 3vw, 46px); margin: 8px 0 18px; padding: 12px 0; border-block: 1px solid var(--desk-line); }
.traffic-totals dt { color: var(--desk-secondary); font-size: 12px; }
.traffic-totals dd { margin: 2px 0 0; color: var(--desk-text); font-size: 17px; font-weight: 550; font-variant-numeric: tabular-nums; }
.log-state { font-weight: 550; }
.log-time { font-family: ui-monospace, Consolas, monospace; font-variant-numeric: tabular-nums; }
@container proxy-page (max-width: 780px) {
  .service-row { grid-template-columns: minmax(90px, .4fr) minmax(0, 1.6fr); }
  .service-actions { grid-column: 2; justify-content: flex-start; }
}
@container proxy-page (max-width: 560px) {
  .service-row, .config-row { grid-template-columns: 1fr; }
  .service-actions { grid-column: auto; }
  .protocol-row { grid-template-columns: 52px minmax(0, max-content) max-content; }
}

/* 启动前风险确认：标题用警示色，要点压成三条，不重复页面顶部那份细则 */
.start-risk-title { color: var(--ant-color-error, #ff4d4f); }
.start-risk-list { margin: 4px 0 0; padding-left: 18px; line-height: 1.8; font-size: 13px; }
.switch-item { display: inline-flex; align-items: center; gap: 6px; margin-right: 18px; }
.switch-label { cursor: help; border-bottom: 1px dashed var(--kal-border); }
/* 级联选择器自己是 flex:1，外面包一层给它一个确定的宽度 */
.model-picker { display: flex; width: 420px; max-width: 100%; }
.field-hint.warn { color: #d48806; }
/* 地址 / Key 块里的文字按钮：去掉 link 按钮的内边距，按钮之间用 gap 隔开 */
.copy-owner { color: inherit; border-bottom: 1px dashed var(--kal-muted); }
.copy-owner:hover { color: var(--kal-primary); border-bottom-color: var(--kal-primary); }
/*
 * 未安装提示里的「点击此处设置」：在警告色的文字里要能认出是可点的。
 * 没有 href 的 <a> 浏览器不给手型，得自己补；悬停时铺一层浅主题色底，确认是可点的。
 */
.pick-link {
  margin: 0 2px;
  padding: 0 2px;
  border-radius: 3px;
  color: var(--kal-primary);
  font-weight: 500;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
  transition: background-color 0.15s, color 0.15s;
}
.pick-link:hover,
.pick-link:focus-visible {
  color: var(--kal-primary);
  background: color-mix(in srgb, var(--kal-primary) 12%, transparent);
  outline: none;
}
.cd-title .quiet-state { margin-left: 6px; color: var(--desk-secondary); font-weight: 400; }

.listen-form { margin-top: 8px; }
.listen-hosts { display: flex; flex-direction: column; gap: 8px; }
.boxed-radio {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 8px;
}
.boxed-radio :deep(.ant-radio-wrapper) {
  margin: 0;
  padding: 3px 12px;
  border: 1px solid var(--kal-border);
  border-radius: 6px;
  transition: border-color 0.2s, background 0.2s;
}
.boxed-radio :deep(.ant-radio-wrapper:hover) {
  border-color: var(--kal-primary);
}
.boxed-radio :deep(.ant-radio-wrapper-checked) {
  border-color: var(--kal-primary);
  background: color-mix(in srgb, var(--kal-primary) 8%, transparent);
}

/* 客户端详情弹窗 */
.client-detail { display: flex; flex-direction: column; gap: 12px; }
.cd-top { display: flex; align-items: center; gap: 10px; min-width: 0; }
.cd-top .quiet-state { color: var(--desk-secondary); }
/* 官网 tag：外观交给 a-tag，这里只补可点击的手势、悬停色和长网址省略 */
.cd-site {
  cursor: pointer;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: color 0.2s;
}
.cd-site:hover { color: var(--kal-primary); }
.cd-sect { display: flex; flex-direction: column; gap: 4px; }
.cd-title { font-size: 12px; font-weight: 600; }
.cd-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
  padding-top: 12px;
  border-top: 1px solid var(--kal-border);
}
/* 重新检测放最左边，和右侧的写入 / 还原 / 打开分开：它只是查一遍，不改任何东西 */
.cd-actions .cd-recheck { margin-right: auto; }
/* ===== 写入 / 还原弹窗：尺寸与「订阅管理」保持一致 ===== */
.modal-title { display: inline-flex; align-items: center; gap: 8px; }

/* 固定高度：三个阶段（进行中 / 失败 / 成功）切换时弹窗不会先小后大跳一下 */
.modal-body { display: flex; flex-direction: column; min-height: 420px; }
/* 步骤条固定在内容区顶部，不参与下方 stage 的居中 */
.prompt-steps {
  flex: 0 0 auto;
  max-width: 560px;
  margin: 4px auto 18px;
}
.confirm-list {
  max-width: 620px;
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.9;
  text-align: left;
  color: var(--kal-text, inherit);
}
/* 会动到的文件：等宽小字，长路径允许断行 */
.confirm-paths {
  width: 100%;
  max-width: 620px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--kal-code-bg, rgba(5, 5, 5, 0.04));
  font-size: 11px;
  line-height: 1.8;
  text-align: left;
  color: var(--kal-muted);
  word-break: break-all;
}

.stage {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
}
.stage-text { font-size: 13px; text-align: center; }
/* 安装日志：等宽、限高，只作为「还在动」的证据，不要求用户细读 */
.stage-log {
  width: 100%;
  max-width: 620px;
  max-height: 150px;
  overflow: hidden;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--kal-code-bg, rgba(5, 5, 5, 0.04));
  font-size: 11px;
  line-height: 1.7;
  color: var(--kal-muted);
}
/* 请求详情：标签不换行，值在自己的格子里换行（长邮箱、长模型名、首字耗时分解） */
.log-detail-desc :deep(.ant-descriptions-item-label) { white-space: nowrap; }
.log-table :deep(.log-duration) { white-space: nowrap; }
.log-detail-desc :deep(.ant-descriptions-item-content) { word-break: break-word; overflow-wrap: anywhere; }
/* 开关的悬停说明：「开启时 / 关闭时」各占一行 */
.switch-tip { display: flex; flex-direction: column; gap: 4px; line-height: 1.6; }
.switch-tip b { font-weight: 600; }
.stage-log .mono { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 失败时的日志是排查依据：左对齐、可滚动、长行换行，不截断 */
.stage-log.fail-log { margin: 0 auto 16px; overflow-y: auto; text-align: left; }
.stage-log.fail-log .mono { white-space: pre-wrap; word-break: break-all; }
.stage :deep(.ant-result) { padding: 0; }
/* 报错原文可能很长，限宽换行，别把弹窗顶宽 */
.stage :deep(.ant-result-subtitle) {
  max-width: 620px;
  margin: 0 auto;
  word-break: break-word;
}
.stage :deep(.ant-result-extra) { margin-top: 28px; }
/* 成功态里可能叠着启动命令、警告、按钮，竖排居中 */
.result-extra {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}
.result-extra .restart-cmd { margin: 0; }
.result-extra :deep(.ant-alert) { max-width: 620px; text-align: left; }
/* 命令前的说明文字：用正文字体和次要色，和等宽的命令本身区分开 */
.restart-cmd .cmd-label { flex: 0 0 auto; color: var(--kal-muted); }
/* 结果页底部按钮和上面的重启说明 / 启动命令拉开距离，一眼看出这是最后一步的操作 */
.result-actions { margin-top: 28px; }

.client-path {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 6px;
  margin-top: 2px;
  font-size: 12px;
  color: var(--kal-muted);
}
.client-path .mono { word-break: break-all; }
.client-path :deep(.ant-btn-link) { padding: 0 4px; height: 20px; font-size: 12px; }

/* 日志表：留表头，去掉所有分隔线，整行可点开详情 */

.empty { padding: 18px 0; text-align: center; font-size: 13px; }
.log-table :deep(.ant-table) { background: transparent; font-size: 12px; }
.log-table :deep(.ant-table-thead > tr > th) {
  border-bottom: none;
  background: var(--kal-block-bg);
  color: var(--kal-muted);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
/* 表头列之间那道竖线 */
.log-table :deep(.ant-table-thead > tr > th::before) { display: none !important; }
.log-table :deep(.ant-table-tbody > tr > td) { border-bottom: 1px solid var(--desk-line); }
.log-table :deep(.ant-table-tbody > tr) { cursor: pointer; }
.log-table :deep(.ant-table-tbody > tr.log-tr.error > td) {
  background: color-mix(in srgb, #ff4d4f 6%, transparent);
}
.log-table :deep(.ant-table-placeholder > td) { border-bottom: none; }
.log-model { font-weight: 600; }
.log-effort { color: var(--kal-primary); font-weight: 600; }
.num { font-variant-numeric: tabular-nums; }

.credit { color: var(--kal-primary); font-weight: 600; }
.warn { color: #d48806; }
.bad { color: #ff4d4f; }

/* 重启引导里的启动命令 */
.restart-cmd {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--kal-code-bg);
  font-size: 13px;
}
.restart-cmd .mono { flex: 1 1 auto; min-width: 0; font-weight: 600; word-break: break-all; }

.detail-block { margin-top: 14px; }
.detail-title { margin-bottom: 4px; font-size: 13px; font-weight: 600; }
.detail-line { font-size: 12px; line-height: 1.7; word-break: break-all; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
.muted { color: var(--kal-muted); }
</style>
