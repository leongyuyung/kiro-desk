import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { fixture, renamedFixture } from './model-retry-fixture.mjs'

const output = path.resolve('.model-retry-tests/monitor')
await fs.mkdir(output, { recursive: true })
await build({ entryPoints: ['src/main/modelRetryFile.ts', 'src/main/modelRetryCore.ts'], outdir: output,
  bundle: true, platform: 'node', format: 'cjs', outExtension: { '.js': '.cjs' } })
const require = createRequire(import.meta.url)
const { createModelRetryController } = require(path.join(output, 'modelRetryFile.cjs'))
const { inspectRetrySource, transformRetrySource } = require(path.join(output, 'modelRetryCore.cjs'))
const sha = value => createHash('sha256').update(value).digest('hex')

async function installation(pref) {
  const root = await fs.mkdtemp(path.join(output, 'install-'))
  const file = path.join(root, 'extensions/kiro.kiro-agent/dist/extension.js')
  const dataDir = path.join(root, 'manager-data')
  const policy = path.join(dataDir, 'policy.json')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.mkdir(dataDir)
  await fs.writeFile(file, fixture)
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ version: '1.7.2' }))
  if (pref !== undefined) await fs.writeFile(policy, typeof pref === 'string' ? pref : JSON.stringify(pref))
  let time = Date.parse('2026-12-12T00:00:00Z')
  let available = true
  let beforeLocate
  const service = createModelRetryController({ appRoot: async () => {
    await beforeLocate?.()
    return available ? root : undefined
  }, dataDir, now: () => time, settleMs: 4000 })
  return { root, file, dataDir, policy, service,
    advance: ms => { time += ms }, available: value => { available = value },
    interceptLocate: fn => { beforeLocate = fn },
    async update(source = renamedFixture, version = '1.7.25') {
      await fs.writeFile(file, source)
      await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ version }))
    }
  }
}

test('saved intent recovers a renamed Kiro update only after stability, with a verified backup', async () => {
  const x = await installation({ enabled: true, maxRetries: 3, version: '1.7.2' })
  const updated = renamedFixture + '\n/* unrelated customization */'
  await x.update(updated)
  let status = await x.service.reconcile()
  assert.equal(status.repairState, 'waiting')
  assert.equal(status.desiredEnabled, true)
  assert.equal(status.enabled, false)
  assert.equal(await fs.readFile(x.file, 'utf8'), updated)
  x.advance(3999)
  assert.equal((await x.service.reconcile()).enabled, false)
  x.advance(1)
  status = await x.service.reconcile()
  assert.equal(status.enabled, true)
  assert.equal(status.autoRepairEnabled, true)
  assert.equal(status.repairState, 'watching')
  assert.equal(status.maxRetries, 3)
  assert.equal(status.version, '1.7.25')
  assert.ok((await fs.readFile(x.file, 'utf8')).endsWith('/* unrelated customization */'))
  assert.equal(gunzipSync(await fs.readFile(path.join(x.dataDir, 'backups', `${sha(updated)}.js.gz`))).toString(), updated)
  const saved = JSON.parse(await fs.readFile(x.policy, 'utf8'))
  assert.equal(saved.version, '1.7.25')
  assert.equal(saved.enabled, true)
  assert.ok(saved.lastAppliedAt)
  const oldMtime = (await fs.stat(x.file)).mtimeMs
  x.advance(20000)
  await x.service.reconcile()
  assert.equal((await fs.stat(x.file)).mtimeMs, oldMtime, 'An unchanged installation is not rewritten')
})

test('disabled, missing, and corrupt preferences never opt a user into automatic repair', async () => {
  for (const pref of [{ enabled: false, maxRetries: 3 }, undefined, '{broken', { enabled: true, maxRetries: '3' }]) {
    const x = await installation(pref)
    await x.update()
    await x.service.reconcile()
    x.advance(60000)
    const status = await x.service.reconcile()
    assert.equal(status.autoRepairEnabled, false)
    assert.equal(await fs.readFile(x.file, 'utf8'), renamedFixture)
  }
  const x = await installation()
  await x.update(transformRetrySource(renamedFixture, true, 3))
  const status = await x.service.reconcile()
  assert.equal(status.enabled, true)
  assert.equal(status.autoRepairEnabled, false)
  assert.equal(status.repairState, 'idle', 'A patch from another profile is not a saved preference')
})

