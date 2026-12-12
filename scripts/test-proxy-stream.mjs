// Run with node --test scripts/test-proxy-stream.mjs. The proxy listens on loopback
// with synthetic keys, in-memory storage and a scripted upstream event stream.
import assert from 'node:assert/strict'
import * as http from 'node:http'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/main/proxyServer.ts', import.meta.url))],
  write: false, bundle: true, platform: 'node', packages: 'external', format: 'cjs',
  plugins: [{
    name: 'isolated-proxy',
    setup(plugin) {
      const filter = /^\.\/(store|net|logger|kiroChat|kiroAuth|kiroEndpoints|kiroWebSearch|proxyClients|proactiveRenewal)$/
      plugin.onResolve({ filter }, ({ path }) => ({ path, external: true }))
    }
  }]
})
const load = new Function('module', 'require', outputFiles[0].text)

function frame(type, data, kind = 'event') {
  function header(name, value) {
    const size = Buffer.alloc(2)
    size.writeUInt16BE(Buffer.byteLength(value))
    return Buffer.concat([Buffer.from([name.length]), Buffer.from(name), Buffer.from([7]), size, Buffer.from(value)])
  }
  const headers = Buffer.concat([header(':message-type', kind), header(':' + kind + '-type', type)])
  const payload = Buffer.from(JSON.stringify(data))
  const bytes = Buffer.concat([Buffer.alloc(12), headers, payload, Buffer.alloc(4)])
  bytes.writeUInt32BE(bytes.length, 0)
  bytes.writeUInt32BE(headers.length, 4)
  bytes.writeUInt32BE(crc32(bytes.subarray(0, 8)), 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(0, -4)), bytes.length - 4)
  return bytes
}
const text = content => frame('assistantResponseEvent', { content })
const tool = (name, input) => frame('toolUseEvent', { toolUseId: 'call-1', name, input, stop: true })
const search = tool('web_search', { query: 'fixture' })
const metering = usage => frame('meteringEvent', { usage })
const context = contextUsagePercentage => frame('contextUsageEvent', { contextUsagePercentage })
const exception = frame('ServiceUnavailableException', { message: 'fixture failed' }, 'exception')

