import { app } from 'electron'
import { join } from 'path'
import { detectKiroCapability } from './kiroCapability'
import { createModelRetryController } from './modelRetryFile'
import type { ModelRetryStatus } from '../shared/types'
import { log } from './logger'

let controller: ReturnType<typeof createModelRetryController> | undefined
function getController() {
  return controller ??= createModelRetryController({
    appRoot: async () => (await detectKiroCapability()).appRoot,
    // The patched IDE is shared by all manager profiles. Keep a single policy
    // so a preview and the installed manager cannot restore opposing settings.
    // This is also the existing production location; no credentials are read.
    dataDir: join(app.getPath('appData'), 'kiro-account-lite', 'model-retry')
  })
}
export function getModelRetryStatus(): Promise<ModelRetryStatus> { return getController().reconcile() }
export function setModelRetry(enabled: boolean, maxRetries: number): Promise<ModelRetryStatus> {
  return getController().set(enabled, maxRetries)
}

let timer: ReturnType<typeof setTimeout> | undefined
let checking: Promise<void> | undefined
let stopped = true
let lastNotice = ''

async function checkInstallation(): Promise<void> {
  if (stopped || checking) return checking
  if (timer) clearTimeout(timer)
  checking = (async () => {
    let waiting = false
    try {
      const status = await getController().reconcile()
      waiting = status.repairState === 'waiting'
      const notice = `${status.version}:${status.enabled}:${status.repairState}:${status.reason ?? ''}`
      if (notice !== lastNotice && status.desiredEnabled) {
        log(status.repairState === 'blocked' ? 'warn' : 'info',
          `[ModelRetry] Kiro ${status.version ?? 'unknown'}: ${status.repairState}${status.reason ? ` — ${status.reason}` : ''}`)
      }
      lastNotice = notice
    } catch (error) {
      log('warn', `[ModelRetry] Update check failed: ${error instanceof Error ? error.message : 'unknown error'}`)
    } finally {
      checking = undefined
      if (!stopped) {
        timer = setTimeout(() => void checkInstallation(), waiting ? 5000 : 15000)
        timer.unref()
      }
    }
  })()
  return checking
}

/** Runs only while Kiro Desk is open, including when minimized to the tray. */
export function startModelRetryMonitor(): void {
  if (!stopped) return
  stopped = false
  app.on('browser-window-focus', checkInstallation)
  void checkInstallation()
}

export function stopModelRetryMonitor(): Promise<void> {
  stopped = true
  if (timer) clearTimeout(timer)
  timer = undefined
  app.removeListener('browser-window-focus', checkInstallation)
  return (checking ?? Promise.resolve()).then(() => controller?.idle())
}
