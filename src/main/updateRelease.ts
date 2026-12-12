import { APP_ASSET_PREFIX, APP_REPOSITORY_URL } from '../shared/appIdentity'
import type { UpdateAsset } from '../shared/types'

export interface GithubAsset { name?: string; size?: number; browser_download_url?: string; digest?: string | null }
export interface GithubRelease {
  tag_name?: string; name?: string; body?: string; published_at?: string
  draft?: boolean; prerelease?: boolean; assets?: GithubAsset[]
}

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/
export function normalizeVersion(raw: string): string {
  const value = raw.trim().replace(/^v/i, '')
  return semver.test(value) ? value : ''
}
export function compareVersions(a: string, b: string): number {
  const left = semver.exec(normalizeVersion(a)), right = semver.exec(normalizeVersion(b))
  if (!left || !right) throw new Error('Invalid release version.')
  for (let index = 1; index <= 3; index++) {
    const l = BigInt(left[index]), r = BigInt(right[index])
    if (l !== r) return l > r ? 1 : -1
  }
  if (left[4] === right[4]) return 0
  if (!left[4]) return 1
  if (!right[4]) return -1
  const l = left[4].split('.'), r = right[4].split('.')
  for (let index = 0; index < Math.max(l.length, r.length); index++) {
    if (l[index] === r[index]) continue
    if (l[index] === undefined) return -1
    if (r[index] === undefined) return 1
    const ln = /^\d+$/.test(l[index]), rn = /^\d+$/.test(r[index])
    if (ln && rn) return BigInt(l[index]) > BigInt(r[index]) ? 1 : -1
    if (ln !== rn) return ln ? -1 : 1
    return l[index] > r[index] ? 1 : -1
  }
  return 0
}

export function pickUpdateAsset(release: GithubRelease, latest: string,
  platform: NodeJS.Platform = process.platform, arch: string = process.arch): UpdateAsset | undefined {
  if (release.draft || release.prerelease || !latest || normalizeVersion(release.tag_name ?? '') !== latest) return undefined
  const suffix = platform === 'darwin' && ['arm64', 'x64'].includes(arch) ? `-mac-${arch}.pkg`
    : platform === 'win32' && arch === 'x64' ? '-win-x64-setup.exe'
      : platform === 'linux' && arch === 'x64' ? '-linux-x86_64.AppImage' : undefined
  if (!suffix) return undefined
  const expected = `${APP_ASSET_PREFIX}-${latest}${suffix}`
  const matches = release.assets?.filter(asset => asset.name === expected) ?? []
  if (matches.length !== 1) return undefined
  const asset = matches[0]
  const hash = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? '')?.[1]
  if (!asset.browser_download_url || !hash || !Number.isSafeInteger(asset.size) || asset.size! <= 0) return undefined
  try {
    const url = new URL(asset.browser_download_url)
    const expectedUrl = `${APP_REPOSITORY_URL}/releases/download/${encodeURIComponent(release.tag_name!)}/${encodeURIComponent(expected)}`
    if (url.href !== expectedUrl || url.search || url.hash) return undefined
  } catch { return undefined }
  return { name: expected, url: asset.browser_download_url, size: asset.size!, sha256: hash.toLowerCase() }
}