async function fixture(t, replies, config = {}) {
  const calls = []
  const searches = []
  let server
  let usageStore
  const mocks = {
    http: { ...http, createServer: listener => (server = http.createServer(listener)) },
    'electron-store': class {
      constructor({ name, defaults }) {
        this.data = structuredClone(defaults)
        if (name === 'kiro-proxy-usage') usageStore = this
      }
      get(name) { return this.data[name] }
      set(update) { Object.assign(this.data, update) }
    },
    './logger': { log() {} },
    './store': {
      getProxyConfig: () => ({
        port: 0, allowLan: false, accountSource: 'apiKey', accountMode: 'roundRobin',
        requireApiKey: true, apiKey: 'sk-synthetic', defaultKeyName: 'Synthetic',
        logRequests: true, retryEnabled: true, maxRetries: 1, retryDelayMs: 0,
        managedToolExecution: true, heartbeatEnabled: false, defaultModel: 'auto', ...config
      }),
      getProxyApiKeys: () => [{ id: 'other', key: 'sk-other', name: 'Other', enabled: true }],
      getProxyModels: () => ({ models: [{ modelId: 'auto', maxInputTokens: 200_000 }] }),
      readLegacyProxyUsage: () => ({ accounts: [], keys: {} }),
      clearLegacyProxyUsage() {},
      viewKeyData: () => ({ keys: ['A', 'B'].map(id => ({ id, note: id, key: 'ksk_fixture_' + id })) })
    },
    './kiroChat': {
      apiKeyHeaders: () => ({}),
      apiKeyChatEndpoint: () => 'http://127.0.0.1/fixture'
    },
    './kiroWebSearch': {
      kiroWebSearch: async query => { searches.push(query); return [] },
      formatSearchResults: () => 'fixture result'
    },
    './net': {
      async httpStream(_, { body, signal }) {
        const reply = replies[calls.length]
        calls.push(JSON.parse(body))
        if (typeof reply === 'number') return { ok: false, status: reply, text: async () => 'fixture error' }
        assert.ok(reply, 'unexpected upstream request')
        const stream = typeof reply === 'function' ? reply(signal) : ReadableStream.from(reply)
        return { ok: true, status: 200, body: stream }
      }
    },
    './kiroAuth': {}, './kiroEndpoints': {}, './proxyClients': {}, './proactiveRenewal': {}
  }
  const mod = { exports: {} }
  load(mod, name => Object.hasOwn(mocks, name) ? mocks[name] : require(name))
  const proxy = mod.exports
  await proxy.startProxy()
  t.after(() => proxy.stopProxy())

  async function request(path, body, key = 'sk-synthetic', signal) {
    const req = http.request({
      hostname: '127.0.0.1', port: server.address().port, path, agent: false, signal,
      method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + key }
    })
    const response = new Promise((resolve, reject) => req.once('response', resolve).once('error', reject))
    req.end(body ? JSON.stringify(body) : undefined)
    const res = await response
    let raw = ''
    for await (const chunk of res.setEncoding('utf8')) raw += chunk
    return { status: res.statusCode, data: body?.stream ? raw : JSON.parse(raw) }
  }
  function chat(stream = false, signal) {
    return request('/v1/chat/completions', {
      model: 'auto', stream, messages: [{ role: 'user', content: 'hello' }],
      tools: [{ type: 'function', function: { name: 'sample', parameters: { type: 'object' } } }]
    }, 'sk-synthetic', signal)
  }
  function keyTotals() {
    proxy.flushProxyData()
    return usageStore.get('keys').default.total
  }
  return { proxy, chat, request, calls, searches, keyTotals }
}

test('a non-streaming retry discards failed text, reasoning and tool calls', async t => {
  const { chat, proxy, calls } = await fixture(t, [
    [text('stale'), frame('reasoningContentEvent', { text: 'stale' }), tool('sample', {}), exception],
    [text('fresh')]
  ])
  const { status, data } = await chat()
  assert.equal(status, 200)
  assert.deepEqual(data.choices[0].message, { role: 'assistant', content: 'fresh' })
  assert.equal(calls.length, 2)
  const [entry] = proxy.proxyLogs()
  assert.deepEqual(entry.streamEvents, { text: 1, thinking: 0, toolCalls: 0, searchCalls: 0 })
  assert.deepEqual(entry.outputTypes, ['text'])
})

test('retry drops truncated output but retains previously metered usage exactly once', async t => {
  const { chat, calls, proxy, keyTotals } = await fixture(t, [
    [text('a'), metering(0.5), context(1), text('tail').subarray(0, -1)],
    [text('b'), metering(0.75), context(2)]
  ], { defaultKeyCreditLimit: 1 })
  const { data, status } = await chat()
  assert.equal(status, 200)
  assert.equal(data.choices[0].message.content, 'b')
  assert.deepEqual(data.usage, { prompt_tokens: 6000, completion_tokens: 1, total_tokens: 6001 })
  assert.equal(calls.length, 2)
  assert.equal(proxy.proxyStatus().credits, 1.25)
  assert.equal(proxy.proxyStatus().requests, 1)
  assert.equal(proxy.proxyLogs()[0].credits, 1.25)
  assert.deepEqual(proxy.proxyUsage().map(u => [u.accountId, u.requests, u.failed, u.credits]), [
    ['A', 2, 1, 1.25]
  ])
  assert.deepEqual(keyTotals(), {
    requests: 1, failed: 0, credits: 1.25, inputTokens: 6000, outputTokens: 1
  })
  assert.equal((await chat()).status, 429)
})

