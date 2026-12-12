import { app, BrowserWindow } from 'electron'
import { join, resolve } from 'node:path'
import { existsSync, writeFileSync } from 'node:fs'
import { appIconPath, followSystemIcon } from '../../src/main/appIcons'
import { startModelRetryMonitor, stopModelRetryMonitor } from '../../src/main/kiroModelRetry'

// Review the real renderer and IPC in a separate profile. No gateway, protocol,
// account renewal, proxy service, or backup scheduler is started by this harness.
// Model retry recovery follows the shared installation preference, because
// changing the IDE router affects all manager profiles.
const repo = resolve(__dirname, '../..')
const profile = resolve(repo, '../kiro-desk-review-profile')
const firstLaunch = !existsSync(join(profile, 'kiro-account-lite.json'))
app.setName('Kiro Desk Review')
app.setPath('userData', profile)
app.commandLine.appendSwitch('lang', 'en-US')
app.setAppUserModelId('dev.kiro.desk.review')
let window: BrowserWindow | null = null
const ownsReviewProfile = app.requestSingleInstanceLock()
if (!ownsReviewProfile) app.quit()
app.on('second-instance', () => {
  if (window?.isMinimized()) window.restore()
  window?.show()
  window?.focus()
})

if (ownsReviewProfile) app.whenReady().then(async () => {
  console.log('[DeskReview] Electron ready')
  const store = await import('../../src/main/store')
  if (firstLaunch) store.setSettings({
    themeMode: 'dark', componentSize: 'middle', layoutMode: 'side', sidebarCollapsed: false,
    autoRefresh: false, autoRefreshUsage: false, autoRefreshApiKeyUsage: false,
    proactiveRenewalEnabled: false, backupEnabled: false, trayEnabled: false,
    closeAction: 'quit', portalLocale: 'en-US'
  })
  const reviewKeys = store.getKeyData().keys
  // Restore only our synthetic fixture if a manual sync marked it invalid.
  if (!reviewKeys.length || reviewKeys.every(key => key.id === 'review-key' && key.key === 'ksk_review_sample_only_A7F2')) {
    store.setSettings({ autoRefreshApiKeyUsage: false })
    store.saveProxyConfig({
      port: 19832, allowLan: false, requireApiKey: true, apiKey: 'sk-review-local-only',
      accountSource: 'apiKey', autoStart: false
    })
    store.setProxyModels({
      models: [{ modelId: store.getProxyConfig().defaultModel }], fetchedAt: Date.now(),
      accountId: 'review-key', accountEmail: 'Review sample'
    })
    store.setKeyData({
      version: 1, enabled: false, region: 'us-east-1', activeKeyId: null,
      ports: { krs: 19830, cps: 19831 }, keys: [{
        id: 'review-key', key: 'ksk_review_sample_only_A7F2', note: 'Review sample',
        region: 'us-east-1', status: 'normal', createdAt: Date.now(),
        subscription: 'Pro', totalCredits: 11492, usedCredits: 2600,
        usage: { current: 2600, limit: 11492, percentUsed: 2600 / 11492, lastUpdated: Date.now() }
      }]
    })
    // Only this isolated desktop harness seeds history. Keep a manual clear
    // effective on subsequent launches, even when the history store is empty.
    const marker = join(profile, '.gateway-sample-v1')
    if (!existsSync(marker) && app.getPath('userData') === profile) {
      const history = await import('../../src/main/gatewayHistory')
      const id = 'review-key'
      const totals = history.getTotals(id)
      if (!history.getPoints(id).length && !totals.requests && !totals.auxRequests && !totals.metered) {
        const now = Date.now()
        for (let i = 1; i <= 36; i++) {
          const requests = 7 + Math.round(4 * Math.sin(i / 3)) + i % 5
          const succeeded = requests - (i % 8 === 0 ? 2 : i % 5 === 0 ? 1 : 0)
          const credits = succeeded * (12 + (i * 7) % 15) / 100
          const at = now - (37 - i) * 60000
          history.addPoint(id, { requests, succeeded, credits }, at)
          totals.requests += requests
          totals.succeeded += succeeded
          totals.failed += requests - succeeded
          totals.metered += credits
          totals.lastRequestAt = at
        }
        history.setTotals(id, totals)
        history.flushGatewayHistory()
      }
      writeFileSync(marker, 'Synthetic gateway history initialized.\n')
    }
  }
  const { registerIpc } = await import('../../src/main/ipc')
  console.log('[DeskReview] IPC module loaded')
  registerIpc(() => window)
  startModelRetryMonitor()
  console.log('[DeskReview] IPC registered')
  window = new BrowserWindow({
    title: 'Kiro Desk — Review profile', width: 1280, height: 850, minWidth: 940, minHeight: 620,
    icon: appIconPath(),
    backgroundColor: '#19181e', autoHideMenuBar: true, show: false,
    webPreferences: { preload: join(repo, 'out/preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  })
  followSystemIcon(window)
  window.once('ready-to-show', () => { window?.show(); window?.focus() })
  window.show()
  console.log('[DeskReview] Window created')
  window.on('closed', () => { window = null })
  await window.loadFile(join(repo, 'out/renderer/index.html'))
  console.log('[DeskReview] Renderer loaded')
}).catch(error => { console.error('[DeskReview]', error); app.quit() })
app.on('window-all-closed', () => app.quit())
let retryWritesFinished = false
app.on('before-quit', event => {
  void import('../../src/main/store').then(store => store.flushStore())
  if (!retryWritesFinished) {
    event.preventDefault()
    void stopModelRetryMonitor().finally(() => { retryWritesFinished = true; app.quit() })
  }
})
