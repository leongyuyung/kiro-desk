import * as fs from 'node:fs/promises'
import { constants } from 'node:fs'
import * as path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { gzip, gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { Script } from 'node:vm'
import { DEFAULT_MODEL_RETRIES, inspectRetrySource, transformRetrySource, validateRetryCount } from './modelRetryCore'
import type { ModelRetryStatus } from '../shared/types'

const compress = promisify(gzip)
const decompress = promisify(gunzip)
const sha = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex')
const stamp = (info: Awaited<ReturnType<typeof fs.stat>>): string =>
  `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`

interface RetryPreferences {
  enabled?: boolean
  maxRetries: number
  version?: string
  lastAppliedAt?: string
}
interface RetryTarget { file: string; version?: string }
interface RetrySnapshot {
  target: RetryTarget
  source: Buffer
  fingerprint: string
  found: ReturnType<typeof inspectRetrySource>
}

export interface ModelRetryFileOptions {
  appRoot: () => Promise<string | undefined>
  dataDir: string
  /** An installation must remain unchanged across two checks before repair. */
  settleMs?: number
  now?: () => number
}

export function createModelRetryController(options: ModelRetryFileOptions) {
  let queue: Promise<unknown> = Promise.resolve()
  let cached: RetrySnapshot | undefined
  let pending: { fingerprint: string; intent: string; since: number } | undefined
  let repairError: { key: string; reason: string; retryAfter: number } | undefined
  const now = options.now ?? Date.now
  const settleMs = Math.max(0, options.settleMs ?? 4000)

  async function preferences(): Promise<RetryPreferences> {
    try {
      const value = JSON.parse(await fs.readFile(path.join(options.dataDir, 'policy.json'), 'utf8'))
      return {
        enabled: typeof value.enabled === 'boolean' ? value.enabled : undefined,
        maxRetries: validateRetryCount(value.maxRetries),
        version: typeof value.version === 'string' ? value.version : undefined,
        lastAppliedAt: typeof value.lastAppliedAt === 'string' ? value.lastAppliedAt : undefined
      }
    } catch { return { maxRetries: DEFAULT_MODEL_RETRIES } }
  }

  async function locate(): Promise<RetryTarget | undefined> {
    const root = await options.appRoot()
    if (!root) return undefined
    let version: string | undefined
    try { version = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version } catch { /* optional */ }
    return { file: path.join(root, 'extensions', 'kiro.kiro-agent', 'dist', 'extension.js'), version }
  }

  async function snapshot(target: RetryTarget): Promise<RetrySnapshot> {
    const before = await fs.stat(target.file)
    const fingerprint = `${target.file}:${target.version}:${stamp(before)}`
    if (cached?.fingerprint === fingerprint) return cached
    const source = await fs.readFile(target.file)
    if (stamp(await fs.stat(target.file)) !== stamp(before)) {
      throw new Error('Kiro is updating its model router. Waiting for a stable installation.')
    }
    const found = inspectRetrySource(source.toString('utf8'))
    cached = { target, source, fingerprint, found }
    return cached
  }

  const intentKey = (pref: RetryPreferences): string => `${pref.enabled}:${pref.maxRetries}`
  function needsRepair(pref: RetryPreferences, found: RetrySnapshot['found']): boolean {
    // A missing/corrupt preference must never authorize a modification.
    if (pref.enabled === undefined) return false
    return pref.enabled
      ? !found.enabled || found.mode !== 'retry' || found.maxRetries !== pref.maxRetries
      : found.enabled || found.mode === 'legacy'
  }

  async function describe(pref: RetryPreferences, state: RetrySnapshot): Promise<ModelRetryStatus> {
    const { target, found, fingerprint } = state
    let writable = true
    try {
      await fs.access(target.file, constants.W_OK)
      await fs.access(path.dirname(target.file), constants.W_OK)
    } catch { writable = false }
    const desiredEnabled = pref.enabled ?? found.enabled
    const key = `${fingerprint}:${intentKey(pref)}`
    const error = repairError?.key === key ? repairError.reason : undefined
    const blocked = !found.compatible || !writable || !!error
    const waiting = needsRepair(pref, found)
    return {
      ...found,
      desiredEnabled,
      autoRepairEnabled: pref.enabled === true,
      maxRetries: pref.enabled === undefined && found.mode === 'retry' ? found.maxRetries : pref.maxRetries,
      writable,
      version: target.version,
      extensionPath: target.file,
      repairState: blocked ? 'blocked' : waiting ? 'waiting' : pref.enabled === true ? 'watching' : 'idle',
      lastAppliedAt: pref.lastAppliedAt,
      reason: error ?? found.reason ?? (!writable ? 'The current user cannot modify the Kiro installation.' : undefined)
    }
  }

  async function status(): Promise<ModelRetryStatus> {
    const pref = await preferences()
    const target = await locate()
    const unavailable = (reason: string): ModelRetryStatus => ({
      enabled: false, desiredEnabled: pref.enabled === true, mode: 'unsupported',
      autoRepairEnabled: pref.enabled === true,
      compatible: false, writable: false, maxRetries: pref.maxRetries,
      version: target?.version, extensionPath: target?.file,
      repairState: 'blocked', lastAppliedAt: pref.lastAppliedAt, reason
    })
    if (!target) return unavailable('Kiro IDE is not installed in a supported location.')
    try { return await describe(pref, await snapshot(target)) } catch (error) {
      return unavailable(error instanceof Error && error.message.startsWith('Kiro is updating')
        ? error.message : 'The installed Kiro model router could not be read.')
    }
  }

  async function savePreferences(pref: RetryPreferences): Promise<void> {
    await fs.mkdir(options.dataDir, { recursive: true })
    const file = path.join(options.dataDir, 'policy.json')
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(temporary, JSON.stringify(pref, null, 2), { flag: 'wx', mode: 0o600 })
      await fs.rename(temporary, file)
    } finally { await fs.unlink(temporary).catch(() => undefined) }
  }

  async function writePolicy(enabled: boolean, maxRetries: number, expected?: RetrySnapshot, expectedIntent?: string): Promise<ModelRetryStatus> {
    const target = await locate()
    if (!target) {
      if (expected) throw new Error('Kiro disappeared during repair. Waiting for the update to finish.')
      if (enabled) throw new Error('Kiro IDE is not installed in a supported location.')
      await savePreferences({ ...await preferences(), enabled: false, maxRetries })
      pending = undefined
      repairError = undefined
      return status()
    }
    // Read again, even when compatibility is cached: never write over an updater.
    cached = undefined
    const state = await snapshot(target)
    if (expected && state.fingerprint !== expected.fingerprint) {
      throw new Error('Kiro changed during the compatibility check. Repair will be retried after the update settles.')
    }
    const pref = await preferences()
    if (expected && intentKey(pref) !== expectedIntent) {
      throw new Error('The retry preference changed during repair. No file was replaced.')
    }
    if (!enabled && !state.found.compatible) {
      // Turning off automatic repair must remain possible on an unknown build.
      await savePreferences({ ...pref, enabled: false, maxRetries })
      pending = undefined
      repairError = undefined
      return status()
    }
    const before = state.source
    const after = Buffer.from(transformRetrySource(before.toString('utf8'), enabled, maxRetries))
    // Parse only; never execute the installed extension while validating it.
    new Script(after.toString('utf8'), { filename: target.file })
    let lastAppliedAt = pref.lastAppliedAt
    if (!before.equals(after)) {
      const backupDir = path.join(options.dataDir, 'backups')
      await fs.mkdir(backupDir, { recursive: true })
      const backupFile = path.join(backupDir, `${sha(before)}.js.gz`)
      const zipped = await compress(before)
      try { await fs.writeFile(backupFile, zipped, { flag: 'wx', mode: 0o600 }) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
      if (sha(await decompress(await fs.readFile(backupFile))) !== sha(before)) {
        throw new Error('The original-file backup failed verification. Kiro was not modified.')
      }
      const info = await fs.stat(target.file)
      const temporary = `${target.file}.model-retry-${randomUUID()}.tmp`
      try {
        await fs.writeFile(temporary, after, { flag: 'wx', mode: info.mode })
        const latest = await locate()
        const currentIntent = await preferences()
        if (expected && intentKey(currentIntent) !== intentKey(pref)) {
          throw new Error('The retry preference changed during repair. No file was replaced.')
        }
        if (latest?.file !== target.file || latest.version !== target.version ||
          stamp(await fs.stat(target.file)) !== stamp(info) || !(await fs.readFile(target.file)).equals(before)) {
          throw new Error('Kiro changed during repair. No file was replaced; check again after the update finishes.')
        }
        await fs.rename(temporary, target.file)
        if (sha(await fs.readFile(target.file)) !== sha(after)) throw new Error('The updated file failed verification.')
        lastAppliedAt = new Date(now()).toISOString()
      } finally {
        cached = undefined
        await fs.unlink(temporary).catch(() => undefined)
      }
    }
    await savePreferences({ enabled, maxRetries, version: target.version, lastAppliedAt })
    pending = undefined
    repairError = undefined
    return status()
  }

  function serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation)
    queue = result.catch(() => undefined)
    return result
  }

  return {
    status,
    idle: (): Promise<void> => queue.then(() => undefined),
    set(enabled: boolean, maxRetries: number): Promise<ModelRetryStatus> {
      if (typeof enabled !== 'boolean') return Promise.reject(new Error('Invalid retry switch value.'))
      try { validateRetryCount(maxRetries) } catch (error) { return Promise.reject(error) }
      return serialized(async () => {
        if (enabled) return writePolicy(true, maxRetries)
        // Stop recovery first, even if an update has temporarily removed the file.
        await savePreferences({ ...await preferences(), enabled: false, maxRetries })
        pending = undefined
        repairError = undefined
        try { return await writePolicy(false, maxRetries) } catch (error) {
          if (cached) repairError = {
            key: `${cached.fingerprint}:false:${maxRetries}`,
            reason: error instanceof Error ? error.message : 'The installed retry router could not be restored.',
            retryAfter: now() + 60000
          }
          return status()
        }
      })
    },
    /** Reapply saved intent after an installer replaces a compatible router. */
    reconcile(): Promise<ModelRetryStatus> {
      return serialized(async () => {
        const pref = await preferences()
        const target = await locate()
        if (!target) { pending = undefined; return status() }
        let state: RetrySnapshot
        try { state = await snapshot(target) } catch { pending = undefined; return status() }
        const current = await describe(pref, state)
        if (!needsRepair(pref, state.found) || !current.compatible || !current.writable) {
          pending = undefined
          return current
        }
        const intent = intentKey(pref)
        if (repairError?.key === `${state.fingerprint}:${intent}` && now() < repairError.retryAfter) return current
        if (pending?.fingerprint !== state.fingerprint || pending.intent !== intent) {
          pending = { fingerprint: state.fingerprint, intent, since: now() }
        }
        if (now() - pending.since < settleMs) return { ...current, repairState: 'waiting' }
        try { return await writePolicy(pref.enabled === true, pref.maxRetries, state, intent) } catch (error) {
          repairError = { key: `${state.fingerprint}:${intent}`, reason: error instanceof Error ? error.message : 'Automatic retry repair failed.', retryAfter: now() + 60000 }
          pending = undefined
          return status()
        }
      })
    }
  }
}