test('failed metering stays with the original member after failover', async t => {
  const { chat, proxy, keyTotals } = await fixture(t, [
    [metering(0.25), metering(0.25), exception],
    [text('done'), metering(0.75), context(2)]
  ], { maxRetries: 0 })
  assert.equal((await chat()).status, 200)
  assert.deepEqual(proxy.proxyUsage().map(u => [u.accountId, u.failed, u.credits, u.inputTokens]), [
    ['A', 1, 0.5, 0], ['B', 0, 0.75, 4000]
  ])
  assert.equal(keyTotals().credits, 1.25)
})

test('a terminal SSE failure logs only observed usage, without re-counting the member', async t => {
  const { chat, proxy, keyTotals, calls } = await fixture(t, [[text('partial'), metering(0.5), exception]])
  assert.match((await chat(true)).data, /fixture failed/)
  assert.equal(calls.length, 1)
  assert.equal(proxy.proxyStatus().credits, 0.5)
  assert.deepEqual(proxy.proxyUsage().map(u => [u.requests, u.failed, u.credits]), [[1, 1, 0.5]])
  assert.deepEqual(keyTotals(), { requests: 1, failed: 1, credits: 0.5, inputTokens: 0, outputTokens: 0 })
})

test('a pre-flush managed search from a failed attempt is never executed', async t => {
  const { chat, calls, searches } = await fixture(t, [[search, exception], [text('fresh')], [text('extra')]])
  const { data } = await chat(true)
  assert.match(data, /fresh/)
  assert.doesNotMatch(data, /extra/)
  assert.deepEqual(searches, [])
  assert.equal(calls.length, 2)
})

test('SSE errors after the first delta do not replay the request', async t => {
  const { chat, calls } = await fixture(t, [[text('started'), exception], [text('unexpected')]])
  const { data } = await chat(true)
  assert.equal(calls.length, 1)
  assert.match(data, /started/)
  assert.match(data, /fixture failed/)
  assert.doesNotMatch(data, /unexpected|\[DONE\]/)
})

test('each managed search round retains usage and retry rolls back only the current round', async t => {
  const { chat, proxy, searches } = await fixture(t, [
    [text('first'), search, metering(0.5), context(1)],
    [text('stale'), exception],
    [text('last'), metering(0.75), context(2)]
  ], { defaultKeyCreditLimit: 1 })
  const { data } = await chat()
  assert.match(data.choices[0].message.content, /^first[\s\S]*last$/)
  assert.doesNotMatch(data.choices[0].message.content, /stale/)
  assert.deepEqual(searches, ['fixture'])
  assert.equal(data.usage.prompt_tokens, 6000)
  assert.equal(proxy.proxyStatus().credits, 1.25)
  assert.equal(proxy.proxyStatus().requests, 1)
  assert.equal(proxy.proxyLogs()[0].credits, 1.25)
  assert.deepEqual(proxy.proxyUsage().map(u => [u.accountId, u.credits, u.inputTokens]), [
    ['A', 0.5, 2000], ['B', 0.75, 4000]
  ])
  assert.equal((await chat()).status, 429)
})

test('completed usage survives a later model error, with one failed client request', async t => {
  const { chat, proxy } = await fixture(t, [[search, metering(0.5), context(1)], 400], { defaultKeyCreditLimit: 0.5 })
  assert.equal((await chat()).status, 400)
  assert.equal(proxy.proxyStatus().failed, 1)
  assert.equal(proxy.proxyStatus().requests, 1)
  assert.equal(proxy.proxyStatus().credits, 0.5)
  assert.equal(proxy.proxyStatus().inputTokens, 2000)
  assert.deepEqual(proxy.proxyUsage().map(u => [u.accountId, u.credits, u.failed]), [
    ['A', 0.5, 0], ['B', 0, 1]
  ])
  assert.equal((await chat()).status, 429)
})

