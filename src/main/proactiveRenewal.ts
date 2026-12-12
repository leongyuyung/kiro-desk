// IDE 主动续期（Proactive Token Renewal）
//
// 设计要点：
//  - 仅对「当前 IDE 激活账号」维护一个 timer（最多 1 个 in-flight timer，开销极小）
//  - 在 token 剩余 LEAD_MS（15 分钟）时抢先 refresh + 写盘，早于 Kiro IDE 自身的
//    ~10 分钟阈值，让 IDE 永远拿到剩余时间充足的 token，IDE 内部 refresh loop 不会
//    被触发，彻底消除 IDE 与账号管理器同时 refresh 撞车导致 refreshToken 作废的可能。
//  - schedule 之前总是 clear，确保 timer 不会泄漏（切号 / 关闭功能 / 登出都会 clear）
//  - 续期成功后基于新 token 的 expiresAt 自动调度下一次
//  - 续期若未能写入 IDE（账号已非当前激活账号）或失败，则停止调度，交给 IDE 自身兜底
import { createHash } from 'crypto'
import type { BrowserWindow } from 'electron'
import { isTrashed } from '../shared/itemGroups'
import type {
  Account,
  AccountCredentials,
  AccountStoreData,
  ProactiveRenewalPayload,
  RefreshTokenResult
} from '../shared/types'
import { refreshAccountToken } from './accountService'
import { getAccountData, getSettings, setAccountData, viewAccountData } from './store'
import { sendToRenderer } from './utils'

/** token 剩余多久时触发续期，15 分钟 > Kiro IDE 的 ~10 分钟阈值，确保抢先 */
const LEAD_MS = 15 * 60 * 1000

let timer: NodeJS.Timeout | null = null
let getWindow: () => BrowserWindow | null = () => null
// 即使 timer 已触发，切号、删除、登出仍需使在途任务的下一次调度失效。
let scheduleRevision = 0

export function initProactiveRenewal(windowGetter: () => BrowserWindow | null): void {
  getWindow = windowGetter
}

export function clearProactiveRenewal(reason?: string): void {
  scheduleRevision++
  if (timer) {
    clearTimeout(timer)
    timer = null
    if (reason) console.log(`[ProactiveRenewal] Timer cleared: ${reason}`)
  }
}

/**
 * 在 token 剩余 LEAD_MS 时触发续期。
 * 调用方需传入准确的 expiresAtMs（来自 OIDC 真实 expiresIn 或账号 credentials.expiresAt）。
 */
export function scheduleProactiveRenewal(
  accountId: string,
  expiresAtMs: number,
  lifetimeSeconds?: number
): void {
  clearProactiveRenewal()
  if (!getSettings().proactiveRenewalEnabled) return
  if (!accountId || !Number.isFinite(new Date(expiresAtMs).getTime()) || expiresAtMs <= 0) return

  // 启动时已临期应立即续期。刚换回的短效令牌则最多提前其寿命的一半，
  // 否则上游若始终只给 15 分钟有效期，会不断以零延时轮换。
  if (lifetimeSeconds !== undefined && (!Number.isFinite(lifetimeSeconds) || lifetimeSeconds <= 0)) return
  const lead = lifetimeSeconds === undefined ? LEAD_MS : Math.min(LEAD_MS, lifetimeSeconds * 500)
  const delay = Math.max(expiresAtMs - Date.now() - lead, lifetimeSeconds === undefined ? 0 : 1000)
  console.log(
    `[ProactiveRenewal] Scheduled in ${Math.round(delay / 1000)}s for account ${accountId} ` +
      `(token expiresAt ${new Date(expiresAtMs).toISOString()})`
  )
  timer = setTimeout(() => {
    timer = null
    void runProactiveRenewal(accountId)
  }, delay)
}

