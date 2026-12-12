// 检查更新：读 GitHub Releases 的最新版本号做对比，并带出当前平台的安装包信息。
// 下载、校验与安装在 updateInstaller.ts。
import { app } from 'electron'
import { httpRequest } from './net'
import { sleep } from './utils'
import { errorMessage } from '../shared/errors'
import type { UpdateAsset, UpdateCheckResult } from '../shared/types'
import { APP_REPOSITORY, APP_RELEASES_URL, APP_REPOSITORY_URL } from '../shared/appIdentity'
import { compareVersions, normalizeVersion, pickUpdateAsset, type GithubRelease } from './updateRelease'

const REPO = APP_REPOSITORY
const LATEST_API = `https://api.github.com/repos/${REPO}/releases/latest`
const LATEST_PAGE = `https://github.com/${REPO}/releases/latest`
/** 「前往更新」统一落到 Releases 列表页，方便用户自己挑平台安装包与历史版本 */
const RELEASES_PAGE = APP_RELEASES_URL

/** 最近一次经 API 拿到的结果，下载时直接用它的安装包信息，不必再查一次 */
let lastApiResult: UpdateCheckResult | null = null

class UpdateSourceError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    /** false 表示结果是确定性的，不应再尝试页面兜底。 */
    readonly allowFallback = true
  ) {
    super(message)
    this.name = 'UpdateSourceError'
  }
}

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504])
const API_ATTEMPTS = 2
let inFlight: Promise<UpdateCheckResult> | null = null

function resultOf(
  current: string,
  latest: string,
  release?: GithubRelease
): UpdateCheckResult {
  return {
    current,
    latest,
    hasUpdate: compareVersions(latest, current) > 0,
    releaseUrl: RELEASES_PAGE,
    name: release?.name || release?.tag_name || latest,
    notes: (release?.body || '').trim(),
    publishedAt: release?.published_at || ''
  }
}

function nestedErrorCode(error: unknown): string {
  let current = error
  const visited = new Set<unknown>()
  while (current && typeof current === 'object' && !visited.has(current)) {
    visited.add(current)
    const item = current as { code?: unknown; cause?: unknown }
    if (typeof item.code === 'string' && item.code) return item.code
    current = item.cause
  }
  return ''
}

function isRetryableTransport(error: unknown): boolean {
  const text = `${errorMessage(error)} ${nestedErrorCode(error)}`
  return /fetch failed|abort|timeout|timed out|ECONN|ENOTFOUND|EAI_AGAIN|socket|network|TLS|UND_ERR/i.test(text)
}

function friendlyNetworkError(error: unknown): Error {
  const code = nestedErrorCode(error)
  const raw = errorMessage(error)
  if (/abort|timeout|timed out|UND_ERR_CONNECT_TIMEOUT/i.test(`${raw} ${code}`)) {
    return new Error('The GitHub connection timed out. Check your network or proxy and try again.')
  }
  if (isRetryableTransport(error)) {
    return new Error(`Could not connect to GitHub. Check your network or proxy.${code ? `（${code}）` : ''}`)
  }
  return new Error(raw || 'Could not check for updates. Try again later.')
}

async function checkViaApi(current: string): Promise<UpdateCheckResult> {
  const res = await httpRequest(LATEST_API, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      // GitHub API 拒绝没有 UA 的请求
      'User-Agent': `kiro-desk/${current}`
    },
    timeoutMs: 10_000
  })

  if (!res.ok) {
    if (res.status === 404) {
      throw new UpdateSourceError('No releases have been published yet.', false, false)
    }
    if (res.status === 403) {
      throw new UpdateSourceError('GitHub API rate limit reached. Try again later.', false)
    }
    throw new UpdateSourceError(
      `GitHub API returned ${res.status}`,
      RETRYABLE_STATUS.has(res.status)
    )
  }

  const release = await res.json<GithubRelease>()
  if (release.draft || release.prerelease) throw new UpdateSourceError('No stable release is available yet.', false, false)
  const latest = normalizeVersion(release.tag_name || '')
  if (!latest) throw new UpdateSourceError('GitHub returned an invalid release version.', false)
  const result = { ...resultOf(current, latest, release), asset: pickUpdateAsset(release, latest) }
  lastApiResult = result
  return result
}

