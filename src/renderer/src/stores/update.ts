import { acceptHMRUpdate, defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { APP_RELEASES_URL, APP_REPOSITORY_URL } from '@shared/appIdentity'
import type { UpdateCheckResult, UpdateProgress } from '@shared/types'

const CACHE_KEY = 'kiro-desk:update-check:v2'
const CANCELED_KEY = 'kiro-desk:update-download-canceled:v1'
const CHECK_INTERVAL = 6 * 60 * 60 * 1000

function validResult(value: unknown): value is UpdateCheckResult {
  if (!value || typeof value !== 'object') return false
  const item = value as UpdateCheckResult
  if (typeof item.current !== 'string' || typeof item.latest !== 'string' ||
    !/^\d+\.\d+\.\d+(?:-[\da-z.-]+)?(?:\+[\da-z.-]+)?$/i.test(item.latest) ||
    typeof item.hasUpdate !== 'boolean' || item.releaseUrl !== APP_RELEASES_URL ||
    typeof item.name !== 'string' || typeof item.notes !== 'string' || typeof item.publishedAt !== 'string') return false
  if (!item.asset) return true
  return typeof item.asset.name === 'string' && Number.isSafeInteger(item.asset.size) && item.asset.size > 0 &&
    /^[0-9a-f]{64}$/i.test(item.asset.sha256) &&
    typeof item.asset.url === 'string' && item.asset.url.startsWith(`${APP_REPOSITORY_URL}/releases/download/`)
}
const readCanceled = (): string => { try { return localStorage.getItem(CANCELED_KEY) ?? '' } catch { return '' } }
function rememberCanceled(version: string): void { try { localStorage.setItem(CANCELED_KEY, version) } catch { /* session state still applies */ } }

export const useUpdateStore = defineStore('update', () => {
  const result = ref<UpdateCheckResult | null>(null)
  const checking = ref(false)
  const error = ref('')
  const modalOpen = ref(false)
  const overlayOpen = ref(false)
  const progress = ref<UpdateProgress | null>(null)
  const installing = ref(false)
  const hasUpdate = computed(() => result.value?.hasUpdate === true)
  const phase = computed(() => installing.value ? 'installing' : progress.value?.phase ?? 'idle')
  const busy = computed(() => ['downloading', 'verifying', 'installing'].includes(phase.value))
  const ready = computed(() => hasUpdate.value && phase.value === 'ready' && progress.value?.version === result.value?.latest)
  let initialized = false
  let current = ''
  let checkedAt = 0
  let attemptedAt = 0
  let generation = 0
  let timer: ReturnType<typeof setInterval> | undefined
  let unsubscribe: (() => void) | undefined
  let request: Promise<{ data?: UpdateCheckResult; error?: string }> | undefined
  let downloadRequest: Promise<void> | undefined
  const attempted = new Set<string>()
  let canceledVersion = readCanceled()

  function listen(): void {
    if (unsubscribe) return
    unsubscribe = window.api.onUpdateProgress(next => { progress.value = next })
  }
  async function fetchLatest(): Promise<{ data?: UpdateCheckResult; error?: string }> {
    if (request) return request
    checking.value = true
    error.value = ''
    const activeGeneration = generation
    attemptedAt = Date.now()
    request = (async () => {
      try {
        const response = await window.api.checkUpdate()
        if (activeGeneration !== generation) return { error: 'Update check stopped.' }
        if (!response.success || !validResult(response.data) || (current && response.data.current !== current)) {
          error.value = response.error || 'Could not verify the update response. Try again later.'
          return { error: error.value }
        }
        result.value = response.data
        checkedAt = Date.now()
        try { localStorage.setItem(CACHE_KEY, JSON.stringify({ checkedAt, result: response.data })) } catch { /* optional cache */ }
        return { data: response.data }
      } catch (failure) {
        if (activeGeneration !== generation) return { error: 'Update check stopped.' }
        error.value = failure instanceof Error ? failure.message : 'Could not check for updates.'
        return { error: error.value }
      } finally { if (activeGeneration === generation) { checking.value = false; request = undefined } }
    })()
    return request
  }

  async function startUpdate(background = false): Promise<void> {
    const release = result.value
    if (!release?.hasUpdate || !release.asset || busy.value || downloadRequest) return
    if (ready.value) { if (!background) modalOpen.value = true; return }
    if (!background) { canceledVersion = ''; rememberCanceled(''); modalOpen.value = true }
    listen()
    const version = release.latest
    const activeGeneration = generation
    attempted.add(`${version}:${release.asset.sha256}`)
    progress.value = { phase: 'downloading', version, fileName: release.asset.name,
      received: 0, total: release.asset.size, speed: 0 }
    downloadRequest = (async () => {
      try {
        const response = await window.api.downloadUpdate(version)
        if (activeGeneration !== generation) return
        if (response.success && response.data) progress.value = response.data
        else progress.value = { ...progress.value!, phase: 'error', error: response.error || 'Download failed. Try again.' }
      } catch (failure) {
        if (activeGeneration !== generation) return
        progress.value = { ...progress.value!, phase: 'error', error: failure instanceof Error ? failure.message : 'Download failed.' }
      } finally {
        if (activeGeneration === generation) {
          downloadRequest = undefined
          if (result.value?.latest !== version) void downloadAutomatically()
        }
      }
    })()
    return downloadRequest
  }
  async function downloadAutomatically(): Promise<void> {
    const release = result.value
    if (!release?.hasUpdate || !release.asset || canceledVersion === release.latest ||
      attempted.has(`${release.latest}:${release.asset.sha256}`)) return
    await startUpdate(true)
  }
  async function checkInBackground(): Promise<void> {
    const activeGeneration = generation
    const response = await fetchLatest()
    if (activeGeneration === generation && response.data) void downloadAutomatically()
  }
  const onFocus = (): void => {
    if (Date.now() - checkedAt >= CHECK_INTERVAL && Date.now() - attemptedAt >= 5 * 60 * 1000) void checkInBackground()
  }

  async function initialize(currentVersion: string): Promise<void> {
    if (initialized || !currentVersion) return
    initialized = true
    current = currentVersion
    listen()
    timer = setInterval(() => void checkInBackground(), CHECK_INTERVAL)
    window.addEventListener?.('focus', onFocus)
    let cached = false
    try {
      const saved = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null')
      if (saved && validResult(saved.result) && saved.result.current === current &&
        Number.isFinite(saved.checkedAt) && saved.checkedAt <= Date.now() && Date.now() - saved.checkedAt < CHECK_INTERVAL) {
        result.value = saved.result
        checkedAt = saved.checkedAt
        cached = true
      }
    } catch { /* stale caches are ignored */ }
    if (cached) void downloadAutomatically()
    else await checkInBackground()
  }
  async function checkNow(): Promise<{ data?: UpdateCheckResult; error?: string }> {
    const response = await fetchLatest()
    if (response.data?.hasUpdate) { modalOpen.value = true; void downloadAutomatically() }
    return response
  }
  function showModal(): void { if (hasUpdate.value) modalOpen.value = true }
  function closeModal(): void { if (!installing.value && phase.value !== 'installing') modalOpen.value = false }
  async function cancelUpdate(): Promise<void> {
    if (phase.value === 'installing') return
    canceledVersion = progress.value?.version ?? result.value?.latest ?? ''
    rememberCanceled(canceledVersion)
    try {
      const response = await window.api.cancelUpdate()
      if (response.success && response.data) progress.value = response.data
    } catch { /* preserve the visible download state if IPC fails */ }
  }
  async function installUpdate(): Promise<{ error?: string; quitting?: boolean }> {
    if (!ready.value || !result.value) return { error: 'The latest update has not finished downloading.' }
    if (installing.value) return { error: 'Installation is already being prepared.' }
    installing.value = true
    try {
      const response = await window.api.installUpdate(result.value.latest)
      if (!response.success) return { error: response.error || 'Could not start the installer.' }
      if (response.data?.quitting && progress.value) progress.value = { ...progress.value, phase: 'installing' }
      return { quitting: response.data?.quitting === true }
    } catch (failure) { return { error: failure instanceof Error ? failure.message : 'Could not start the installer.' } }
    finally { installing.value = false }
  }
  function dismissOverlay(): void { overlayOpen.value = false }
  function dispose(): void {
    generation++
    if (timer) clearInterval(timer)
    timer = undefined
    window.removeEventListener?.('focus', onFocus)
    unsubscribe?.()
    unsubscribe = undefined
    initialized = false
    request = undefined
    downloadRequest = undefined
    checking.value = false
  }
  return { result, checking, error, modalOpen, hasUpdate, initialize, checkNow, checkInBackground,
    showModal, closeModal, progress, phase, busy, ready, overlayOpen, startUpdate,
    cancelUpdate, installUpdate, dismissOverlay, dispose }
})
if (import.meta.hot) import.meta.hot.accept(acceptHMRUpdate(useUpdateStore, import.meta.hot))
