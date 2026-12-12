import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, stat, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { Writable } from 'node:stream'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const origin = 'https://github.com/leongyuyung/kiro-desk'
const bytes = Buffer.from('Synthetic installer bytes. This fixture is never executed.\n'.repeat(500))
const asset = { name: 'kiro-desk-1.1.0-win-x64-setup.exe', url: `${origin}/releases/download/v1.1.0/kiro-desk-1.1.0-win-x64-setup.exe`, size: bytes.length, sha256: sha(bytes) }
const release = () => ({ tag_name: 'v1.1.0', name: 'Kiro Desk 1.1.0', body: 'Release notes', published_at: '2026-12-12T00:00:00Z', assets: [{ name: asset.name, browser_download_url: asset.url, size: asset.size, digest: `sha256:${asset.sha256}` }] })
async function load(entry, harness = {}) {
  const { outputFiles } = await build({ entryPoints: [entry], write: false, bundle: true, platform: 'node', format: 'cjs', packages: 'external',
    plugins: [{ name: 'isolated-update-dependencies', setup(plugin) {
      const fake = (name, source) => {
        plugin.onResolve({ filter: name }, () => ({ path: source, namespace: 'update-stub' }))
      }
      fake(/^electron$/, 'electron')
      fake(/(?:^|\/)net(?:\.ts)?$/, 'net')
      fake(/(?:^|\/)utils(?:\.ts)?$/, 'utils')
      if (harness.writer) fake(/^fs$/, 'fs')
      if (entry.endsWith('updateInstaller.ts')) fake(/(?:^|\/)updater(?:\.ts)?$/, 'updater')
      plugin.onLoad({ filter: /.*/, namespace: 'update-stub' }, args => ({ contents: ({
        electron: 'export const app = globalThis.__updateHarness.app;',
        fs: 'export * from "node:fs"; export const createWriteStream=globalThis.__updateHarness.writer;',
        net: 'export const httpRequest=(...args)=>globalThis.__updateHarness.request(...args);export const httpStream=(...args)=>globalThis.__updateHarness.stream(...args);',
        utils: 'export const sleep=async()=>{};',
        updater: 'export const resolveUpdateAsset=async()=>globalThis.__updateHarness.asset;'
      })[args.path], loader: 'js' }))
    }}] })
  globalThis.__updateHarness = harness
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}
const core = await load('src/main/updateRelease.ts')
const response = (status, data, url = `${origin}/releases/tag/v1.1.0`) => ({ status, ok: status >= 200 && status < 300, url, json: async () => data })

test('release versions compare numerically, handle prereleases, and reject invalid tags', () => {
  for (const [a, b, result] of [['1.1.0', '1.0.52', 1], ['1.1.0', '1.1.0', 0], ['1.10.0', '1.9.9', 1],
    ['1.2.0-beta.10', '1.2.0-beta.2', 1], ['1.2.0', '1.2.0-rc.1', 1], ['1.2.0+build.2', '1.2.0+build.1', 0]]) {
    assert.equal(core.compareVersions(a, b), result)
    assert.equal(core.compareVersions(b, a), result === 0 ? 0 : -result)
  }
  for (const invalid of ['garbage', '1.1', '01.1.0', '1.1.0/path']) assert.equal(core.normalizeVersion(invalid), '')
  assert.equal(core.normalizeVersion('v1.1.0'), '1.1.0')
})

test('installer selection requires the exact repository, tag, platform, name, digest and size', () => {
  assert.deepEqual(core.pickUpdateAsset(release(), '1.1.0', 'win32', 'x64'), asset)
  for (const suffix of ['-mac-arm64.pkg', '-mac-x64.pkg', '-linux-x86_64.AppImage']) {
    const name = `kiro-desk-1.1.0${suffix}`
    const input = { ...release(), assets: [{ ...release().assets[0], name, browser_download_url: `${origin}/releases/download/v1.1.0/${name}` }] }
    assert.equal(core.pickUpdateAsset(input, '1.1.0', suffix.includes('mac') ? 'darwin' : 'linux', suffix.includes('arm64') ? 'arm64' : 'x64').name, name)
  }
  for (const change of [
    { browser_download_url: asset.url.replace('leongyuyung/kiro-desk', 'lucks-cloud/kiro-manager-lite') },
    { browser_download_url: asset.url.replace('/v1.1.0/', '/v1.2.0/') },
    { browser_download_url: asset.url + '?redirect=other' }, { browser_download_url: asset.url.replace('https:', 'http:') },
    { digest: null }, { digest: 'sha256:bad' }, { size: 0 }, { size: NaN }, { size: 1.5 },
    { name: 'kiro-account-lite-1.1.0-win-x64-setup.exe' }
  ]) assert.equal(core.pickUpdateAsset({ ...release(), assets: [{ ...release().assets[0], ...change }] }, '1.1.0', 'win32', 'x64'), undefined)
  assert.equal(core.pickUpdateAsset({ ...release(), draft: true }, '1.1.0', 'win32', 'x64'), undefined)
  assert.equal(core.pickUpdateAsset({ ...release(), assets: release().assets.concat(release().assets) }, '1.1.0', 'win32', 'x64'), undefined)
  assert.equal(core.pickUpdateAsset(release(), '1.1.0', 'win32', 'arm64'), undefined)
})