test('an unsupported update is untouched, reports the problem, and can still be switched off', async () => {
  const x = await installation({ enabled: true, maxRetries: 4 })
  const unknown = '/* Future Kiro with a different router */\nconst futureRouter = true;'
  await x.update(unknown, '2.0.0')
  let status = await x.service.reconcile()
  assert.equal(status.compatible, false)
  assert.equal(status.desiredEnabled, true)
  assert.equal(status.repairState, 'blocked')
  assert.ok(status.reason)
  x.advance(60000)
  await x.service.reconcile()
  assert.equal(await fs.readFile(x.file, 'utf8'), unknown)
  status = await x.service.set(false, 4)
  assert.equal(status.autoRepairEnabled, false)
  assert.equal(status.desiredEnabled, false)
  assert.equal(await fs.readFile(x.file, 'utf8'), unknown)
})

test('another installer write resets the full stability window', async () => {
  const x = await installation({ enabled: true, maxRetries: 2 })
  await x.service.reconcile()
  x.advance(3900)
  const second = renamedFixture + '\n/* installer second pass */'
  await x.update(second)
  await x.service.reconcile()
  x.advance(3999)
  assert.equal((await x.service.reconcile()).enabled, false)
  assert.equal(await fs.readFile(x.file, 'utf8'), second)
  x.advance(1)
  assert.equal((await x.service.reconcile()).enabled, true)
})

test('a disappeared installation resets waiting, and missing files never prevent disabling recovery', async () => {
  const x = await installation({ enabled: true, maxRetries: 3 })
  await x.service.reconcile()
  x.advance(5000)
  x.available(false)
  assert.equal((await x.service.reconcile()).repairState, 'blocked')
  x.available(true)
  assert.equal((await x.service.reconcile()).enabled, false)
  x.advance(4000)
  assert.equal((await x.service.reconcile()).enabled, true)
  await fs.rename(x.file, `${x.file}.installer`)
  assert.equal((await x.service.set(false, 3)).autoRepairEnabled, false)
  assert.equal(JSON.parse(await fs.readFile(x.policy, 'utf8')).enabled, false)
  x.available(false)
  assert.equal((await x.service.set(false, 3)).desiredEnabled, false)
})

test('turning off during a queued repair wins and is never resurrected by the monitor', async () => {
  const x = await installation({ enabled: true, maxRetries: 3 })
  await x.service.reconcile()
  x.advance(4000)
  await Promise.all([x.service.reconcile(), x.service.set(false, 3), x.service.reconcile()])
  assert.equal((await x.service.status()).enabled, false)
  assert.equal((await x.service.status()).desiredEnabled, false)
  assert.equal(await fs.readFile(x.file, 'utf8'), fixture)
  await x.update()
  x.advance(60000)
  assert.equal((await x.service.reconcile()).enabled, false)
})

test('a corrupt existing backup blocks replacement and backs off instead of repeatedly writing', async () => {
  const x = await installation({ enabled: true, maxRetries: 3 })
  const dir = path.join(x.dataDir, 'backups')
  await fs.mkdir(dir)
  const badBackup = path.join(dir, `${sha(fixture)}.js.gz`)
  await fs.writeFile(badBackup, 'corrupt backup')
  await x.service.reconcile()
  x.advance(4000)
  const status = await x.service.reconcile()
  assert.equal(status.repairState, 'blocked')
  assert.equal(status.enabled, false)
  assert.equal(await fs.readFile(x.file, 'utf8'), fixture)
  await fs.rename(badBackup, `${badBackup}.old`)
  x.advance(1000)
  assert.equal((await x.service.reconcile()).repairState, 'blocked', 'Retry waits for its backoff')
  assert.equal(await fs.readFile(x.file, 'utf8'), fixture)
  x.advance(60000)
  await x.service.reconcile()
  x.advance(4000)
  assert.equal((await x.service.reconcile()).enabled, true)
})

test('an installer racing the final write is preserved and rechecked from a fresh stability window', async () => {
  const x = await installation({ enabled: true, maxRetries: 3 })
  await x.service.reconcile()
  x.advance(4000)
  let calls = 0
  const installer = renamedFixture + '\n/* concurrent installer output */'
  x.interceptLocate(async () => { if (++calls === 3) await x.update(installer) })
  await x.service.reconcile()
  x.interceptLocate(undefined)
  assert.equal(await fs.readFile(x.file, 'utf8'), installer)
  assert.equal(inspectRetrySource(installer).enabled, false)
  assert.equal((await x.service.reconcile()).enabled, false)
  x.advance(4000)
  assert.equal((await x.service.reconcile()).enabled, true)
})
