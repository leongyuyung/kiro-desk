// Run with node --test scripts/test-key-gateway-stream.mjs. Both HTTP hops use
// ephemeral loopback ports. No live endpoints, credentials or Electron store.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import * as http from 'node:http'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/main/keyGateway.ts', import.meta.url))],
  write: false, bundle: true, platform: 'node', packages: 'external', format: 'cjs',
  plugins: [{
    name: 'isolated-key-gateway',
    setup(plugin) {
      const filter = /^\.\/(gatewayStats|kiroEndpoints|logger|outboundLog)$/
      plugin.onResolve({ filter }, ({ path }) => ({ path, external: true }))
    }
  }]
})
const load = new Function('module', 'require', outputFiles[0].text)

async function fixture(t, handler, stats) {
  const servers = []
  const requests = []
  const outcomes = []
  const warnings = []
  const upstream = http.createServer(handler)
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const mocks = {
    http: {
      createServer(listener) {
        const server = http.createServer(listener)
        const listen = server.listen.bind(server)
        server.listen = () => listen(0, '127.0.0.1')
        servers.push(server)
        return server
      }
    },
    https: {
      request(options, receive) {
        const req = http.request({
          ...options, hostname: '127.0.0.1', port: upstream.address().port, agent: false
        }, receive)
        requests.push(req)
        return req
      }
    },
    './logger': { log(level, message) { if (level !== 'info') warnings.push(message) } },
    './kiroEndpoints': { kiroAmzUserAgent: () => 'fixture', kiroUserAgent: () => 'fixture' },
    './outboundLog': { recordOutbound() {} },
    './gatewayStats': stats ?? {
      clearRpmWindows() {},
      recordRequest() {},
      recordResponse(_, status) { outcomes.push(status) },
      createUsageCollector: () => ({ feed() {}, finish() {}, noteEncoding() {} })
    }
  }
  const mod = { exports: {} }
  load(mod, name => Object.hasOwn(mocks, name) ? mocks[name] : require(name))
  const gateway = mod.exports
  t.after(() => {
    gateway.stopGateway()
    for (const server of servers) server.closeAllConnections()
    upstream.close()
    upstream.closeAllConnections()
  })
  gateway.setGatewayRetryPolicy(true, [429], 3, 0)
  await gateway.startGateway(19830, 19831, () => ({ id: 'demo', key: 'ksk_synthetic' }), () => 'test')
  function begin() {
    const req = http.request({
      hostname: '127.0.0.1', port: servers[0].address().port, path: '/v1/responses',
      method: 'POST', agent: false, headers: { 'accept-encoding': 'gzip, br, deflate' }
    })
    req.end('{}')
    return req
  }
  return { gateway, begin, requests, outcomes, warnings }
}

async function read(res) {
  const chunks = []
  for await (const chunk of res) chunks.push(chunk)
  return Buffer.concat(chunks)
}

async function statsFixture() {
  const { outputFiles } = await build({
    stdin: {
      contents: "export * from './gatewayStats'; export { getPoints } from './gatewayHistory'",
      resolveDir: fileURLToPath(new URL('../src/main/', import.meta.url))
    },
    write: false, bundle: true, platform: 'node', packages: 'external', format: 'cjs',
    external: ['./logger']
  })
  const mocks = {
    './logger': { log() {} },
    'electron-store': class {
      constructor({ defaults }) { this.data = defaults }
      get(name) { return this.data[name] }
      set(update) { Object.assign(this.data, update) }
    }
  }
  const mod = { exports: {} }
  new Function('module', 'require', outputFiles[0].text)(mod, name => mocks[name] ?? require(name))
  return mod.exports
}

