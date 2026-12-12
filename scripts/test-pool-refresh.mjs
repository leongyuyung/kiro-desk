// Run with node --test scripts/test-pool-refresh.mjs. No Electron, disk credentials or network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync, transformSync } from 'esbuild'
import { createPinia } from 'pinia'

const repo = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(import.meta.url)
const settle = () => new Promise(resolve => setImmediate(resolve))

// Run the production TypeScript against explicit in-memory service adapters.
// Unused main-process imports stay empty, so accidentally reaching disk or the network fails.
function load(name, adapters = {}, clock = {}) {
  const file = new URL('../src/' + name + '.ts', import.meta.url)
  const { code } = transformSync(readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs' })
  const module = { exports: {} }
  const dependency = id => {
    if (id === 'crypto') return require(id)
    if (id in adapters) return adapters[id]
    if (id.startsWith('../shared/')) return load(id.slice(3))
    if (id.startsWith('./')) return {}
    throw new Error('Unexpected dependency ' + id)
  }
  new Function('module', 'require', 'setTimeout', 'clearTimeout', code)(
    module, dependency, clock.setTimeout, clock.clearTimeout
  )
  return module.exports
}

const account = id => ({
  id, email: id + '@example.invalid', idp: 'Google', isActive: id === 'A',
  createdAt: 1, status: 'active', note: 'initial', usage: { current: 1, limit: 10 },
  credentials: {
    accessToken: 'access-' + id, refreshToken: 'refresh-' + id, expiresAt: 1,
    authMethod: 'social', provider: 'Google'
  }
})
const rotation = (id, syncedToIde = true) => ({
  accessToken: 'next-access-' + id, refreshToken: 'next-refresh-' + id, expiresIn: 3600, syncedToIde
})

function fixture() {
  const timers = new Set()
  const events = []
  let data = { version: 1, activeAccountId: 'A', accounts: ['A', 'B', 'C'].map(account) }
  const store = {
    getSettings: () => ({ proactiveRenewalEnabled: true }),
    getAccountData: () => structuredClone(data),
    viewAccountData: () => data,
    setAccountData: async next => { data = structuredClone(next) }
  }
  const refresh = Promise.withResolvers()
  const service = { refreshAccountToken: () => refresh.promise }
  const renewal = load('main/proactiveRenewal', {
    './store': store, './accountService': service,
    './utils': { sendToRenderer: (_, name, payload) => events.push({ name, payload }) }
  }, {
    setTimeout(fn, delay) { fn.delay = delay; timers.add(fn); return fn },
    clearTimeout(fn) { timers.delete(fn) }
  })
  const proxy = load('main/proxyUpstream', { './store': store, './proactiveRenewal': renewal })
  function start() {
    renewal.scheduleForActiveAccount()
    assert.equal(timers.size, 1)
    const [fn] = timers
    timers.delete(fn)
    fn()
  }
  return { store, timers, events, refresh, service, renewal, proxy, start }
}

test('in-flight renewal preserves edits, removals, active selection and the new timer', async () => {
  const { start, store, refresh, timers, events, renewal } = fixture()
  start()
  const edited = store.getAccountData()
  edited.accounts.pop()
  edited.accounts[0].isActive = false
  edited.accounts[1].isActive = true
  edited.accounts[1].note = 'edited'
  edited.activeAccountId = 'B'
  await store.setAccountData(edited)
  renewal.scheduleForActiveAccount()
  const [timerB] = timers
  refresh.resolve(rotation('A'))
  await settle()
  const latest = store.getAccountData()
  assert.deepEqual(latest.accounts.map(a => a.id), ['A', 'B'])
  assert.equal(latest.activeAccountId, 'B')
  assert.equal(latest.accounts[0].isActive, false)
  assert.equal(latest.accounts[0].credentials.refreshToken, rotation('A').refreshToken)
  assert.equal(latest.accounts[1].note, 'edited')
  assert.deepEqual([...timers], [timerB])
  assert.equal(events[0].payload.deactivate, false)
})

test('deleted or replaced credentials are never restored by a late renewal', async () => {
  for (const replace of [false, true]) {
    const { start, store, refresh, timers, events } = fixture()
    start()
    const next = store.getAccountData()
    if (replace) next.accounts[0].credentials = account('D').credentials
    else {
      next.accounts.shift()
      next.activeAccountId = null
    }
    await store.setAccountData(next)
    refresh.resolve(rotation('A'))
    await settle()
    assert.deepEqual(store.getAccountData(), next)
    assert.deepEqual(events, [])
    assert.equal(timers.size, 0)
  }
})

test('an unsynced active renewal keeps the rotated credentials and releases IDE ownership', async () => {
  const { start, store, refresh, timers, events } = fixture()
  start()
  refresh.resolve(rotation('A', false))
  await settle()
  const latest = store.getAccountData()
  assert.equal(latest.activeAccountId, null)
  assert.equal(latest.accounts[0].isActive, false)
  assert.equal(latest.accounts[0].credentials.refreshToken, rotation('A').refreshToken)
  assert.equal(events[0].payload.deactivate, true)
  assert.equal(timers.size, 0)
})

test('proxy rotation merges latest fields and protects multiple stale saves while allowing explicit edits', async () => {
  const { store, refresh, proxy, renewal, events, service } = fixture()
  const original = store.getAccountData()
  const pending = proxy.ensureToken(original.accounts[1])
  const edited = store.getAccountData()
  edited.accounts[1].note = 'edited during refresh'
  edited.accounts[1].usage.current = 8
  await store.setAccountData(edited)
  refresh.resolve(rotation('first', false))
  const updated = await pending
  assert.equal(updated.note, 'edited during refresh')
  assert.equal(updated.usage.current, 8)
  assert.equal(events[0].name, 'proactive-renewal:done')
  assert.equal(events[0].payload.deactivate, false)
  const intermediate = store.getAccountData()
  service.refreshAccountToken = async () => rotation('second', false)
  await renewal.refreshBackgroundAccount(updated, 'proxy')
  for (const stale of [original, intermediate]) {
    stale.accounts[1].note = 'new local note'
    const next = renewal.mergeBackgroundRefreshes(stale)
    assert.equal(next.accounts[1].note, 'new local note')
    assert.equal(next.accounts[1].credentials.refreshToken, rotation('second').refreshToken)
    await store.setAccountData(next)
  }
  const replacement = store.getAccountData()
  replacement.accounts[1].credentials = account('replacement').credentials
  assert.deepEqual(renewal.mergeBackgroundRefreshes(replacement).accounts[1].credentials,
    account('replacement').credentials)
})

test('forgetting a deleted account clears stale-save protection for its ID', async () => {
  const { store, refresh, proxy, renewal } = fixture()
  const original = store.getAccountData()
  refresh.resolve(rotation('first', false))
  await proxy.ensureToken(original.accounts[1])
  renewal.forgetBackgroundRefreshes(['B'])
  assert.equal(renewal.mergeBackgroundRefreshes(original).accounts[1].credentials.refreshToken, 'refresh-B')
})

test('IDE sync respects external switches and logout, disk recovery requires the same owner', async () => {
  const calls = []
  const writes = []
  let disk = null
  let owner = 'B'
  const service = load('main/accountService', {
    './kiroAuth': {
      readKiroAuthToken: async () => disk,
      writeKiroAuthToken: async next => writes.push(next),
      resolveProfileArn: () => 'fixture'
    },
    './kiroApi': {
      isAuthScopeError: () => false,
      isBannedError: () => false,
      getUsageAndLimits: async () => ({ userInfo: { userId: owner, email: account('A').email } }),
      refreshTokenByMethod: async token => {
        calls.push(token)
        return token === 'refresh-A'
          ? { success: false, error: 'invalid_grant', retryable: false }
          : { success: true, ...rotation('recovered') }
      }
    }
  })
  const a = { ...account('A'), userId: 'A' }
  service.setLastSwitchedAccountId('A')
  for (disk of [null, account('B').credentials]) {
    const result = await service.syncCredentialsToIde(a, rotation('A'), 'refresh-A')
    assert.equal(result.syncedToIde, false)
  }
  await assert.rejects(service.refreshAccountToken(a), /invalid_grant/)
  assert.deepEqual(calls, ['refresh-A'])
  assert.equal(writes.length, 0)
  owner = 'A'
  disk = account('rotated-by-ide').credentials
  assert.equal((await service.refreshAccountToken(a)).syncedToIde, true)
  assert.deepEqual(calls, ['refresh-A', 'refresh-A', 'refresh-rotated-by-ide'])
  assert.equal(writes.length, 1)
})

test('old-region success and failure cannot overwrite new-region quota or usage history', async () => {
  for (const failed of [false, true]) {
    const request = Promise.withResolvers()
    const history = []
    const data = { keys: [{ id: 'K', region: 'us-east-1', key: 'ksk_synthetic' }] }
    const service = load('main/keyService', {
      './store': {
        getKeyData: () => structuredClone(data),
        setKeyData: next => Object.assign(data, next)
      },
      './keyGateway': { fetchAccountInfo: () => request.promise },
      './usageHistory': { appendUsagePoint: (...args) => history.push(args) }
    })
    const sync = service.syncKey('K')
    data.keys[0].region = 'eu-central-1'
    data.keys[0].usedCredits = 3
    if (failed) request.reject(new Error('old error'))
    else request.resolve({ email: 'us@example.invalid', used: 99, total: 99, bonuses: [] })
    await assert.rejects(sync)
    assert.equal(data.keys[0].usedCredits, 3)
    assert.equal(data.keys[0].email, undefined)
    assert.equal(data.keys[0].lastError, undefined)
    assert.equal(data.keys[0].lastCheckedAt, undefined)
    assert.deepEqual(history, [])
  }
})

test('a newly issued short-lived token does not schedule an immediate refresh loop', async () => {
  const { start, timers, refresh } = fixture()
  start()
  refresh.resolve({ ...rotation('A'), expiresIn: 600 })
  await settle()
  assert.equal(timers.size, 1)
  const [next] = timers
  assert.ok(next.delay > 0 && next.delay < 600_000)
})

test('usage 401 and proxy share one rotation, persisted before the second usage query fails', async () => {
  const { renewal, store, service, proxy, refresh, events } = fixture()
  const attempts = []
  const queried = []
  const app = load('main/accountService', {
    './kiroAuth': { readKiroAuthToken: async () => null, resolveProfileArn: () => 'fixture' },
    './kiroApi': {
      isAuthScopeError: () => false,
      isBannedError: () => false,
      refreshTokenByMethod: token => { attempts.push(token); return refresh.promise },
      getUsageAndLimits: async token => {
        queried.push(token)
        if (token === 'access-B') throw new Error('HTTP 401: token expired')
        assert.equal(store.getAccountData().accounts[1].credentials.accessToken, token)
        throw new Error('HTTP 429: usage unavailable')
      }
    }
  })
  service.refreshAccountToken = app.refreshAccountToken
  const original = store.getAccountData().accounts[1]
  const checking = app.checkAccountStatus(original, renewal.refreshUsageCredentials)
  const requesting = proxy.ensureToken(original)
  await settle()
  assert.deepEqual(attempts, ['refresh-B'])
  refresh.resolve({ success: true, ...rotation('B', false) })
  await assert.rejects(checking, /HTTP 429/)
  const updated = await requesting
  assert.deepEqual(queried, ['access-B', updated.credentials.accessToken])
  assert.equal(store.getAccountData().accounts[1].credentials.refreshToken, rotation('B').refreshToken)
  assert.equal(events.length, 1)
  const late = await renewal.refreshUsageCredentials(original)
  assert.equal(late.refreshToken, rotation('B').refreshToken)
  assert.deepEqual(attempts, ['refresh-B'])
})

function renderer(api) {
  const { outputFiles } = buildSync({
    absWorkingDir: repo,
    stdin: {
      resolveDir: repo,
      contents: `
        export { useAccountsStore } from '@/stores/accounts'
        export { useKeysStore } from '@/stores/keys'
        export { useSettingsStore } from '@/stores/settings'
      `
    },
    alias: { '@/utils/now': './scripts/simulation/clock.ts', '@': './src/renderer/src', '@shared': './src/shared' },
    platform: 'node', packages: 'external', bundle: true, write: false, format: 'cjs',
    define: { 'import.meta.hot': 'undefined' }
  })
  const ticks = []
  const window = {
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    api: {
      abortStaleRefreshTaskLogs: async () => ({ success: true, data: [] }),
      upsertRefreshTaskLog: async () => ({ success: true }),
      saveAccounts: async () => ({ success: true }),
      ...api
    }
  }
  const module = { exports: {} }
  new Function('module', 'require', 'window', 'setInterval', 'localStorage', outputFiles[0].text)(
    module, id => id === 'ant-design-vue' ? {} : require(id), window,
    fn => ticks.push(fn), { getItem: () => 0, setItem() {} }
  )
  const pinia = createPinia()
  return {
    ui: module.exports.useAccountsStore(pinia),
    keys: module.exports.useKeysStore(pinia),
    settings: module.exports.useSettingsStore(pinia).settings,
    ticks
  }
}

test('renderer flushes unsaved edits before deletion and ignores late events for replaced credentials', async () => {
  const calls = []
  let data = { version: 1, activeAccountId: 'A', accounts: ['A', 'B'].map(account) }
  const { ui } = renderer({
    getActiveKiroToken: async () => ({ success: true, data: account('A').credentials }),
    getKiroCliActive: async () => ({ success: true, data: null }),
    loadAccounts: async () => ({ success: true, data: structuredClone(data) }),
    saveAccounts: async next => { calls.push('save'); data = structuredClone(next); return { success: true } },
    deleteAccounts: async ids => {
      calls.push('delete')
      data.accounts = data.accounts.filter(a => !ids.includes(a.id))
      return { success: true, data: { accounts: structuredClone(data), removed: 1 } }
    }
  })
  await ui.load()
  ui.setNoteForAccounts(['A'], 'keep this')
  ui.applyRenewedCredentials({ ...rotation('A'), accountId: 'A', previous: account('A').credentials })
  const removed = await ui.removeAccounts(['B'])
  assert.equal(removed.removed, 1)
  assert.deepEqual(calls, ['save', 'delete'])
  assert.equal(ui.get('A').note, 'keep this')
  assert.equal(ui.get('B'), undefined)
  ui.applyRenewedCredentials({ ...rotation('late'), accountId: 'A', previous: account('A').credentials })
  assert.equal(ui.get('A').credentials.refreshToken, rotation('A').refreshToken)
})

test('automatic renewal skips Trash, including accounts and keys moved there while queued', async () => {
  const dispatched = []
  const pending = Promise.withResolvers()
  const { ui, keys, settings, ticks } = renderer({
    refreshAccountToken: async a => {
      dispatched.push(a.id)
      await pending.promise
      return { success: true, data: rotation(a.id, false) }
    },
    syncKeyEntry: async id => {
      dispatched.push(id)
      await pending.promise
      return { success: true, data: { ok: true } }
    }
  })
  ui.accounts = [{ ...account('T'), trashedAt: 1 }, account('B'), account('C')]
  keys.data = { keys: [{ id: 'K1', key: 'ksk_one' }, { id: 'K2', key: 'ksk_two' }] }
  settings.concurrency = settings.apiKeyRefreshConcurrency = 1
  settings.autoRefreshUsage = false
  settings.autoRefresh = true
  ui.startAutoRefresh()
  ticks[0]()
  const syncing = keys.syncAll('auto')
  const duplicate = keys.syncMany(['K2'])
  await settle()
  assert.deepEqual(dispatched.sort(), ['B', 'K1'])
  ui.setTrashed(['C'], true)
  keys.data = { keys: [keys.data.keys[0], { ...keys.data.keys[1], trashedAt: 2 }] }
  pending.resolve()
  assert.equal((await syncing).skipped, 1)
  assert.match((await duplicate).error, /syncing/)
  await settle()
  assert.deepEqual(dispatched, ['B', 'K1'])
})

test('same-tick account batch replacement only starts the last requested batch', async () => {
  const dispatched = []
  const { ui } = renderer({
    refreshAccountToken: async a => {
      dispatched.push(a.id)
      return { success: true, data: rotation(a.id, false) }
    }
  })
  ui.accounts = [account('B'), account('C')]
  const [first, second] = await Promise.all([
    ui.runBatch(['B'], 'refresh'),
    ui.runBatch(['C'], 'refresh')
  ])
  assert.equal(first.aborted, true)
  assert.equal(second.success, 1)
  assert.deepEqual(dispatched, ['C'])
})

test('late usage 401 can reuse a proxy rotation after the renderer has acknowledged it', async () => {
  const { store, refresh, service, proxy, renewal } = fixture()
  const original = store.getAccountData().accounts[1]
  refresh.resolve(rotation('first', false))
  await proxy.ensureToken(original)
  await store.setAccountData(renewal.mergeBackgroundRefreshes(store.getAccountData()))
  service.refreshAccountToken = () => assert.fail('must not rotate a consumed token')
  assert.equal((await renewal.refreshUsageCredentials(original)).refreshToken, rotation('first').refreshToken)
  const edited = store.getAccountData()
  edited.accounts[1].credentials = account('replacement').credentials
  await store.setAccountData(renewal.mergeBackgroundRefreshes(edited))
  await assert.rejects(renewal.refreshUsageCredentials(original), /credentials were replaced/)
})

test('late usage success and failure cannot overwrite a newer acknowledged rotation', async () => {
  const { store, refresh, service, renewal, events } = fixture()
  const success = Promise.withResolvers()
  const failure = Promise.withResolvers()
  const requests = [success, failure]
  const history = []
  const save = async data => {
    await store.setAccountData(renewal.mergeBackgroundRefreshes(structuredClone(data)))
    return { success: true }
  }
  const { ui } = renderer({
    checkAccountStatus: () => requests.shift().promise,
    recordUsagePoint: async (id, usage) => history.push([id, usage.current]),
    saveAccounts: save
  })
  ui.accounts = store.getAccountData().accounts
  const lateSuccess = ui.checkStatus('B')
  const lateFailure = ui.checkStatus('B')
  refresh.resolve(rotation('first', false))
  const first = await renewal.refreshUsageCredentials(ui.get('B'))
  ui.applyRenewedCredentials(events.shift().payload)
  service.refreshAccountToken = async () => rotation('second', false)
  await renewal.refreshBackgroundAccount(ui.get('B'), 'proxy')
  ui.applyRenewedCredentials(events.shift().payload)
  await save({ ...store.getAccountData(), accounts: ui.accounts })
  const current = { ...ui.get('B').credentials }
  success.resolve({ success: true, data: {
    ...first, email: account('B').email, usage: { current: 5, limit: 10 }, subscription: { type: 'Free' }
  } })
  await lateSuccess
  failure.resolve({ success: false, error: 'HTTP 401: invalid_grant' })
  await lateFailure
  assert.deepEqual(ui.get('B').credentials, current)
  assert.equal(ui.get('B').status, 'active')
  assert.equal(ui.get('B').lastError, undefined)
  assert.deepEqual(history, [['B', 5]])
  await save({ ...store.getAccountData(), accounts: ui.accounts })
  assert.equal(store.getAccountData().accounts[1].credentials.refreshToken, rotation('second').refreshToken)
})

test('late usage skips a replaced row and keeps a newer usage observation', async () => {
  const reply = Promise.withResolvers()
  const { ui } = renderer({
    checkAccountStatus: () => reply.promise,
    recordUsagePoint: () => assert.fail('discarded usage must not enter history')
  })
  ui.accounts = [account('B'), account('C')]
  const query = Promise.all([ui.checkStatus('B'), ui.checkStatus('C')])
  ui.accounts = [
    { ...account('B'), createdAt: 2, note: 'new record' },
    { ...account('C'), usage: { current: 9, limit: 10 } }
  ]
  reply.resolve({ success: true, data: { ...rotation('late'), usage: { current: 5, limit: 10 } } })
  await query
  assert.equal(ui.get('B').credentials.refreshToken, 'refresh-B')
  assert.equal(ui.get('C').usage.current, 9)
})

test('late manual refresh success and failure leave rotated, replaced and deleted rows intact', async () => {
  const success = Promise.withResolvers()
  const failure = Promise.withResolvers()
  const { ui } = renderer({
    refreshAccountToken: a => a.id.endsWith('fail') ? failure.promise : success.promise
  })
  const ids = ['old', 'old-fail', 'replaced', 'replaced-fail', 'deleted', 'same', 'normal', 'normal-fail']
  ui.accounts = ids.map(account)
  const requests = ids.map(id => ui.refreshToken(id))
  for (const accountId of ['old', 'old-fail', 'same']) {
    ui.applyRenewedCredentials({
      ...rotation('first'), accountId, previous: account(accountId).credentials, expiresAt: 123456
    })
    if (accountId !== 'same') {
      ui.applyRenewedCredentials({
        ...rotation('second'), accountId, previous: rotation('first'), expiresAt: 987654
      })
    }
  }
  ui.accounts = ui.accounts.filter(a => a.id !== 'deleted').map(a =>
    a.id.startsWith('replaced') ? { ...a, createdAt: 2, note: 'new record' } : a
  )
  const before = ui.accounts.slice(0, 5)
  success.resolve({ success: true, data: rotation('first') })
  failure.resolve({ success: false, error: 'HTTP 401: invalid_grant' })
  await Promise.all(requests)
  assert.deepEqual(ui.accounts.slice(0, 5), before)
  assert.equal(ui.get('deleted'), undefined)
  assert.equal(ui.get('normal').credentials.refreshToken, rotation('first').refreshToken)
  assert.equal(ui.get('normal-fail').status, 'expired')
})
