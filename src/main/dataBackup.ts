// 数据导出 / 导入（明文 JSON）与初始化
//
// 导出只带「换台机器也要接着用」的数据，其余（设置、反代监听配置、桌面 agent 写入记录、日志……）一律不带：
//  - accounts：账号（含凭证、分组、当前账号）
//  - apiKeys：Kiro API Key 列表与分组（不含网关开关、端口、IDE 端点原值，那些和本机绑定）
//  - accountUsageHistory：账号的积分变化记录
//  - apiKeyUsageHistory：API Key 的调用统计与分钟曲线
//  - proxyApiKeys：本地反代的 API Key（默认 Key + 自定义 Key）
//
// 兼容性约定（以后增减字段照这个来）：
//  - 顶层 format 固定，用来认文件；schemaVersion 只在「旧版读不懂新格式」时才加一，新增字段、新增分区都不用加。
//  - 每个分区都可以缺：缺了就是这份文件不带这部分，导入时这部分保持本机现状，不会被清空。
//  - 读不认识的分区直接跳过；记录里不认识的字段原样保留（新版本导出、旧版本导入再导出也不会丢）。
//  - 升级格式时在 migrate 里把旧版本转换成当前结构，导入代码只面对最新结构。
//
// 文件是明文，里面有账号凭证与 API Key，界面上会提醒妥善保管。
import { app, session } from 'electron'
import Store from 'electron-store'
import { existsSync, rmSync } from 'fs'
import * as path from 'path'
import {
  commitImportedData,
  getAccountData,
  getBackupDir,
  getKeyData,
  getProxyApiKeys,
  getProxyConfig,
  PRE_UPGRADE_STORE_COPY,
  resetStoreData,
  type ImportedStoreData
} from './store'
import { flushUsageHistory } from './usageHistory'
import { clearRefreshTaskLogs } from './refreshTaskLog'
import { flushGatewayHistory } from './gatewayHistory'
import { flushProxyData } from './proxyServer'
import { keyUsage, replaceKeyUsage } from './proxyUsageStore'
import {
  DEFAULT_PROXY_CONFIG,
  PROXY_DEFAULT_KEY_ID,
  type AccountStoreData,
  type DataBackupSummary,
  type KeyGatewayData,
  type ProxyApiKey
} from '../shared/types'

const FORMAT = 'kiro-manager-lite-data'
/** 当前写出的结构版本；读到更大的版本仍按已知字段导入，并在摘要里提示 */
const SCHEMA_VERSION = 1

/** 辅助库的 electron-store 名字；和各模块里 new Store({ name }) 保持一致 */
const USAGE_HISTORY_STORE = 'kiro-usage-history'
const GATEWAY_HISTORY_STORE = 'kiro-gateway-history'
/** 初始化时一并清掉的辅助库（含反代请求日志，它不导出） */
const AUX_STORES = [USAGE_HISTORY_STORE, GATEWAY_HISTORY_STORE, 'kiro-proxy-logs', 'kiro-proxy-usage'] as const

type Json = Record<string, unknown>

interface DataSections {
  accounts?: AccountStoreData
  apiKeys?: Pick<KeyGatewayData, 'keys' | 'groups'>
  accountUsageHistory?: Json
  apiKeyUsageHistory?: { totals?: Json; points?: Json }
  proxyApiKeys?: {
    /** 默认 Key 存在反代配置里，不在列表中，单独带出来 */
    defaultKey?: { key: string; name?: string; creditLimit?: number } | null
    keys?: ProxyApiKey[]
  }
}

export interface DataFile {
  format: typeof FORMAT
  schemaVersion: number
  /** 导出时的应用版本 */
  appVersion: string
  /** 导出时间，毫秒时间戳 */
  exportedAt: number
  /** 同一时间的可读形式（本地时区的 ISO），方便直接打开文件看 */
  exportedAtText: string
  platform: string
  sections: DataSections
  /** 留给以后的附加信息，读取时不依赖它 */
  [extra: string]: unknown
}

/** 导入前给用户看的摘要；文件路径由调用方补上 */
export type BackupSummary = Omit<DataBackupSummary, 'file'>

/**
 * 辅助库按名字新开一个实例读写：各模块自己的实例是私有的，
 * electron-store 同名同目录就是同一个文件，多开实例只是多一个读写入口。
 */
function auxStore(name: string): Store<Json> {
  return new Store<Json>({ name })
}

