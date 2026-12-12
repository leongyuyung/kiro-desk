// Real electron-store files, disposable userData, no live Electron app or network.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire, registerHooks } from 'node:module'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const electron = `
  export const app = {
    getPath(key) {
      if (key !== 'userData' || !globalThis.stateTestDir) throw new Error('Unexpected path ' + key)
      return globalThis.stateTestDir
    },
    getVersion: () => '1.1.0'
  }
  export const ipcMain = { on() {} }, powerMonitor = { on() {} }, session = {}
  export default { app, ipcMain }
`
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === 'electron') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(electron) }
    return next(name, context)
  }
})
after(() => hooks.deregister())
const Store = require('electron-store').default
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: ['store', 'proxyUsageStore', 'proxyKeys', 'dataBackup', 'backupScheduler', 'usageHistory', 'gatewayHistory']
      .map(name => `export * from './src/main/${name}'`).join('\n')
  },
  write: false, bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'no-background-services', setup(plugin) {
    plugin.onResolve({ filter: /^(electron|\.\/(proxyServer|logger))$/ }, ({ path }) => ({ path, namespace: 'offline' }))
    plugin.onLoad({ filter: /.*/, namespace: 'offline' }, ({ path }) => ({
      contents: path === 'electron' ? electron : 'export function flushProxyData() {} export function log() {}'
    }))
  } }]
})
const load = new Function('module', 'exports', 'require', outputFiles[0].text)

const account = id => ({ id, email: id + '@example.invalid', credentials: { refreshToken: 'fixture-' + id } })
const accounts = id => ({ version: 1, accounts: [account(id)], activeAccountId: null })
const backup = sections => ({ format: 'kiro-manager-lite-data', schemaVersion: 1, sections })

async function fixture(t, initial = {}) {
  const dir = globalThis.stateTestDir = await mkdtemp(join(tmpdir(), 'kiro-desk-state-test-'))
  const disk = new Store({ name: 'kiro-account-lite', encryptionKey: 'kiro-account-lite-local-key' })
  assert.equal(disk.path, resolve(dir, 'kiro-account-lite.json'))
  disk.set({ accountData: accounts('original'), ...initial })
  const mod = { exports: {} }
  load(mod, mod.exports, require)
  const api = mod.exports
  assert.equal(api.getStorePath(), disk.path)
  t.after(async () => {
    process.removeListener('exit', api.flushStore)
    api.stopBackupScheduler()
    api.flushUsageHistory()
    api.flushGatewayHistory()
    api.flushUsage()
    api.flushStore()
    delete globalThis.stateTestDir
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  return { api, disk, dir }
}

function withWriteFailure(path, fn) {
  const original = Store.prototype.set
  Store.prototype.set = function (...args) {
    if (this.path === path) throw new Error('Synthetic ENOSPC')
    return original.apply(this, args)
  }
  try { assert.throws(fn, /ENOSPC/) } finally { Store.prototype.set = original }
}

test('legacy usage migration retains concurrent pending profile and config changes', async t => {
  const { api, disk } = await fixture(t, {
    proxyUsage: [{ accountId: 'original' }], proxyKeyUsage: { fixture: { keyId: 'fixture' } },
    proxyConfig: { requireApiKey: false, payloadLimitKB: 900 }
  })
  api.getProxyConfig()
  api.setSettings({ themeMode: 'dark' })
  await api.setAccountData(accounts('edited'))
  assert.equal(api.accountUsage()[0].accountId, 'original')
  assert.equal(api.keyUsage().fixture.keyId, 'fixture')
  api.flushStore()
  assert.equal(disk.has('proxyUsage'), false)
  assert.equal(disk.has('proxyKeyUsage'), false)
  assert.equal(disk.get('accountData').accounts[0].id, 'edited')
  assert.equal(disk.get('settings').themeMode, 'dark')
  assert.equal(api.getProxyConfig().payloadLimitKB, 153600)
  assert.equal(api.getProxyConfig().requireApiKey, true)
})

test('failed migration retains its only on-disk source for a later retry', async t => {
  const { api, disk, dir } = await fixture(t, { proxyUsage: [{ accountId: 'fixture' }] })
  withWriteFailure(join(dir, 'kiro-proxy-usage.json'), () => api.accountUsage())
  assert.equal(disk.get('proxyUsage')[0].accountId, 'fixture')
  assert.equal(api.accountUsage()[0].accountId, 'fixture')
  assert.equal(disk.has('proxyUsage'), false)
})

test('failed profile flush retains all dirty keys and retries with the latest edit', async t => {
  const { api, disk } = await fixture(t)
  await api.setAccountData(accounts('edited'))
  api.setSettings({ themeMode: 'dark' })
  withWriteFailure(disk.path, api.flushStore)
  assert.equal(disk.get('accountData').accounts[0].id, 'original')
  api.setSettings({ themeMode: 'light' })
  api.flushStore()
  assert.equal(disk.get('settings').themeMode, 'light')
  assert.equal(disk.get('accountData').accounts[0].id, 'edited')
})

test('invalid records and malformed known sections are rejected before any import writes', async t => {
  const { api, disk } = await fixture(t)
  const invalid = [
    { accounts: { accounts: [null] } },
    { accounts: { accounts: [account('same'), account('same')] } },
    { accounts: { accounts: [{ ...account('broken'), credentials: {} }] } },
    { accounts: { accounts: [{ ...account('broken'), usage: false }] } },
    { accounts: { accounts: [], groups: [null] } },
    { apiKeys: { keys: [null] } },
    { apiKeys: { keys: [{ id: 'x', key: '' }] } },
    { apiKeys: { keys: [], groups: [{ id: 'g' }] } },
    { apiKeys: { keys: [{ id: 'x', key: 'fixture', groupIds: {} }] } },
    { proxyApiKeys: { defaultKey: { key: 5 } } },
    { proxyApiKeys: { keys: [{ id: 'default', key: 'fixture' }] } },
    { accountUsageHistory: { x: [null] } },
    { apiKeyUsageHistory: { totals: { x: { requests: 'invalid' } } } },
    { apiKeyUsageHistory: { points: { x: {} } } }
  ]
  for (const change of invalid) {
    const file = backup({ accounts: accounts('replacement'), ...change })
    assert.throws(() => api.parseBackup(JSON.stringify(file)), /Invalid backup data/)
    assert.throws(() => api.applyBackup(file), /Invalid backup data/)
  }
  api.flushStore()
  assert.equal(api.getAccountData().accounts[0].id, 'original')
  assert.equal(disk.get('accountData').accounts[0].id, 'original')
})

test('legacy account fields, unrecognized metadata, missing sections and explicit empty arrays round trip', async t => {
  const { api, disk } = await fixture(t)
  const incoming = {
    ...backup({ accounts: { accounts: [{ ...account('legacy'), groupId: 'g', future: 42 }] }, future: { version: 2 } }),
    schemaVersion: 2
  }
  const parsed = api.parseBackup('\ufeff' + JSON.stringify(incoming))
  assert.equal(api.summarizeBackup(parsed).newerSchema, true)
  api.applyBackup(parsed)
  const row = api.getAccountData().accounts[0]
  assert.equal(row.groupId, 'g')
  assert.equal(row.future, 42)
  assert.equal(row.usage.current, 0)
  assert.equal(row.subscription.type, 'Free')
  api.applyBackup(backup({ apiKeys: { keys: [{ id: 'key-a', key: 'ksk_fixture' }] } }))
  assert.equal(api.getKeyData().keys[0].region, 'us-east-1')
  const exported = api.parseBackup(api.buildBackup())
  assert.equal(exported.sections.accounts.accounts[0].future, 42)
  api.applyBackup(backup({ accounts: { accounts: [] } }))
  assert.deepEqual(disk.get('accountData').accounts, [])
  assert.equal(api.getKeyData().keys.length, 1)
  api.applyBackup(backup({ apiKeys: { keys: [] } }))
  assert.deepEqual(disk.get('keyData').keys, [])
})

test('proxy backup ties usage to the same credential across ID changes and honors explicit empty data', async t => {
  const { api } = await fixture(t)
  api.saveProxyConfig({ apiKey: 'fixture-a', defaultKeyName: 'old' })
  api.recordKeyUsage('fixture-a', { at: Date.now(), model: 'fixture', credits: 3, inputTokens: 1, outputTokens: 2, ok: true })
  api.applyBackup(backup({ proxyApiKeys: {
    defaultKey: { key: 'fixture-b', name: 'new', creditLimit: 2 },
    keys: [{ id: 'custom', name: 'moved', key: 'fixture-a', enabled: true, creditLimit: 2 }]
  } }))
  assert.equal(api.checkProxyKey('fixture-b', true).ok, true)
  assert.equal(api.checkProxyKey('fixture-a', true).status, 429)
  assert.equal(api.keyUsage().custom.total.credits, 3)
  api.applyBackup(backup({ proxyApiKeys: { keys: [] } }))
  assert.equal(api.listProxyKeys().length, 1)
  api.applyBackup(backup({ proxyApiKeys: { defaultKey: null, keys: [] } }))
  assert.deepEqual(api.listProxyKeys(), [])
  assert.deepEqual(api.keyUsage(), {})
})

test('a failed final profile commit rolls back both history files and proxy usage, including cached values', async t => {
  const { api, disk } = await fixture(t)
  api.saveProxyConfig({ apiKey: 'fixture-a' })
  api.recordKeyUsage('fixture-a', { at: Date.now(), model: 'fixture', credits: 3, inputTokens: 1, outputTokens: 2, ok: true })
  api.flushUsage()
  api.flushStore()
  api.appendUsagePoint('original', { current: 5, limit: 10, lastUpdated: Date.now() })
  api.addPoint('key-a', { requests: 2 })
  api.setTotals('key-a', { requests: 2 })
  const profile = disk.store
  const replacement = backup({
    accounts: accounts('replacement'), apiKeys: { keys: [{ id: 'new', key: 'ksk_new' }] },
    accountUsageHistory: {}, apiKeyUsageHistory: { totals: {}, points: {} },
    proxyApiKeys: { defaultKey: null, keys: [] }
  })
  withWriteFailure(disk.path, () => api.applyBackup(replacement))
  assert.equal(api.getAccountData().accounts[0].id, 'original')
  assert.equal(api.keyUsage().default.total.credits, 3)
  assert.equal(new Store({ name: 'kiro-proxy-usage' }).get('keys').default.total.credits, 3)
  assert.equal(new Store({ name: 'kiro-usage-history' }).get('history').original[0].current, 5)
  const gateway = new Store({ name: 'kiro-gateway-history' }).store
  assert.equal(gateway.totals['key-a'].requests, 2)
  assert.equal(gateway.points['key-a'][0].requests, 2)
  api.flushStore()
  assert.deepEqual(disk.store, profile)
})

test('scheduled retention deletes only files matching the generated backup names', async t => {
  const { api } = await fixture(t)
  api.setSettings({ backupEnabled: false, backupKeep: 1 })
  const folder = api.ensureBackupDir()
  const unrelated = join(folder, 'auto-1-personal.json')
  const old = 'auto-kiro-manager-lite-20000101-010101.json'
  await writeFile(unrelated, 'keep this file')
  await writeFile(join(folder, old), '{}')
  const status = await api.runBackupNow()
  assert.equal(status.lastError, null)
  assert.equal(status.count, 1)
  assert.equal(await readFile(unrelated, 'utf8'), 'keep this file')
  assert.equal((await readdir(folder)).includes(old), false)
})