test('update checks use the new public repository, coalesce requests, and resolve only its verified installer', async () => {
  let requests = 0
  const updater = await load('src/main/updater.ts', { app: { getVersion: () => '1.0.52' }, request: async url => {
    requests++
    assert.equal(url, 'https://api.github.com/repos/leongyuyung/kiro-desk/releases/latest')
    await new Promise(resolve => setImmediate(resolve))
    return response(200, release())
  } })
  const results = await Promise.all([updater.checkForUpdate(), updater.checkForUpdate(), updater.checkForUpdate()])
  assert.equal(requests, 1)
  assert.equal(results[0].latest, '1.1.0')
  assert.equal(results[0].hasUpdate, true)
  assert.equal(results[0].releaseUrl, `${origin}/releases`)
  if (process.platform === 'win32' && process.arch === 'x64') assert.deepEqual(await updater.resolveUpdateAsset('1.1.0'), asset)
  await assert.rejects(updater.resolveUpdateAsset('1.2.0'), /latest version/i)
})

test('an empty release feed is reported without checking the upstream repository', async () => {
  const urls = []
  const updater = await load('src/main/updater.ts', { app: { getVersion: () => '1.1.0' }, request: async url => { urls.push(url); return response(404) } })
  await assert.rejects(updater.checkForUpdate(), /No releases have been published/)
  assert.equal(urls.length, 1)
})

test('a retryable API failure retries, and page fallback cannot follow another repository', async () => {
  let requests = 0
  const good = await load('src/main/updater.ts', { app: { getVersion: () => '1.0.52' }, request: async () => response(++requests === 1 ? 503 : 200, release()) })
  assert.equal((await good.checkForUpdate()).hasUpdate, true)
  assert.equal(requests, 2)
  const fallback = await load('src/main/updater.ts', { app: { getVersion: () => '1.0.52' }, request: async url => url.includes('api.github.com') ? response(403) : response(200, null, 'https://github.com/other/repository/releases/tag/v9.9.9') })
  await assert.rejects(fallback.checkForUpdate(), /identify the latest release/)
})

async function installer(options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'kiro-desk-update-test-'))
  let quits = 0
  const events = []
  const harness = { asset: { ...asset, ...options.asset }, app: { getPath: () => dir, getVersion: () => '1.0.52', isPackaged: true, quit: () => { quits++ } },
    stream: options.stream ?? (async () => new Response(options.body ?? bytes, { status: 200 })),
    writer: options.writer }
  const api = await load('src/main/updateInstaller.ts', harness)
  api.initUpdateInstaller(next => { events.push({ ...next }); options.notify?.(next, api) })
  return { dir, file: path.join(dir, 'updates', asset.name), api, events, quits: () => quits }
}

test('background downloads finish at ready with a verified hash and never quit or install', async () => {
  const x = await installer()
  const result = await x.api.downloadUpdate('1.1.0')
  assert.equal(result.phase, 'ready')
  assert.equal(result.actualSha256, asset.sha256)
  assert.deepEqual(await readFile(x.file), bytes)
  assert.equal(x.quits(), 0)
  assert.ok(x.events.some(event => event.phase === 'verifying'))
  assert.equal(x.events.some(event => event.phase === 'installing'), false)
  await assert.rejects(x.api.installUpdate('1.2.0'), /selected update/)
})

test('a corrupt or truncated download never becomes ready and is removed', async () => {
  for (const body of [Buffer.alloc(bytes.length, 65), bytes.subarray(0, 100)]) {
    const x = await installer({ body })
    assert.equal((await x.api.downloadUpdate('1.1.0')).phase, 'error')
    await assert.rejects(access(x.file))
    await assert.rejects(access(`${x.file}.part`))
    assert.equal(x.quits(), 0)
  }
})