for (const beforeHeaders of [false, true]) {
  const scenario = beforeHeaders ? 'global reset before headers' : 'key reset during streaming'
  test(scenario + ' excludes old outcomes and credits but keeps new requests', { timeout: 5000 }, async t => {
    const stats = await statsFixture()
    const now = Date.now()
    t.mock.method(Date, 'now', () => now) // Old and new attempts share the same timestamp.
    const other = stats.recordRequest('other', false)
    const ready = Promise.withResolvers()
    const completed = 'data: {"type":"response.completed","response":{"usage":{"kiro:credits":{"value":0.5}}}}\n\n'
    let first = true
    const { begin } = await fixture(t, (_, res) => {
      if (!first) return res.end(completed)
      first = false
      if (!beforeHeaders) res.write('data: {}\n\n')
      ready.resolve(res)
    }, stats)
    const response = once(begin(), 'response')
    const upstream = await ready.promise
    if (!beforeHeaders) await once((await response)[0], 'data')
    assert.equal(stats.getGatewayStats().demo.requests, 1)
    stats.resetGatewayStats(beforeHeaders ? undefined : 'demo')
    stats.recordResponse('other', 503, false, now, other)
    upstream.end(completed)
    assert.equal((await read((await response)[0])).toString(), completed)
    assert.equal(stats.getGatewayStats().demo, undefined)
    assert.equal(stats.getGatewayStats().other?.auxFailed, beforeHeaders ? undefined : 1)
    assert.deepEqual(stats.getPoints('demo'), [])

    await read((await once(begin(), 'response'))[0])
    const { requests, succeeded, failed, metered, rpm } = stats.getGatewayStats().demo
    assert.deepEqual([requests, succeeded, failed, metered, rpm], [1, 1, 0, 0.5, 1])
    assert.equal(stats.getPoints('demo')[0].credits, 0.5)
  })
}

test('compressed quota errors are forwarded unchanged without retries', async t => {
  const quota = Buffer.from(JSON.stringify({ error: { code: 'kiro:monthly_request_count' } }))
  let bytes, encoding
  const { begin, requests, outcomes } = await fixture(t, (_, res) => {
    res.writeHead(429, { 'content-encoding': encoding })
    res.end(bytes)
  })
  for (const [format, encode] of [['gzip', gzipSync], ['br', brotliCompressSync], ['deflate', deflateSync]]) {
    encoding = format
    bytes = encode(quota)
    const [res] = await once(begin(), 'response')
    assert.equal(res.statusCode, 429)
    assert.equal(res.headers['content-encoding'], encoding)
    assert.deepEqual(await read(res), bytes)
  }
  assert.equal(requests.length, 3)
  assert.deepEqual(outcomes, [429, 429, 429])
})

test('transient compressed errors can retry and each attempt has exactly one outcome', async t => {
  let count = 0
  const { begin, outcomes } = await fixture(t, (_, res) => {
    if (count++ === 0) {
      res.writeHead(429, { 'content-encoding': 'gzip' })
      res.end(gzipSync('{"reason":"THROTTLED"}'))
    } else res.end('complete')
  })
  const [res] = await once(begin(), 'response')
  assert.equal((await read(res)).toString(), 'complete')
  assert.deepEqual(outcomes, [429, 200])
})

test('unreadable or oversized compressed errors pass through without speculative retries', async t => {
  let bytes
  const { begin, outcomes } = await fixture(t, (_, res) => {
    res.writeHead(429, { 'content-encoding': 'gzip' })
    res.end(bytes)
  })
  for (bytes of [Buffer.from('invalid gzip'), gzipSync('x'.repeat(1024 * 1024))]) {
    const [res] = await once(begin(), 'response')
    assert.deepEqual(await read(res), bytes)
  }
  assert.deepEqual(outcomes, [429, 429])
})

for (const cause of ['upstream reset', 'timeout']) {
  test(cause + ' after a 200 delta interrupts the downstream and counts only one failure', { timeout: 5000 }, async t => {
    let upstream
    const { begin, requests, outcomes } = await fixture(t, (_, res) => {
      upstream = res
      res.write('first')
    })
    const [res] = await once(begin(), 'response')
    const [first] = await once(res, 'data')
    assert.equal(first.toString(), 'first')
    const rest = read(res)
    if (cause === 'timeout') requests[0].emit('timeout')
    else upstream.destroy()
    await assert.rejects(rest)
    assert.equal(res.complete, false)
    assert.equal(requests.length, 1)
    assert.deepEqual(outcomes, [0])
  })
}

test('client disconnect before headers closes the upstream and records one cancellation', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers()
  const { begin, requests, outcomes, warnings } = await fixture(t, (_, res) => started.resolve(res))
  const req = begin()
  req.on('error', () => {})
  const upstream = await started.promise
  const closed = once(upstream, 'close')
  req.destroy()
  await closed
  assert.equal(requests.length, 1)
  assert.deepEqual(outcomes, [499])
  assert.deepEqual(warnings, [])
})

test('model lookup rejects if the response resets after headers', { timeout: 5000 }, async t => {
  let upstream
  const { gateway, requests } = await fixture(t, (_, res) => {
    upstream = res
    res.write('{"models":')
  })
  const result = gateway.fetchModels('test', 'ksk_synthetic')
  await once(requests[0], 'response')
  upstream.destroy()
  await assert.rejects(result, /abort|reset|interrupted/i)
})