test('one member handling two model rounds reports both calls and one client request', async t => {
  const { chat, proxy, keyTotals } = await fixture(t, [
    [search, metering(0.5), context(1)],
    [text('done'), metering(0.75), context(2)]
  ], { accountMode: 'selected', keyIds: ['A'] })
  const { status, data } = await chat()
  assert.equal(status, 200)
  const [member] = proxy.proxyUsage()
  assert.equal(member.accountId, 'A')
  assert.equal(member.requests, 2)
  assert.equal(member.credits, 1.25)
  assert.equal(member.inputTokens, 6000)
  assert.equal(member.outputTokens, data.usage.completion_tokens)
  assert.deepEqual(keyTotals(), {
    requests: 1, failed: 0, credits: 1.25, inputTokens: 6000, outputTokens: member.outputTokens
  })
  assert.equal(proxy.proxyStatus().requests, 1)
})

test('canceling a follow-up keeps prior metering without billing unfinished work', { timeout: 5000 }, async t => {
  const entered = Promise.withResolvers()
  const aborted = Promise.withResolvers()
  const { chat, calls, proxy, keyTotals } = await fixture(t, [
    [search, metering(0.5), context(1)],
    signal => new ReadableStream({
      start(controller) {
        signal.addEventListener('abort', () => {
          controller.error(signal.reason)
          aborted.resolve()
        }, { once: true })
        entered.resolve()
      }
    })
  ])
  const client = new AbortController()
  const pending = assert.rejects(chat(false, client.signal), { name: 'AbortError' })
  await entered.promise
  client.abort()
  await pending
  await aborted.promise
  await setImmediate()
  assert.equal(calls.length, 2)
  assert.equal(proxy.proxyLogs()[0].httpStatus, 499)
  assert.equal(proxy.proxyStatus().credits, 0.5)
  assert.equal(proxy.proxyStatus().requests, 1)
  assert.deepEqual(proxy.proxyUsage().map(u => [u.accountId, u.requests, u.credits]), [['A', 1, 0.5]])
  assert.deepEqual(keyTotals(), {
    requests: 1, failed: 1, credits: 0.5, inputTokens: 2000, outputTokens: proxy.proxyStatus().outputTokens
  })
})

test('incomplete frames and malformed tool arguments fail explicitly', async t => {
  const { chat, proxy } = await fixture(t, [
    [text('partial'), text('tail').subarray(0, -1)],
    [tool('sample', '{"cut":')],
    [frame('toolUseEvent', { toolUseId: 'id', name: 'sample', input: '{"missing":' })]
  ], { retryEnabled: false })
  for (let i = 0; i < 3; i++) assert.equal((await chat()).status, 502)
  assert.equal(proxy.proxyStatus().succeeded, 0)
  assert.equal(proxy.proxyStatus().failed, 3)
})

test('fragmented frames and valid tool argument fragments still assemble', async t => {
  const bytes = Buffer.concat([
    frame('toolUseEvent', { toolUseId: 'id', name: 'sample', input: '{"value":' }),
    frame('toolUseEvent', { input: '"文字"}', stop: true })
  ])
  const { chat } = await fixture(t, [[bytes.subarray(0, 7), bytes.subarray(7, -18), bytes.subarray(-18)]])
  const { data } = await chat()
  assert.equal(data.choices[0].message.tool_calls[0].function.arguments, '{"value":"文字"}')
})

test('HTTP admin logs omit key values while internal entries retain them', async t => {
  const { chat, proxy, request } = await fixture(t, [[text('hello')]])
  await chat()
  const { status, data } = await request('/admin/logs', undefined, 'sk-other')
  assert.equal(status, 200)
  assert.equal(data.logs[0].keyName, 'Synthetic')
  assert.equal(Object.hasOwn(data.logs[0], 'keyValue'), false)
  assert.equal(proxy.proxyLogs()[0].keyValue, 'sk-synthetic')
})