function isObject(value: unknown): value is Json {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function localIso(at: number): string {
  const d = new Date(at)
  const offset = -d.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const pad = (n: number): string => String(Math.floor(Math.abs(n))).padStart(2, '0')
  const local = new Date(at + offset * 60_000).toISOString().slice(0, 19)
  return `${local}${sign}${pad(offset / 60)}:${pad(offset % 60)}`
}

/** 生成导出内容（格式化的 JSON 文本）。先把各模块内存里没落盘的数据刷下去，导出的才是最新的 */
export function buildBackup(): string {
  flushUsageHistory()
  flushGatewayHistory()
  flushProxyData()
  const at = Date.now()
  const keyData = getKeyData()
  const proxyConfig = getProxyConfig()
  const defaultKey = proxyConfig.apiKey.trim()
  const gateway = auxStore(GATEWAY_HISTORY_STORE)
  const file: DataFile = {
    format: FORMAT,
    schemaVersion: SCHEMA_VERSION,
    appVersion: app.getVersion(),
    exportedAt: at,
    exportedAtText: localIso(at),
    platform: process.platform,
    sections: {
      accounts: getAccountData(),
      apiKeys: { keys: keyData.keys, groups: keyData.groups ?? [] },
      accountUsageHistory: (auxStore(USAGE_HISTORY_STORE).get('history') as Json) ?? {},
      apiKeyUsageHistory: {
        totals: (gateway.get('totals') as Json) ?? {},
        points: (gateway.get('points') as Json) ?? {}
      },
      proxyApiKeys: {
        defaultKey: defaultKey
          ? { key: defaultKey, name: proxyConfig.defaultKeyName, creditLimit: proxyConfig.defaultKeyCreditLimit }
          : null,
        keys: getProxyApiKeys()
      }
    }
  }
  return `${JSON.stringify(file, null, 2)}\n`
}

/**
 * 旧版本结构转换成当前结构。现在只有 v1；以后改了不兼容的结构，在这里按版本逐级转换，
 * 例如 if (file.schemaVersion < 2) { 把 v1 的写法改成 v2 }。
 */
function migrate(file: DataFile): DataFile {
  return file
}

function invalid(section: string): never {
  // 只报告分区，不能把出错的记录（可能包含凭证）带进日志或提示。
  throw new Error(`Invalid backup data in ${section}.`)
}

const nonempty = (value: unknown): value is string => typeof value === 'string' && !!value.trim()
const validId = (value: unknown): value is string => nonempty(value) && !Object.hasOwn(Object.prototype, value)
const optionalString = (value: unknown): boolean => value === undefined || typeof value === 'string'
const optionalNumber = (value: unknown): boolean => value === undefined || Number.isFinite(value)

function validateRows(section: string, rows: unknown, check: (row: Json) => boolean): void {
  if (!Array.isArray(rows)) invalid(section)
  const ids = new Set<string>()
  for (const row of rows) {
    if (!isObject(row) || !validId(row.id) || ids.has(row.id) || !check(row)) invalid(section)
    ids.add(row.id)
  }
}

function validMembership(row: Json): boolean {
  return optionalString(row.groupId) &&
    (row.groupIds === undefined || (Array.isArray(row.groupIds) && row.groupIds.every(validId)))
}

function validateGroups(section: string, groups: unknown): void {
  if (groups === undefined) return // 老备份没有分组
  validateRows(section, groups, (row) => nonempty(row.name) && optionalNumber(row.order))
}

function validateHistory(section: string, value: unknown, fields: string[]): void {
  if (!isObject(value)) invalid(section)
  for (const [id, rows] of Object.entries(value)) {
    if (!validId(id) || !Array.isArray(rows)) invalid(section)
    for (const row of rows) {
      if (!isObject(row) || !Number.isFinite(row.at) || !fields.every((field) => Number.isFinite(row[field]))) {
        invalid(section)
      }
    }
  }
}

/** 先校验全部已知分区，再允许预览或写入。允许旧版缺省字段和新版本额外字段。 */
function validateSections(s: DataSections): void {
  if (s.accounts !== undefined) {
    if (!isObject(s.accounts) || (s.accounts.activeAccountId != null && !validId(s.accounts.activeAccountId))) {
      invalid('accounts')
    }
    validateRows('accounts', s.accounts.accounts, (row) =>
      validMembership(row) && optionalString(row.email) && isObject(row.credentials) &&
      nonempty(row.credentials.refreshToken) && optionalString(row.credentials.accessToken) &&
      (row.subscription === undefined || (isObject(row.subscription) && optionalString(row.subscription.title))) &&
      (row.usage === undefined || (isObject(row.usage) && optionalNumber(row.usage.current) &&
        optionalNumber(row.usage.limit) && optionalNumber(row.usage.percentUsed))) &&
      (row.idp === undefined || (typeof row.idp === 'string' && ['BuilderId', 'Github', 'Google', 'Enterprise'].includes(row.idp))) &&
      (row.status === undefined || (typeof row.status === 'string' && ['active', 'expired', 'error', 'banned', 'unknown'].includes(row.status)))
    )
    validateGroups('accounts.groups', s.accounts.groups)
  }
  if (s.apiKeys !== undefined) {
    if (!isObject(s.apiKeys)) invalid('apiKeys')
    validateRows('apiKeys', s.apiKeys.keys, (row) => nonempty(row.key) && optionalString(row.region) && validMembership(row))
    validateGroups('apiKeys.groups', s.apiKeys.groups)
  }
  if (s.proxyApiKeys !== undefined) {
    if (!isObject(s.proxyApiKeys)) invalid('proxyApiKeys')
    const { defaultKey, keys } = s.proxyApiKeys
    const validKey = (row: Json): boolean => nonempty(row.key) && optionalString(row.name) &&
      optionalNumber(row.creditLimit) && (row.enabled === undefined || typeof row.enabled === 'boolean')
    if (defaultKey != null && (!isObject(defaultKey) || !validKey(defaultKey))) invalid('proxyApiKeys.defaultKey')
    if (keys !== undefined) {
      validateRows('proxyApiKeys.keys', keys, (row) => row.id !== PROXY_DEFAULT_KEY_ID && validKey(row))
    }
  }
  if (s.accountUsageHistory !== undefined) {
    validateHistory('accountUsageHistory', s.accountUsageHistory, ['current', 'limit', 'delta'])
  }
  if (s.apiKeyUsageHistory !== undefined) {
    if (!isObject(s.apiKeyUsageHistory)) invalid('apiKeyUsageHistory')
    const { points, totals } = s.apiKeyUsageHistory
    if (points !== undefined) validateHistory('apiKeyUsageHistory.points', points, ['requests', 'succeeded', 'credits'])
    if (totals !== undefined) {
      if (!isObject(totals)) invalid('apiKeyUsageHistory.totals')
      for (const [id, row] of Object.entries(totals)) {
        if (!validId(id) || !isObject(row) ||
          !['requests', 'succeeded', 'failed', 'auxRequests', 'auxFailed', 'rpm', 'metered'].every((key) => optionalNumber(row[key]))) {
          invalid('apiKeyUsageHistory.totals')
        }
      }
    }
  }
}

/** 解析并校验；不是本应用导出的文件一律拒绝 */
export function parseBackup(text: string): DataFile {
  let parsed: unknown
  try {
    // 去掉 BOM：用 Windows 记事本另存过的文件开头会带一个
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('无法读取该文件：不是有效的 JSON，或文件已损坏')
  }
  if (!isObject(parsed) || parsed.format !== FORMAT || !isObject(parsed.sections)) {
    throw new Error('该文件不是 Kiro Manager Lite 导出的数据文件')
  }
  const version = typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 1
  const file = migrate({ ...(parsed as DataFile), schemaVersion: version })
  validateSections(file.sections)
  return file
}

function arrayLength(value: unknown): number {
  return Array.isArray(value) ? value.length : 0
}

export function summarizeBackup(file: DataFile): BackupSummary {
  const s = file.sections
  const proxyKeys = arrayLength(s.proxyApiKeys?.keys) + (s.proxyApiKeys?.defaultKey?.key ? 1 : 0)
  return {
    exportedAt: typeof file.exportedAt === 'number' ? file.exportedAt : 0,
    appVersion: typeof file.appVersion === 'string' ? file.appVersion : '',
    newerSchema: file.schemaVersion > SCHEMA_VERSION,
    accounts: isObject(s.accounts) ? arrayLength(s.accounts.accounts) : null,
    apiKeys: isObject(s.apiKeys) ? arrayLength(s.apiKeys.keys) : null,
    proxyKeys: isObject(s.proxyApiKeys) ? proxyKeys : null,
    usageHistory: isObject(s.accountUsageHistory) || isObject(s.apiKeyUsageHistory)
  }
}

interface BackupWrite {
  commit(): void
  rollback(): void
}

function stageHistory(name: string, patch: Json): BackupWrite {
  const target = auxStore(name)
  const before = target.store
  return {
    commit: () => target.set(patch),
    rollback: () => { target.store = before }
  }
}

/** 反代用量不随备份导出。保留同一串密钥的本机用量，避免新密钥继承旧默认项的额度消耗。 */
function stageProxyKeys(section: NonNullable<DataSections['proxyApiKeys']>, data: ImportedStoreData): BackupWrite {
  const config = getProxyConfig()
  const keys = getProxyApiKeys()
  const def = section.defaultKey
  if (def !== undefined) {
    data.proxyConfig = {
      ...config,
      apiKey: def?.key.trim() ?? '',
      defaultKeyName: def?.name ?? DEFAULT_PROXY_CONFIG.defaultKeyName,
      defaultKeyCreditLimit: def?.creditLimit ?? DEFAULT_PROXY_CONFIG.defaultKeyCreditLimit
    }
  }
  if (section.keys !== undefined) data.proxyApiKeys = section.keys

  const before = keyUsage()
  const bySecret = new Map(keys.map(({ id, key }) => [key, before[id]]))
  if (config.apiKey.trim()) bySecret.set(config.apiKey.trim(), before[PROXY_DEFAULT_KEY_ID])
  const next: typeof before = {}
  function retain(id: string, key: string): void {
    const usage = bySecret.get(key)
    if (usage) next[id] = { ...usage, keyId: id }
  }
  retain(PROXY_DEFAULT_KEY_ID, (data.proxyConfig ?? config).apiKey.trim())
  for (const { id, key } of section.keys ?? keys) retain(id, key)
  return { commit: () => replaceKeyUsage(next), rollback: () => replaceKeyUsage(before) }
}

/**
 * 所有分区先校验，再同步提交。辅助库先写，主库在最后一次提交，失败则逆序恢复辅助库。
 * 成功后立即重启，避免内存里的旧历史覆盖导入的数据。
 */
export function applyBackup(file: DataFile): void {
  const s = file.sections
  validateSections(s)
  // 未导入的历史也要保存最后一批待写记录，app.exit 不会调用 will-quit。
  flushUsageHistory()
  flushGatewayHistory()
  const data: ImportedStoreData = {}
  const writes: BackupWrite[] = []
  if (s.accounts) {
    const current = getAccountData()
    data.accountData = {
      ...current,
      ...s.accounts,
      version: current.version,
      activeAccountId: s.accounts.activeAccountId ?? null,
      accounts: s.accounts.accounts.map((row) => ({
        ...row,
        email: row.email ?? '',
        idp: row.idp ?? 'BuilderId',
        status: row.status ?? 'unknown',
        subscription: row.subscription ?? { type: 'Free' },
        usage: row.usage ?? { current: 0, limit: 0, percentUsed: 0, lastUpdated: 0 }
      })),
      groups: s.accounts.groups ?? []
    }
  }
  if (s.apiKeys) {
    // 保留本机端口与 IDE 端点原值，当前 Key 不在新列表中时清空。
    const current = getKeyData()
    data.keyData = {
      ...current,
      keys: s.apiKeys.keys,
      groups: s.apiKeys.groups ?? [],
      activeKeyId: s.apiKeys.keys.some((entry) => entry.id === current.activeKeyId) ? current.activeKeyId : null
    }
  }
  if (s.accountUsageHistory) {
    writes.push(stageHistory(USAGE_HISTORY_STORE, { history: s.accountUsageHistory }))
  }
  if (s.apiKeyUsageHistory) {
    const { totals, points } = s.apiKeyUsageHistory
    if (totals || points) writes.push(stageHistory(GATEWAY_HISTORY_STORE, {
      ...(totals && { totals }), ...(points && { points })
    }))
  }
  if (s.proxyApiKeys && (s.proxyApiKeys.defaultKey !== undefined || s.proxyApiKeys.keys !== undefined)) {
    writes.push(stageProxyKeys(s.proxyApiKeys, data))
  }

  const committed: BackupWrite[] = []
  try {
    for (const write of writes) {
      write.commit()
      committed.push(write)
    }
    commitImportedData(data)
  } catch (error) {
    const failures: unknown[] = []
    for (const write of committed.reverse()) {
      try { write.rollback() } catch (failure) { failures.push(failure) }
    }
    if (failures.length) {
      throw new AggregateError([error, ...failures], 'Import failed and some previous history could not be restored.')
    }
    throw error
  }
}

/**
 * 全部数据回到初始状态（同样要紧接着重启）：主库、辅助库、备份目录、内置浏览器登录缓存。
 * 系统日志由调用方先用 clearLogs 清掉；还原外部配置（机器码、Kiro IDE 端点、权限、桌面 agent）也由调用方先做，
 * 这里只管本应用自己的数据。
 */
export function wipeLocalData(): void {
  resetStoreData()
  for (const name of AUX_STORES) auxStore(name).clear()
  // 任务日志在内存里有缓存，走模块自己的清空，退出时的落盘才不会把旧日志写回去
  clearRefreshTaskLogs()
  const userData = app.getPath('userData')
  for (const dir of [getBackupDir(), path.join(userData, 'login-browser')]) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  }
  // 升级到 electron-store 12 时留下的主库副本（见 store.backupBeforeStoreFormatChange），
  // 里面也是账号凭证，清除全部数据时必须一起删掉
  const legacyCopy = path.join(userData, `${PRE_UPGRADE_STORE_COPY}.json`)
  if (existsSync(legacyCopy)) rmSync(legacyCopy, { force: true })
}

/** 渲染层自己的小状态（定时任务上次执行时间、更新检查缓存等）也一并清掉 */
export async function clearRendererStorage(): Promise<void> {
  await session.defaultSession.clearStorageData({ storages: ['localstorage'] })
}