/** 启动时或开启功能时，按当前激活账号自动调度 */
export function scheduleForActiveAccount(): void {
  clearProactiveRenewal()
  if (!getSettings().proactiveRenewalEnabled) return
  const data = getAccountData()
  const activeId = data.activeAccountId
  if (!activeId) {
    console.log('[ProactiveRenewal] No active account recorded, will schedule after next switch')
    return
  }
  const account = data.accounts.find((a) => a.id === activeId)
  if (!account || isTrashed(account)) return
  /*
   * credentials 也要可选链：只带邮箱与 refreshToken 导入的账号（最短可回导格式）
   * 这一层可能就是空的，少了问号这里会抛 TypeError。
   * 它跑在 app ready 的启动链里，一抛后面的自动备份与托盘初始化就全被跳过了。
   */
  const expiresAt = account?.credentials?.expiresAt
  if (typeof expiresAt === 'number' && expiresAt > 0) {
    scheduleProactiveRenewal(activeId, expiresAt)
  } else {
    console.log('[ProactiveRenewal] Active account has no valid expiresAt, skip until next refresh')
  }
}

type TokenPair = Pick<AccountCredentials, 'accessToken' | 'refreshToken'>

function fingerprint(pair: TokenPair): string {
  return createHash('sha256').update(JSON.stringify([pair.accessToken, pair.refreshToken])).digest('hex')
}

// 主进程轮换后、界面收到并确认新凭证前，可能仍有旧整表保存排队。只记这段时间
// 实际被替换过的凭证指纹，不按过期时间猜新旧，也不在内存里留存旧令牌。
interface Rotation {
  createdAt: number
  previous: Set<string>
  latest: string
  deactivate: boolean
}

const pending = new Map<string, Rotation>()
// 保存确认后不再拦截界面的凭证编辑。最近确认的一轮只用于识别仍在途的用量 401，
// 下一次确认会替换掉它，删除账号时一起清理。
const acknowledged = new Map<string, Rotation>()

export function forgetBackgroundRefreshes(ids: string[]): void {
  for (const id of ids) {
    pending.delete(id)
    acknowledged.delete(id)
  }
}

/** 只在渲染进程整表保存时合并，备份恢复、用户显式替换的凭证不受影响。 */
export function mergeBackgroundRefreshes(data: AccountStoreData): AccountStoreData {
  if (!pending.size) return data
  const latest = new Map(viewAccountData().accounts.map((a) => [a.id, a]))
  const incoming = new Map(data.accounts.map((a) => [a.id, a]))
  for (const [id, rotation] of pending) {
    const current = latest.get(id)
    const account = incoming.get(id)
    if (
      !current?.credentials || !account?.credentials ||
      current.createdAt !== rotation.createdAt || account.createdAt !== rotation.createdAt ||
      fingerprint(current.credentials) !== rotation.latest
    ) {
      forgetBackgroundRefreshes([id])
      continue
    }
    const incomingToken = fingerprint(account.credentials)
    if (incomingToken === rotation.latest) {
      acknowledged.set(id, rotation)
      pending.delete(id)
      continue
    }
    if (!rotation.previous.has(incomingToken)) {
      forgetBackgroundRefreshes([id])
      continue
    }
    const { accessToken, refreshToken, expiresAt } = current.credentials
    account.credentials = { ...account.credentials, accessToken, refreshToken, expiresAt }
    if (rotation.deactivate && data.activeAccountId === id) {
      account.isActive = false
      data.activeAccountId = null
    }
  }
  return data
}

