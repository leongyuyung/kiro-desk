import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { request } from 'node:http'
import { dirname, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { createPinia } from 'pinia'
import { createSSRApp, h, ref } from 'vue'
import { renderToString } from 'vue/server-renderer'

const model = 'claude-sonnet-4.5'
const apiA = 'ksk_SIM_ALPHA_ONLY'
const apiB = 'ksk_SIM_BRAVO_ONLY'
const apiC = 'ksk_SIM_CHARLIE_ONLY'
const localToken = 'synthetic-local-proxy-default'

function account(id, extras = {}) {
  return {
    id, email: `${id}@example.invalid`, idp: 'Google', status: 'active',
    credentials: {
      authMethod: 'social', accessToken: `access-${id}`, refreshToken: `refresh-${id}`,
      region: 'us-east-1', expiresAt: Date.now() + 3_600_000
    },
    subscription: { type: 'Pro' },
    usage: { current: 5, limit: 100, percentUsed: .05, lastUpdated: Date.now() },
    createdAt: Date.now(),
    ...extras
  }
}

async function post(port, path, payload, bearer, extra = {}) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}`, ...extra },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000)
  })
}

async function until(check, failure = 'Timed out waiting for the synthetic upstream to receive the request') {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return
    await delay(10)
  }
  throw new Error(failure)
}

export async function runScenarios({ backend: app, upstream, scenario, sandbox, availablePorts, settingsPath, settings }) {
  let accountInventory
  const accounts = [account('atlas', { groupIds: ['red'] }), account('beacon', { groupIds: ['blue'] }),
    account('cedar', { status: 'banned' }),
    account('delta', { usage: { current: 100, limit: 100 } }),
    account('ember', { trashedAt: Date.now(), groupIds: ['red'] })]
  await app.setAccountData({ version: 1, accounts, activeAccountId: 'atlas' })
  const createKey = (token, region) => app.addKey(token, 'Synthetic key', region).keys.at(-1).id
  const keyA = createKey(apiA, 'us-east-1')
  const keyB = createKey(apiB, 'eu-central-1')
  const keyC = createKey(apiC, 'us-east-1')
  const [krs, cps, proxy] = await availablePorts(3)
  await app.configureGateway({ ports: { krs, cps } })
  const configure = (patch) => app.applyProxyConfig(app.saveProxyConfig(patch))
  await configure({
    port: proxy, allowLan: false, apiKey: localToken, requireApiKey: true, autoStart: false,
    accountSource: 'account', accountMode: 'roundRobin', endpoint: 'amazonq',
    managedToolExecution: false, heartbeatEnabled: false, retryEnabled: true, maxRetries: 1, retryDelayMs: 0
  })
  assert.equal((await app.startProxy()).running, true)

  const callsFor = (content) => upstream.calls.filter((call) => call.content === content)
  const gateway = (fixture) => post(krs, '/v1/responses', { fixture, profileArn: 'synthetic-arn' }, 'synthetic-ide')
  const chat = (message, bearer = localToken, options = {}) => post(proxy, '/v1/chat/completions', {
    model, messages: [{ role: 'user', content: message }], ...options
  }, bearer)
  async function reply(response) {
    const json = await response.json()
    assert.equal(response.status, 200, JSON.stringify(json))
    return json.choices[0].message.content
  }

  await scenario('IDE account switching, token rotation and rollback', async () => {
    for (const original of accounts.slice(0, 2)) {
      const result = await app.switchAccount({ accountId: original.id, provider: original.idp, ...original.credentials })
      assert.equal(result.verified, true)
      assert.ok(resolve(result.tokenPath).startsWith(resolve(sandbox) + sep))
      assert.equal((await app.readKiroAuthToken()).refreshToken, `rotated-${original.credentials.refreshToken}`)
    }
    const prior = await app.readKiroAuthToken()
    upstream.setBehavior(({ refreshToken }) => refreshToken === accounts[0].credentials.refreshToken
      ? { status: 400, error: { error: 'invalid_grant' } } : {})
    await assert.rejects(() => app.switchAccount({ accountId: 'atlas', provider: 'Google', ...accounts[0].credentials }))
    assert.deepEqual(await app.readKiroAuthToken(), prior)
    return { successfulChanges: 2, failedRefreshPreservedLastTokenFile: true }
  })

  if (process.platform !== 'darwin') {
    await scenario('CLI switches managed credentials in an isolated SQLite store', async () => {
      const { dbPath } = app.kiroCliDb()
      assert.ok(resolve(dbPath).startsWith(resolve(sandbox) + sep))
      await mkdir(dirname(dbPath), { recursive: true })
      const db = new DatabaseSync(dbPath)
      try {
        db.exec('CREATE TABLE auth_kv(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE state(key TEXT PRIMARY KEY, value TEXT);')
        const token = () => JSON.parse(db.prepare('SELECT value FROM auth_kv WHERE key = ?').get('kirocli:social:token').value)
        for (const original of accounts.slice(0, 2)) {
          const result = await app.loginAccountToCli({ accountId: original.id, provider: original.idp, ...original.credentials })
          assert.equal(result.dbPath, dbPath)
          assert.equal(token().refresh_token, `rotated-${original.credentials.refreshToken}`)
          const profile = db.prepare('SELECT value FROM state WHERE key = ?').get('api.codewhisperer.profile')
          assert.equal(JSON.parse(profile.value).profile_name, 'Social_Default_Profile')
        }
        const prior = token()
        upstream.setBehavior(({ refreshToken }) => refreshToken === accounts[0].credentials.refreshToken
          ? { status: 400, error: { error: 'invalid_grant' } } : {})
        await assert.rejects(() => app.loginAccountToCli({ accountId: 'atlas', provider: 'Google', ...accounts[0].credentials }))
        assert.deepEqual(token(), prior)
        return { switchedAccounts: 2, socialProfileVerifiedInSqlite: true, failedRefreshPreservedPriorSqliteCredential: true }
      } finally {
        db.close()
      }
    })
  }

  await scenario('Gateway enable, selected key routing and CPS translation', async () => {
    assert.equal((await app.enableGateway(keyA)).running, true)
    assert.equal((await gateway('initial')).status, 200)
    const [first] = callsFor('initial')
    assert.equal(first.bearer, apiA)
    assert.equal(first.tokenType, 'API_KEY')
    assert.equal(first.hasProfile, false)
    const selected = await app.selectKey(keyB)
    assert.equal(selected.status.activeKeyId, keyB)
    assert.equal(selected.status.lastForwardedKeyId, keyA)
    assert.equal((await gateway('next')).status, 200)
    assert.equal(callsFor('next')[0].bearer, apiB)
    assert.equal(callsFor('next')[0].host, 'runtime.eu-central-1.kiro.dev')
    const response = await post(cps, '/', {}, 'synthetic-ide', { 'x-amz-target': 'Kiro.ListAvailableModels' })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { models: [] })
    assert.equal(upstream.calls.at(-1).bearer, apiB)
    assert.equal(upstream.calls.at(-1).host, 'management.eu-central-1.kiro.dev')
    assert.equal((await app.getGatewayStatus()).lastForwardedKeyId, keyB)
    return { selectedVsForwardedDistinguished: true, authReplaced: true, profileRemoved: true, runtimeAndManagementPorts: true }
  })

  await scenario('Gateway retries temporary errors and skips quota exhaustion', async () => {
    app.setGatewayRetryPolicy(true, [429, 503], 3, 1)
    const counts = new Map()
    upstream.setBehavior(({ content }) => {
      counts.set(content, (counts.get(content) ?? 0) + 1)
      if (content === 'throttle' && counts.get(content) < 3) return { status: 429, error: { reason: 'THROTTLED' } }
      if (content === 'quota') return { status: 429, error: { error: { code: 'credit_balance_exhausted' } } }
      return {}
    })
    assert.equal((await gateway('throttle')).status, 200)
    assert.equal((await gateway('quota')).status, 429)
    assert.equal(counts.get('throttle'), 3)
    assert.equal(counts.get('quota'), 1)
    const stats = app.getGatewayStats()
    assert.equal(stats[keyA].requests, 1)
    assert.equal(stats[keyB].requests, 5)
    assert.equal(stats[keyB].failed, 3)
    return { temporaryAttempts: 3, quotaAttempts: 1, separateStatistics: true }
  })

  await scenario('Gateway snapshots the key and region together before reading a request body', async () => {
    await app.selectKey(keyA)
    const req = request({
      hostname: '127.0.0.1', port: krs, method: 'POST', path: '/v1/responses',
      headers: { expect: '100-continue', 'content-type': 'application/json' }
    })
    req.setTimeout(3000, () => req.destroy(new Error('Delayed request timed out')))
    const complete = once(req, 'response')
    req.flushHeaders()
    try {
      await once(req, 'continue')
      await app.selectKey(keyB)
      req.end(JSON.stringify({ fixture: 'slow-upload' }))
      const [response] = await complete
      assert.equal(response.statusCode, 200)
      response.resume()
      assert.equal(callsFor('slow-upload')[0].bearer, apiA)
      assert.equal(callsFor('slow-upload')[0].host, 'runtime.us-east-1.kiro.dev')
    } finally {
      req.destroy()
    }
    return { inFlightBodyKeptItsOriginalKeyAndRegion: true }
  })

  await scenario('Gateway active deletion guards and in-flight key snapshot', async () => {
    assert.throws(() => app.deleteKey(keyB))
    assert.throws(() => app.setKeysTrashed([keyB], true))
    upstream.setBehavior(({ content }) => content === 'inflight-gateway' ? { delay: 100 } : {})
    const pending = gateway('inflight-gateway')
    await until(() => callsFor('inflight-gateway').length === 1)
    await app.selectKey(keyA)
    app.deleteKey(keyB)
    assert.equal((await pending).status, 200)
    assert.equal(callsFor('inflight-gateway')[0].bearer, apiB)
    assert.equal(app.getGatewayStats()[keyB], undefined)
    assert.equal((await gateway('after-delete')).status, 200)
    assert.equal(callsFor('after-delete')[0].bearer, apiA)
    return { activeDeleteAndTrashRefused: true, inFlightKeptItsKey: true, deletedStatisticsDidNotReappear: true }
  })

  await scenario('Gateway rejects keys in Trash and restores IDE endpoints on disable', async () => {
    app.setKeysTrashed([keyC], true)
    try {
      try {
        await assert.rejects(() => app.selectKey(keyC))
        assert.equal((await app.getGatewayStatus()).activeKeyId, keyA)
      } finally {
        await app.disableGateway()
      }
      await assert.rejects(() => app.enableGateway(keyC))
      assert.equal(app.gatewayRunning(), false)
      await assert.rejects(() => gateway('gateway-stopped'))
      const restored = JSON.parse(await readFile(settingsPath, 'utf8'))
      assert.equal(restored['editor.fontSize'], settings['editor.fontSize'])
      assert.deepEqual(restored['codewhisperer.config.krsEndpoints'], [])
      assert.deepEqual(restored['codewhisperer.config.cpsEndpoints'], [])
    } finally {
      app.setKeysTrashed([keyC], false)
    }
    return { trashedKeyNotRoutable: true, endpointsRestored: true, listenersStopped: true }
  })

  await scenario('Proxy account round robin, concurrency and quota preference', async () => {
    const sequential = []
    for (let i = 0; i < 4; i++) sequential.push(await reply(await chat(`account-seq-${i}`)))
    assert.equal(sequential[0], sequential[2])
    assert.equal(sequential[1], sequential[3])
    assert.notEqual(sequential[0], sequential[1])
    const concurrent = await Promise.all(Array.from({ length: 8 }, (_, i) => chat(`account-concurrent-${i}`).then(reply)))
    assert.equal(concurrent.filter((text) => text === 'Reply from access-atlas').length, 4)
    assert.equal(concurrent.filter((text) => text === 'Reply from access-beacon').length, 4)
    assert.ok(!upstream.calls.some((call) => /access-(cedar|delta|ember)/.test(call.bearer)))
    const stats = app.proxyUsage()
    assert.deepEqual(stats.map((item) => [item.accountId, item.requests]).sort(), [['atlas', 6], ['beacon', 6]])
    assert.ok(stats.every((item) => item.credits === 1.5))
    return { sequential: 4, concurrent: 8, selectedAccounts: 2, meteredAccountCreditsEach: 1.5 }
  })

  await scenario('Proxy account groups, active removal and source change to API Keys', async () => {
    await configure({ accountSource: 'account', accountMode: 'group', groupIds: ['red'] })
    assert.equal(await reply(await chat('red-group')), 'Reply from access-atlas')
    assert.equal((await app.deleteAccountData(['atlas'])).accounts.activeAccountId, null)
    const denied = await chat('removed-selected-account')
    assert.equal(denied.status, 503)
    assert.equal(callsFor('removed-selected-account').length, 0)
    await configure({ accountSource: 'apiKey', accountMode: 'roundRobin' })
    const observed = []
    for (let i = 0; i < 4; i++) observed.push(await reply(await chat(`api-seq-${i}`)))
    assert.equal(new Set(observed).size, 2)
    assert.equal(observed[0], observed[2])
    assert.equal(observed[1], observed[3])
    assert.ok(upstream.calls.filter((call) => call.content.startsWith('api-seq-')).every((call) => call.bearer.startsWith('ksk_SIM_') && !call.hasProfile))
    return { groupFiltered: true, removedAccountStoppedRouting: true, apiKeyRotation: 4, sourcesNotMixed: true }
  })

  await scenario('Proxy concurrent expired account requests share one credential refresh', async () => {
    const expired = account('flare')
    expired.credentials.expiresAt = Date.now() - 1000
    const data = app.getAccountData()
    await app.setAccountData({ ...data, accounts: [...data.accounts, expired] })
    await configure({ accountSource: 'account', accountMode: 'selected', accountIds: [expired.id] })
    upstream.setBehavior(({ refreshToken }) => refreshToken === expired.credentials.refreshToken ? { delay: 30 } : {})
    const responses = await Promise.all(Array.from({ length: 6 }, (_, i) => chat(`account-refresh-${i}`).then(reply)))
    assert.ok(responses.every((text) => text === 'Reply from refreshed-refresh-flare'))
    assert.equal(upstream.calls.filter((call) => call.refreshToken === expired.credentials.refreshToken).length, 1)
    const persisted = app.getAccountData().accounts.find((entry) => entry.id === expired.id)
    assert.equal(persisted.credentials.refreshToken, 'rotated-refresh-flare')
    return { concurrentRequests: 6, refreshCalls: 1, rotatedTokenPersisted: true }
  })

  await scenario('Proxy API Key group selection and credit preference', async () => {
    app.setKeyGroups([
      { id: 'red', name: 'Synthetic red', order: 0 },
      { id: 'blue', name: 'Synthetic blue', order: 1 }
    ])
    app.setKeysGroup([keyA], ['red'])
    app.setKeysGroup([keyC], ['blue'])
    await configure({ accountSource: 'apiKey', accountMode: 'group', keyGroupIds: ['blue'] })
    assert.equal(await reply(await chat('blue-keys')), `Reply from ${apiC}`)
    const data = app.getKeyData()
    const exhausted = data.keys.find((entry) => entry.id === keyA)
    exhausted.usedCredits = 100
    exhausted.totalCredits = 100
    app.setKeyData(data)
    try {
      await configure({ accountMode: 'roundRobin' })
      for (let i = 0; i < 2; i++) assert.equal(await reply(await chat(`available-credits-${i}`)), `Reply from ${apiC}`)
    } finally {
      const restored = app.getKeyData()
      const entry = restored.keys.find((candidate) => candidate.id === keyA)
      delete entry.usedCredits
      delete entry.totalCredits
      app.setKeyData(restored)
    }
    return { namedGroupTested: true, knownExhaustedKeyWasSkipped: true }
  })

  await scenario('Proxy API Key same-key retry, exhausted-key fallback and post-output failure', async () => {
    await configure({ accountSource: 'apiKey', accountMode: 'selected', keyIds: [keyA], retryEnabled: true })
    upstream.setBehavior(({ content }) => content === 'proxy-retry' && callsFor('proxy-retry').length === 1 ? { status: 503 } : {})
    assert.equal(await reply(await chat('proxy-retry')), `Reply from ${apiA}`)
    assert.equal(callsFor('proxy-retry').length, 2)
    upstream.setBehavior(({ content, bearer }) => content === 'proxy-output' && bearer === apiA ? { partialFailure: true } : {})
    const partial = await chat('proxy-output', localToken, { stream: true })
    const stream = await partial.text()
    assert.ok(stream.includes(`Reply from ${apiA}`), stream)
    assert.equal(callsFor('proxy-output').length, 1)
    await configure({ accountMode: 'roundRobin', retryEnabled: false })
    let fellBack = false
    upstream.setBehavior(({ content, bearer }) => content.startsWith('proxy-fallback-') && bearer === apiA
      ? { status: 402, error: { message: 'quota exhausted' } } : {})
    for (let i = 0; i < 2; i++) {
      const id = `proxy-fallback-${i}`
      assert.equal(await reply(await chat(id)), `Reply from ${apiC}`)
      if (callsFor(id).length === 2) fellBack = true
    }
    assert.ok(fellBack, 'No quota-exhausted credential fell back to a second key')
    return { transientRetriedSameKey: true, quotaFallbackWithRetryOff: true, partialOutputWasNotReplayed: true }
  })

  await scenario('Proxy per-client credit quota, disabling and separate statistics', async () => {
    const limited = app.createProxyKey({ name: 'Limited synthetic client', creditLimit: 0.25 })
    const other = app.createProxyKey({ name: 'Independent synthetic client' })
    await reply(await chat('limited-first', limited.key))
    assert.equal((await chat('limited-second', limited.key)).status, 429)
    assert.equal(callsFor('limited-second').length, 0)
    await reply(await chat('other-first', other.key))
    assert.equal(app.proxyKeyUsage(limited.id).total.credits, .25)
    assert.equal(app.proxyKeyUsage(other.id).total.credits, .25)
    app.updateProxyKey(other.id, { enabled: false })
    assert.equal((await chat('other-disabled', other.key)).status, 401)
    assert.equal(callsFor('other-disabled').length, 0)
    return { meteredClientCredits: .25, rejectedQuotaAndDisabledBeforeUpstream: true, clientStatisticsIsolated: true }
  })

  await scenario('Proxy credit limits admit in-flight requests before the next request is checked', async () => {
    const client = app.createProxyKey({ name: 'Concurrent limited synthetic client', creditLimit: .25 })
    upstream.setBehavior(({ content }) => content.startsWith('concurrent-credit-') ? { delay: 65 } : {})
    await Promise.all([chat('concurrent-credit-one', client.key).then(reply), chat('concurrent-credit-two', client.key).then(reply)])
    assert.equal(app.proxyKeyUsage(client.id).total.credits, .5)
    assert.equal((await chat('concurrent-credit-denied', client.key)).status, 429)
    assert.equal(callsFor('concurrent-credit-denied').length, 0)
    return { admittedConcurrently: 2, configuredCreditLimit: .25, settledUsage: .5, nextRequestDenied: true }
  })

  await scenario('Proxy deletes an in-flight client key without resurrecting its usage', async () => {
    const client = app.createProxyKey({ name: 'Temporary synthetic client' })
    upstream.setBehavior(({ content }) => content === 'inflight-proxy' ? { delay: 100 } : {})
    const pending = chat('inflight-proxy', client.key)
    await until(() => callsFor('inflight-proxy').length === 1)
    app.deleteProxyKey(client.id)
    await reply(await pending)
    assert.equal((await chat('deleted-proxy', client.key)).status, 401)
    assert.equal(callsFor('deleted-proxy').length, 0)
    assert.equal(app.proxyKeyUsage(client.id).total.requests, 0)
    return { activeRequestCompleted: true, deletedKeyRejected: true, deletedStatisticsDidNotReappear: true }
  })

  await scenario('Proxy promotion retains in-flight usage on the same client credential', async () => {
    const client = app.createProxyKey({ name: 'Promoted synthetic client' })
    upstream.setBehavior(({ content }) => content === 'promote-proxy' ? { delay: 100 } : {})
    const pending = chat('promote-proxy', client.key)
    await until(() => callsFor('promote-proxy').length === 1)
    app.setDefaultProxyKey(client.id)
    await reply(await pending)
    const promoted = app.listProxyKeys().find((entry) => entry.key === client.key)
    assert.ok(promoted)
    assert.equal(promoted.total.credits, .25)
    assert.equal(app.proxyKeyUsage(client.id).total.requests, 0)
    return { attributedToSameCredentialAfterPromotion: true }
  })

  await scenario('Account text import validates concurrently, deduplicates and persists', async () => {
    const wrap = async (run) => {
      try {
        return { success: true, data: await run() }
      } catch (error) {
        return { success: false, error: error.message }
      }
    }
    globalThis.__kiroSimulationWindow.api = {
      loadAccounts: () => wrap(() => app.getAccountData()),
      saveAccounts: (data) => wrap(() => app.setAccountData(data)),
      deleteAccounts: (ids) => wrap(() => app.deleteAccountData(ids)),
      verifyCredentials: (input) => wrap(() => app.verifyCredentials(input)),
      switchAccount: (input) => wrap(() => app.switchAccount(input)),
      checkAccountStatus: (entry) => wrap(() => app.checkAccountStatus(entry)),
      recordUsagePoint: (id, usage) => wrap(() => app.appendUsagePoint(id, usage)),
      abortStaleRefreshTaskLogs: (ids) => wrap(() => app.abortStaleRefreshTaskLogs(ids)),
      listRefreshTaskLogs: () => wrap(() => app.getRefreshTaskLogs()),
      upsertRefreshTaskLog: (entry) => wrap(() => app.upsertRefreshTaskLog(entry)),
      getActiveKiroToken: () => wrap(() => app.readKiroAuthToken()),
      getKiroCliActive: () => wrap(() => null)
    }
    upstream.setBehavior(({ bearer, refreshToken }) => {
      if (refreshToken === 'import-invalid') return { status: 400, error: { error: 'invalid_grant' } }
      if (bearer.startsWith('refreshed-import-shared-')) {
        return { userInfo: { email: 'dedup@example.invalid', userId: 'import-identity-one' } }
      }
      if (bearer === 'refreshed-import-other') {
        return { userInfo: { email: 'other-import@example.invalid', userId: 'import-identity-two' } }
      }
      return {}
    })
    const input = ['import-shared-first', 'import-shared-second', 'import-other', 'import-invalid']
      .map((refreshToken) => ({ refreshToken, provider: 'Google' }))
    const parsed = app.parseImportContent(JSON.stringify(input))
    assert.equal(parsed.items.length, 4)
    const store = app.useAccountsStore(createPinia())
    await store.load()
    accountInventory = store
    const added = await store.importItems(parsed.items)
    assert.deepEqual([added.success, added.skipped, added.failed], [2, 1, 1])
    const reimported = await store.importItems(parsed.items.slice(0, 3))
    assert.deepEqual([reimported.success, reimported.skipped, reimported.failed], [0, 3, 0])
    const persisted = app.getAccountData().accounts
    assert.equal(persisted.filter((entry) => entry.email === 'dedup@example.invalid').length, 1)
    assert.equal(persisted.filter((entry) => entry.email === 'other-import@example.invalid').length, 1)
    return { added: 2, initialDuplicates: 1, invalid: 1, reimportDuplicates: 3 }
  })

  await scenario('API Key bulk import skips duplicate and invalid values', async () => {
    const candidate = 'ksk_SIM_DELTA_IMPORT_ONLY'
    const imported = app.importKeys([apiA, candidate, candidate, 'invalid-key'].join('\n'), 'eu-central-1')
    assert.deepEqual([imported.added, imported.skipped, imported.invalid], [1, 2, 1])
    assert.equal(app.getKeyData().keys.filter((entry) => entry.key === candidate).length, 1)
    return { added: 1, duplicateRows: 2, invalid: 1 }
  })

  await scenario('Bulk selection follows filter results and retains earlier selections explicitly', async () => {
    const results = ref([{ id: 'one' }, { id: 'two' }, { id: 'three' }])
    const selectedIds = ref([])
    const instance = createSSRApp({
      setup() {
        const selection = app.useListSelection({ selectedIds, items: () => results.value })
        selection.toggleSelect('one', true)
        assert.equal(selection.someVisibleSelected.value, true)
        selection.toggleSelectVisible(true)
        assert.equal(selection.allVisibleSelected.value, true)
        results.value = [{ id: 'two' }, { id: 'three' }]
        assert.equal(selection.visibleSelectedCount.value, 2)
        assert.equal(selectedIds.value.length, 3)
        selection.toggleSelectVisible(false)
        assert.deepEqual(selectedIds.value, ['one'])
        assert.equal(selection.visibleSelectedCount.value, 0)
        return () => h('span', 'selection checked')
      }
    })
    assert.equal(await renderToString(instance), '<span>selection checked</span>')
    return { selectsEveryMatchingResult: true, filteringPreservesEarlierSelections: true, unselectOnlyMatchingResults: true }
  })

  await scenario('Account bulk group, notes, query, refresh, trash and restore', async () => {
    const store = accountInventory
    const chosen = store.liveAccounts.filter((entry) => ['dedup@example.invalid', 'other-import@example.invalid'].includes(entry.email))
    assert.equal(chosen.length, 2)
    const ids = chosen.map((entry) => entry.id)
    const group = store.addGroup('Synthetic batch')
    assert.ok(group)
    assert.equal(store.renameGroup(group.id, 'Synthetic review'), null)
    assert.equal(store.setNoteForAccounts(ids, 'Synthetic bulk selection'), 2)
    assert.equal(store.setGroupForAccounts(ids, [group.id]), 2)
    assert.ok(app.getAccountData().accounts.filter((entry) => ids.includes(entry.id)).every((entry) => entry.groupIds.includes(group.id)))
    store.applyFilter({ groupIds: [group.id], queries: ['synthetic bulk selection', 'no-matching-result'] })
    assert.deepEqual(store.filtered.map((entry) => entry.id).sort(), [...ids].sort())
    assert.equal(store.batchQuery.missing.length, 1)
    upstream.setBehavior(({ bearer }) => {
      if (bearer.startsWith('refreshed-import-shared-')) return { userInfo: { email: 'dedup@example.invalid', userId: 'import-identity-one' } }
      if (bearer === 'refreshed-import-other') return { userInfo: { email: 'other-import@example.invalid', userId: 'import-identity-two' } }
      return {}
    })
    const refreshed = await store.runBatch(ids, 'check')
    assert.deepEqual([refreshed.success, refreshed.failed], [2, 0])
    assert.equal(store.tasks.usage.running, false)
    assert.equal((await store.switchTo(ids[0])).ok, true)
    assert.ok(store.setTrashed(ids, true).error, 'The active IDE account must not be moved to trash')
    assert.equal((await store.switchTo('beacon')).ok, true)
    store.selectedIds = ids
    assert.deepEqual(store.setTrashed(ids, true), { changed: 2 })
    assert.equal(store.selectedIds.length, 0)
    assert.equal(store.filtered.length, 0)
    store.trashView = true
    assert.equal(store.filtered.length, 2)
    assert.deepEqual(store.setTrashed(ids, false), { changed: 2 })
    await until(() => store.filtered.length === 0, 'Restored accounts did not leave the Trash results')
    store.trashView = false
    assert.equal(store.filtered.length, 2)
    store.removeGroup(group.id)
    assert.ok(ids.every((id) => !store.get(id).groupIds?.includes(group.id)))
    return { groupAssignments: 2, bulkRefreshSucceeded: 2, protectedActiveAccount: true, movedToTrash: 2, restored: 2 }
  })

  await scenario('Account backup excludes sensitive credentials and split export remains importable', async () => {
    const entries = accountInventory.liveAccounts.filter((entry) => ['dedup@example.invalid', 'other-import@example.invalid'].includes(entry.email))
    const fixture = entries.map((entry) => ({
      ...entry,
      nickname: 'Demo',
      password: 'synthetic-password-marker',
      credentials: { ...entry.credentials, clientSecret: 'synthetic-client-secret-marker' }
    }))
    const backup = app.buildExportContent('json', fixture, { includeCredentials: false, appVersion: '1.0.0' })
    const stored = JSON.parse(backup)
    assert.equal(stored.accounts.length, 2)
    assert.ok(stored.accounts.every((entry) => !entry.password && !entry.credentials.accessToken
      && !entry.credentials.refreshToken && !entry.credentials.clientSecret))
    const split = app.buildSplitBundle('json', fixture, { includeCredentials: true })
    const exported = split.files
    assert.equal(exported.length, 3)
    assert.equal(new Set(exported.map((entry) => entry.name)).size, 3)
    const batch = exported.find((entry) => entry.name === 'all.json')
    assert.ok(batch)
    const restored = accountInventory.importFullData(app.parseImportContent(batch.content).fullData)
    assert.equal(restored.skipped, 2)
    return { redactedSecretsInBackup: true, splitFiles: 3, backupReimportDuplicates: 2 }
  })

  await scenario('API Key bulk group, notes, trash and region-aware export round-trip', async () => {
    const ids = [keyA, keyC]
    await app.updateKeyRegion(keyC, 'eu-central-1')
    app.setKeysGroup(ids, ['red', 'blue'])
    app.setKeysNote(ids, 'Synthetic bulk note')
    const entries = () => app.getKeyData().keys.filter((entry) => ids.includes(entry.id))
    assert.ok(entries().every((entry) => entry.groupIds.length === 2 && entry.note === 'Synthetic bulk note'))
    app.setKeysTrashed(ids, true)
    assert.ok(entries().every((entry) => entry.trashedAt))
    app.setKeysTrashed(ids, false)
    assert.ok(entries().every((entry) => !entry.trashedAt))
    const targets = entries()
    const regional = app.buildApiKeyExportContent('keyRegion', targets)
    const bare = app.buildApiKeyExportContent('key', targets)
    assert.deepEqual(bare.trim().split('\n'), targets.map((entry) => entry.key))
    for (const id of ids) app.deleteKey(id)
    const result = app.importKeys(regional, 'eu-west-1')
    assert.equal(result.added, 2)
    for (const entry of targets) assert.equal(result.data.keys.find((key) => key.key === entry.key).region, entry.region)
    return { grouped: 2, notesUpdated: 2, restored: 2, regionalExportRoundTrip: 2, plainExportEntries: 2 }
  })
}