/**
 * 应用内更新要用的安装包信息。
 *
 * 界面可能直接用了本地缓存的检查结果（6 小时内不重复请求），主进程这次运行里没查过，
 * 这时补查一次 API。只认 API 的结果：Releases 页面兜底拿不到附件与校验值。
 */
export async function resolveUpdateAsset(version: string): Promise<UpdateAsset> {
  let result = lastApiResult?.latest === version ? lastApiResult : null
  if (!result) {
    try {
      result = await checkViaApi(app.getVersion())
    } catch (error) {
      throw friendlyNetworkError(error)
    }
  }
  if (result.latest !== version) {
    throw new Error(`The latest version is now v${result.latest}. Check for updates again.`)
  }
  if (!result.hasUpdate) throw new Error('You are already using the latest version.')
  if (!result.asset) {
    throw new Error('No verified installer is available for this platform. Open GitHub for downloads.')
  }
  return result.asset
}

/**
 * API 不可用时访问 Releases 的 /latest 跳转地址。
 * GitHub 会把它重定向到 /releases/tag/vX.Y.Z，从最终 URL 即可得到版本号，
 * 不需要脆弱地解析整页 HTML，也不消耗 GitHub API 额度。
 */
async function checkViaReleasePage(current: string): Promise<UpdateCheckResult> {
  const res = await httpRequest(LATEST_PAGE, {
    headers: {
      Accept: 'text/html',
      'User-Agent': `kiro-desk/${current}`
    },
    timeoutMs: 12_000
  })
  if (!res.ok) {
    if (res.status === 404) throw new Error('No releases have been published yet.')
    throw new Error(`GitHub Releases returned ${res.status}`)
  }

  let tag = ''
  try {
    const page = new URL(res.url)
    if (!page.href.startsWith(`${APP_REPOSITORY_URL}/releases/tag/`)) throw new Error('Unexpected release redirect.')
    const match = page.pathname.match(/\/releases\/tag\/([^/]+)/)
    tag = match ? decodeURIComponent(match[1]) : ''
  } catch {
    // URL 异常统一落到下面的可读错误。
  }
  const latest = normalizeVersion(tag)
  if (!latest) throw new Error('Could not identify the latest release version.')
  return resultOf(current, latest, { tag_name: tag })
}

async function runCheck(): Promise<UpdateCheckResult> {
  const current = app.getVersion()
  let apiError: unknown

  for (let attempt = 1; attempt <= API_ATTEMPTS; attempt++) {
    try {
      return await checkViaApi(current)
    } catch (error) {
      apiError = error
      if (error instanceof UpdateSourceError && !error.allowFallback) throw error
      const retryable = error instanceof UpdateSourceError
        ? error.retryable
        : isRetryableTransport(error)
      console.warn(
        `[Updater] GitHub API 第 ${attempt}/${API_ATTEMPTS} 次失败：` +
          `${errorMessage(error)}${nestedErrorCode(error) ? ` (${nestedErrorCode(error)})` : ''}`
      )
      if (!retryable || attempt === API_ATTEMPTS) break
      await sleep(600)
    }
  }

  try {
    console.warn('[Updater] 切换到 GitHub Releases 页面兜底检查')
    return await checkViaReleasePage(current)
  } catch (fallbackError) {
    console.warn(
      `[Updater] Releases 页面兜底失败：${errorMessage(fallbackError)}` +
        `${nestedErrorCode(fallbackError) ? ` (${nestedErrorCode(fallbackError)})` : ''}`
    )
    // 两条链路都失败时优先呈现最终网络原因；若页面返回了明确业务错误则原样保留。
    if (isRetryableTransport(fallbackError)) throw friendlyNetworkError(fallbackError)
    if (fallbackError instanceof Error) throw fallbackError
    throw friendlyNetworkError(apiError)
  }
}

/**
 * 拉取 GitHub 最新 Release 并与当前版本比较。
 * 主进程单飞：冷启动、多窗口和手动点击同时触发时只执行一组远端请求。
 */
export function checkForUpdate(): Promise<UpdateCheckResult> {
  if (!inFlight) {
    inFlight = runCheck().finally(() => {
      inFlight = null
    })
  }
  return inFlight
}