/** 代理及 IDE 共用。任何等待之后都从最新快照提交，不能写回刷新前的整行或整表。 */
export async function refreshBackgroundAccount(
  account: Account,
  source: 'proxy' | 'proactive' | 'usage'
): Promise<Account | undefined> {
  const revision = scheduleRevision
  const result = await refreshAccountToken(account)
  const data = getAccountData()
  const current = data.accounts.find((a) => a.id === account.id)
  if (!current?.credentials || current.createdAt !== account.createdAt) return undefined

  const before = fingerprint(account.credentials)
  const after = fingerprint(result)
  const live = fingerprint(current.credentials)
  // 代理与续期可能共用同一个刷新结果。其他凭证变化说明该行已被替换。
  if (live !== before && live !== after) return undefined
  const deactivate =
    source === 'proactive' &&
    !result.syncedToIde &&
    revision === scheduleRevision &&
    data.activeAccountId === account.id
  if (live === before || deactivate) {
    const expiresAt =
      live === before ? Date.now() + result.expiresIn * 1000 : current.credentials.expiresAt
    const { accessToken, refreshToken, expiresIn, syncedToIde } = result
    current.credentials = { ...current.credentials, accessToken, refreshToken, expiresAt }
    if (
      current.status === account.status &&
      current.lastError === account.lastError &&
      current.status !== 'banned'
    ) {
      current.status = 'active'
      current.lastError = undefined
    }
    if (deactivate) {
      current.isActive = false
      data.activeAccountId = null
    }

    const prior = pending.get(account.id)
    const previous = prior?.createdAt === current.createdAt && prior.latest === live
      ? prior.previous
      : new Set<string>()
    previous.add(before)
    previous.delete(after)
    if (previous.size) {
      pending.set(account.id, { createdAt: current.createdAt, previous, latest: after, deactivate })
    }
    await setAccountData(data)
    const payload: ProactiveRenewalPayload = {
      accountId: account.id,
      accessToken,
      refreshToken,
      expiresAt,
      expiresIn,
      syncedToIde,
      deactivate,
      previous: {
        accessToken: account.credentials.accessToken,
        refreshToken: account.credentials.refreshToken
      }
    }
    sendToRenderer(getWindow(), 'proactive-renewal:done', payload)
  }

  // 切号、退出、删除、关闭续期都可能在请求期间发生。旧任务不得取消新账号的计时器。
  if (
    result.syncedToIde &&
    revision === scheduleRevision &&
    !isTrashed(current) &&
    viewAccountData().activeAccountId === account.id
  ) {
    scheduleProactiveRenewal(account.id, current.credentials.expiresAt, result.expiresIn)
  }
  return current
}

/** 401 返回时代理可能已完成轮换。只复用本进程确认已换出的凭证，避免误取替换后的账号。 */
export async function refreshUsageCredentials(
  account: Account
): Promise<Pick<RefreshTokenResult, 'accessToken' | 'refreshToken' | 'expiresIn'>> {
  const current = viewAccountData().accounts.find((a) => a.id === account.id)
  if (!current?.credentials || current.createdAt !== account.createdAt) {
    throw new Error('The account was deleted or its credentials were replaced.')
  }
  const rotation = pending.get(account.id)
  const confirmed = acknowledged.get(account.id)
  const latest = fingerprint(current.credentials)
  const original = fingerprint(account.credentials)
  const awaitingSave = rotation?.createdAt === account.createdAt && rotation.latest === latest
  const rotated =
    (awaitingSave && rotation.previous.has(original)) ||
    (confirmed?.createdAt === account.createdAt &&
      confirmed.previous.has(original) &&
      (confirmed.latest === latest || (awaitingSave && rotation.previous.has(confirmed.latest))))
  if (!rotated && latest !== original) throw new Error('The account credentials were replaced.')
  const updated = rotated ? current : await refreshBackgroundAccount(account, 'usage')
  if (!updated) throw new Error('The account was deleted or its credentials were replaced.')
  const { accessToken, refreshToken, expiresAt } = updated.credentials
  return { accessToken, refreshToken, expiresIn: Math.max(0, (expiresAt - Date.now()) / 1000) }
}

async function runProactiveRenewal(accountId: string): Promise<void> {
  if (!getSettings().proactiveRenewalEnabled) return
  const data = viewAccountData()
  const account = data.accounts.find((a) => a.id === accountId)
  if (data.activeAccountId !== accountId || !account?.credentials?.refreshToken || isTrashed(account)) return

  try {
    await refreshBackgroundAccount(account, 'proactive')
  } catch (e) {
    console.warn('[ProactiveRenewal] Refresh failed, IDE will fall back:', e)
  }
}
