// Run with node --test scripts/test-net.mjs. Only the loopback fixture is contacted.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/main/net.ts', import.meta.url))],
  write: false,
  bundle: true,
  platform: 'node',
  packages: 'external',
  format: 'cjs',
  // Ignore host proxy settings, including on developer machines and CI.
  define: Object.fromEntries(['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']
    .map(name => ['process.env.' + name, 'undefined']))
})
const mod = { exports: {} }
new Function('require', 'module', outputFiles[0].text)(createRequire(import.meta.url), mod)
const { httpStream, httpRequest } = mod.exports

async function fixture(t, handle) {
  const server = createServer(handle)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  return 'http://127.0.0.1:' + server.address().port
}

test('httpStream forwards caller cancellation after headers and the first chunk', { timeout: 5000 }, async t => {
  const closed = Promise.withResolvers()
  const url = await fixture(t, (_, res) => {
    res.once('close', closed.resolve)
    res.write('first')
  })
  const caller = new AbortController()
  const res = await httpStream(url, { signal: caller.signal })
  const reader = res.body.getReader()
  assert.equal(Buffer.from((await reader.read()).value).toString(), 'first')
  const pending = reader.read()
  caller.abort(new Error('fixture canceled'))
  await assert.rejects(pending, /fixture canceled/)
  await closed.promise
})

test('httpStream applies the connection timeout only until headers arrive', { timeout: 5000 }, async t => {
  const url = await fixture(t, (req, res) => {
    if (req.url === '/slow-headers') return
    res.write('first')
    delay(400).then(() => res.end('last'))
  })
  const res = await httpStream(url, { connectTimeoutMs: 250 })
  assert.equal(await res.text(), 'firstlast')
  await assert.rejects(httpStream(url + '/slow-headers', { connectTimeoutMs: 100 }), /连接超时/)
})

test('httpRequest keeps the timeout through response body reads', { timeout: 5000 }, async t => {
  const url = await fixture(t, (_, res) => res.write('{"partial":'))
  const res = await httpRequest(url, { timeoutMs: 250 })
  assert.equal(res.status, 200)
  await assert.rejects(res.json(), /timeout|abort/i)
})