test('a local write error during backpressure settles the download and cancels the network read', { timeout: 5000 }, async () => {
  let canceled = false
  const x = await installer({
    stream: async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(bytes) },
      cancel() { canceled = true }
    })),
    writer: () => new Writable({
      highWaterMark: 1,
      write(_chunk, _encoding, done) { setImmediate(() => done(new Error('Synthetic ENOSPC'))) }
    })
  })
  const result = await x.api.downloadUpdate('1.1.0')
  assert.equal(result.phase, 'error')
  assert.match(result.error, /ENOSPC/)
  assert.equal(canceled, true)
  assert.equal(x.quits(), 0)
  await assert.rejects(access(x.file))
})

test('a local open failure interrupts a blocked body read without waiting for network timeout', { timeout: 5000 }, async () => {
  const x = await installer({
    stream: async () => new Response(new ReadableStream({})),
    writer: () => new Writable({ construct(done) { done(new Error('Synthetic EACCES')) } })
  })
  const result = await x.api.downloadUpdate('1.1.0')
  assert.equal(result.phase, 'error')
  assert.match(result.error, /EACCES/)
  assert.equal(x.quits(), 0)
})

test('cancel while verifying never publishes a ready installer and permits a verified retry', async () => {
  let cancelOnce = true
  let requests = 0
  const x = await installer({
    stream: async () => { requests++; return new Response(bytes) },
    notify(next, api) {
      if (cancelOnce && next.phase === 'verifying') {
        cancelOnce = false
        void api.cancelUpdate()
      }
    }
  })
  assert.equal((await x.api.downloadUpdate('1.1.0')).phase, 'canceled')
  assert.equal(x.events.some(event => event.phase === 'ready'), false)
  await assert.rejects(access(x.file))
  assert.equal((await x.api.downloadUpdate('1.1.0')).phase, 'ready')
  assert.equal(requests, 1)
  assert.equal(x.quits(), 0)
})

test('cancel keeps partial bytes and the next download resumes with the correct Range header', async () => {
  let cancelOnce = true
  const requests = []
  const x = await installer({
    notify: (next, api) => { if (cancelOnce && next.received > 0 && next.phase === 'downloading') { cancelOnce = false; void api.cancelUpdate() } },
    stream: async (_url, request) => {
      requests.push(request.headers.Range)
      if (request.headers.Range) {
        const start = Number(/bytes=(\d+)-/.exec(request.headers.Range)[1])
        return new Response(bytes.subarray(start), { status: 206, headers: { 'Content-Range': `bytes ${start}-${bytes.length - 1}/${bytes.length}` } })
      }
      return new Response(new ReadableStream({ start(controller) { controller.enqueue(bytes.subarray(0, 1024)) }, cancel() {} }), { status: 200 })
    }
  })
  assert.equal((await x.api.downloadUpdate('1.1.0')).phase, 'canceled')
  const size = (await stat(`${x.file}.part`)).size
  assert.equal(size, 1024)
  assert.equal((await x.api.downloadUpdate('1.1.0')).phase, 'ready')
  assert.equal(requests[1], `bytes=${size}-`)
  assert.deepEqual(await readFile(x.file), bytes)
  assert.equal(x.quits(), 0)
})

test('install locks synchronously, rejects a changed file, and blocks cancel and duplicate installs', async () => {
  const x = await installer()
  await x.api.downloadUpdate('1.1.0')
  await writeFile(x.file, Buffer.alloc(bytes.length, 90))
  const first = x.api.installUpdate('1.1.0')
  assert.equal(x.api.getUpdateProgress().phase, 'installing')
  await assert.rejects(x.api.installUpdate('1.1.0'), /already being prepared/)
  await assert.rejects(x.api.cancelUpdate(), /cannot be canceled/)
  await assert.rejects(first, /installer changed/)
  assert.equal(x.api.getUpdateProgress().phase, 'error')
  assert.equal(x.quits(), 0)
})

test('the new brand keeps the existing account profile and never overwrites its data', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kiro-desk-profile-test-'))
  const legacy = path.join(dir, 'kiro-account-lite')
  await mkdir(legacy)
  const existing = path.join(legacy, 'kiro-account-lite.json')
  await writeFile(existing, 'synthetic encrypted profile fixture')
  const paths = {}, app = { getPath: () => dir, setPath: (key, value) => { paths[key] = value }, setName: name => { paths.name = name } }
  await load('src/main/appProfile.ts', { app })
  assert.equal(paths.name, 'Kiro Desk')
  assert.equal(paths.userData, legacy)
  assert.equal(await readFile(existing, 'utf8'), 'synthetic encrypted profile fixture')
})
