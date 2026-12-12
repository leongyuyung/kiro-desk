import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { fixture, legacy, renamedFixture } from './model-retry-fixture.mjs'

const output = path.resolve('.model-retry-tests')
await fs.mkdir(output, { recursive: true })
await build({ entryPoints: ['src/main/modelRetryCore.ts', 'src/main/modelRetryFile.ts'], outdir: output, bundle: true, platform: 'node', format: 'cjs', outExtension: { '.js': '.cjs' } })
const require = createRequire(import.meta.url)
const core = require(path.join(output, 'modelRetryCore.cjs'))
const { createModelRetryController } = require(path.join(output, 'modelRetryFile.cjs'))
const pinned = core.PINNED_MODEL
const other = 'claude-opus-5'
const fallback = 'claude-opus-4.8'

function compileFixture(source) {
  const registry = Object.create(null)
  const catalog = () => ({ models: [pinned, other].map(id => ({ id, refusalFallbackModels: [fallback] })).concat({ id: fallback }) })
  const label = (value, name) => (registry[name] = value)
  const sandbox = {
    ef: catalog, of: catalog, T5e: () => true, _5e: () => true,
    Pe: label, Re: label, cs: label, ms: label
  }
  vm.runInNewContext(source, sandbox)
  return registry
}
function harness(source) {
  const h = compileFixture(source)
  return (cursor, model = pinned, trigger = 'refusal', chains = {}) => {
    const answer = h.walkIsCapped(cursor) ? { kind: 'declined', reason: 'chainExhausted' } : h.nextWalkTarget(chains, cursor, model, trigger)
    return JSON.parse(JSON.stringify(answer))
  }
}
const fresh = () => ({ tried: [], taken: 0 })
const sha = value => createHash('sha256').update(value).digest('hex')

test('baseline reproduces the switch to Opus 4.8', () => {
  assert.deepEqual(harness(fixture)(fresh()), { kind: 'target', targetModelId: fallback })
})
test('three consecutive refusals retry Opus 5.5, then stop at the configured limit', () => {
  const route = harness(core.transformRetrySource(fixture, true, 3))
  const cursor = fresh()
  for (let index = 0; index < 3; index++) {
    const next = route(cursor)
    assert.deepEqual(next, { kind: 'target', targetModelId: pinned })
    cursor.root ??= pinned
    cursor.tried.push(next.targetModelId)
    cursor.taken++
  }
  assert.equal(route(cursor).kind, 'declined')
  assert.equal(route(fresh()).targetModelId, pinned, 'A new turn gets a fresh retry budget')
})
test('every supported retry limit permits exactly that many retries', () => {
  for (let limit = 1; limit <= 10; limit++) {
    const route = harness(core.transformRetrySource(fixture, true, limit))
    for (let used = 0; used <= limit; used++) {
      const cursor = { root: pinned, tried: Array(used).fill(pinned), taken: used }
      assert.equal(route(cursor).kind, used < limit ? 'target' : 'declined')
    }
  }
})
test('unavailability and a configured alternate model never change the pinned model', () => {
  const route = harness(core.transformRetrySource(fixture, true, 3))
  assert.equal(route(fresh(), pinned, 'availability', { [pinned]: [fallback] }).kind, 'declined')
  assert.equal(route(fresh(), pinned, 'refusal', { [pinned]: [fallback] }).targetModelId, pinned)
})
test('other models keep their original one-fallback cap', () => {
  const route = harness(core.transformRetrySource(fixture, true, 3))
  assert.equal(route(fresh(), other).targetModelId, fallback)
  assert.equal(route({ root: other, tried: [fallback], taken: 1 }, fallback).kind, 'declined')
})
test('the old stop-only patch upgrades and disabling restores the exact original', () => {
  assert.equal(core.inspectRetrySource(legacy).mode, 'legacy')
  const next = core.transformRetrySource(legacy, true, 3)
  assert.equal(core.inspectRetrySource(next).mode, 'retry')
  assert.equal(harness(next)(fresh()).targetModelId, pinned)
  assert.equal(core.transformRetrySource(next, false, 3), fixture)
})
test('idempotency, count changes, and unrelated edits are preserved', () => {
  const original = '/* foreign edit */' + fixture + '/* retained */'
  const first = core.transformRetrySource(original, true, 3)
  assert.equal(core.transformRetrySource(first, true, 3), first)
  const second = core.transformRetrySource(first, true, 5)
  assert.equal(core.inspectRetrySource(second).maxRetries, 5)
  assert.equal(core.transformRetrySource(second, false, 5), original)
})
test('unknown versions and partial patches fail without guessing', () => {
  for (const source of ['unrecognized source', fixture.replace(core.ORIGINAL_CAP, ''), fixture.replace(core.ORIGINAL_ROUTER, core.retryRouter(3))]) {
    assert.equal(core.inspectRetrySource(source).compatible, false)
    assert.throws(() => core.transformRetrySource(source, true, 3))
  }
  for (const count of [0, 11, 1.5, NaN, null, '3']) assert.throws(() => core.transformRetrySource(fixture, true, count))
})
test('file controller adopts the old patch, saves verified backups, and toggles safely', async () => {
  const root = await fs.mkdtemp(path.join(output, 'install-'))
  const file = path.join(root, 'extensions/kiro.kiro-agent/dist/extension.js')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ version: '1.7.2' }))
  await fs.writeFile(file, legacy)
  const dataDir = path.join(root, 'manager-data')
  const service = createModelRetryController({ appRoot: async () => root, dataDir })
  assert.equal((await service.status()).mode, 'legacy')
  assert.equal((await service.set(true, 3)).maxRetries, 3)
  const backup = await fs.readFile(path.join(dataDir, 'backups', `${sha(legacy)}.js.gz`))
  assert.equal(gunzipSync(backup).toString(), legacy)
  await Promise.all([service.set(true, 2), service.set(true, 5)])
  assert.equal((await service.status()).maxRetries, 5)
  await fs.appendFile(file, '/* later change */')
  assert.equal((await service.set(false, 5)).mode, 'off')
  assert.equal(await fs.readFile(file, 'utf8'), fixture + '/* later change */')
  assert.equal((await service.status()).maxRetries, 5, 'Remember the last selected retry limit while off')
  await fs.writeFile(file, 'a new unsupported Kiro build')
  await assert.rejects(service.set(true, 3))
  assert.equal(await fs.readFile(file, 'utf8'), 'a new unsupported Kiro build')
  await assert.rejects(service.set('yes', 3))
})


test('1.7.25 registrations drive bounded same-model retries through the actual cursor functions', () => {
  for (const count of [1, 3, 10]) {
    const h = compileFixture(core.transformRetrySource(renamedFixture, true, count))
    const cursor = h.newFallbackCursor()
    for (let used = 0; used < count; used++) {
      assert.equal(h.walkIsCapped(cursor), false)
      const answer = h.nextWalkTarget({}, cursor, pinned, 'refusal')
      assert.equal(answer.targetModelId, pinned)
      h.advanceFallbackCursor(cursor, pinned, answer.targetModelId, 'refusal', 'model')
      assert.equal(cursor.root, pinned)
      assert.equal(cursor.tried.length, used + 1)
    }
    assert.equal(h.walkIsCapped(cursor), true)
    assert.equal(h.nextWalkTarget({}, cursor, pinned, 'refusal').kind, 'declined')
    assert.equal(h.walkIsCapped(h.newFallbackCursor()), false)
    assert.equal(h.nextWalkTarget({}, { root: pinned, tried: [] }, other, 'refusal').kind, 'declined')
    assert.equal(h.nextWalkTarget({}, h.newFallbackCursor(), other, 'refusal').targetModelId, fallback)
    assert.equal(h.walkIsCapped({ root: other, tried: [fallback] }), true)
  }
})

test('renaming parameters, dollar signs, single quotes, whitespace, comments and unrelated scopes survive', () => {
  const names = { e: 'chains', t: 'walk', n: '$model', r: 'why', P0n: '$R', mgi: 'router$', bgc: '$cap' }
  const base = renamedFixture.replace(/\b\w+\b/g, name => names[name] ?? name)
    .replaceAll('"', "'").replaceAll(',', ' ,\n ').replaceAll('=>', ' => ')
    .replaceAll('>=1', ' >= 1 ').replaceAll('function ', 'function  ')
    .replace('return $R(', '/* keep */ return $R(') + '\n{ function $R(){} }'
  const modified = core.transformRetrySource(base, true, 4)
  assert.equal(core.inspectRetrySource(modified).maxRetries, 4)
  assert.equal(harness(modified)(fresh()).targetModelId, pinned)
  const later = modified.replace('/* keep */', '/* later */')
  assert.equal(core.transformRetrySource(later, false, 4), base.replace('/* keep */', '/* later */'))
  assert.equal(core.transformRetrySource(modified, false, 4), base)
})

test('v1 paired patches migrate and uninstall without changing unrelated bytes', () => {
  const v1 = fixture.replace(core.ORIGINAL_ROUTER, core.retryRouter(2)).replace(core.ORIGINAL_CAP, core.retryCap(2))
  assert.equal(core.inspectRetrySource(v1).maxRetries, 2)
  const migrated = core.transformRetrySource(v1, true, 6)
  assert.match(migrated, /opus55-retry-v2:6/)
  assert.equal(core.transformRetrySource(v1, false, 2), fixture)
  assert.equal(core.transformRetrySource(migrated, false, 6), fixture)
  assert.equal(core.inspectRetrySource(v1.replace('cap-v1:2', 'cap-v1:1')).compatible, false)
})

test('unknown cursor semantics, alias mismatches, duplicate labels and corrupted markers are refused', () => {
  const changed = core.transformRetrySource(renamedFixture, true, 3)
  for (const bad of [
    renamedFixture.replace('if(bgc(r))', 'if(skip(r))'),
    renamedFixture.replace('mgi(u,r,o,s)', 'mgi(u,r,o,"refusal")'),
    renamedFixture.replace('function mgi', 'async function mgi'),
    renamedFixture.replace('e.tried.push(n)', 'e.tried.push(t)'),
    renamedFixture.replace('tried:[]', 'tried:["prior"]'),
    renamedFixture.replace('e.tried.length>=1', 'e.tried.length>=2'),
    renamedFixture.replace('return P0n(', 'return Other('),
    renamedFixture.replace('Re(mgi,', 'Re(other,'),
    renamedFixture.replace('?.refusalFallbackModels', '?.someOtherModels'),
    renamedFixture.replace('return P0n(', 'return\nP0n('),
    renamedFixture + '\nRe(x,"nextWalkTarget")',
    renamedFixture + '\nfunction mgi(a,b,c,d){}',
    '/*' + renamedFixture + '*/',
    'const artifact = \x60' + renamedFixture + '\x60',
    changed.replace('cap-v2:3', 'cap-v2:4'),
    changed.replace('&&t.tried.length<3', '&&t.tried.length<8'),
    changed.replace('retry-v2:3', 'retry-v3:3'),
    changed.replace('/*kiro-manager-lite:opus55-retry-v2:3*/', ''),
    changed + '\n/*kiro-manager-lite:opus55-x*/'
  ]) {
    assert.equal(core.inspectRetrySource(bad).compatible, false)
    assert.throws(() => core.transformRetrySource(bad, true, 4))
    assert.throws(() => core.transformRetrySource(bad, false, 4))
  }
})

// Optional local verification. Read only the explicitly selected JS source.
// Parse transformed text in memory; never execute or write an installed extension.
if (process.env.KIRO_RETRY_VERIFY_SOURCE) {
  test('read-only extension: validates, changes count and round-trips byte for byte', async () => {
    const bytes = await fs.readFile(process.env.KIRO_RETRY_VERIFY_SOURCE)
    const source = bytes.toString('utf8')
    assert.equal(core.inspectRetrySource(source).mode, 'off')
    const first = core.transformRetrySource(source, true, 3)
    new vm.Script(first)
    assert.equal(core.inspectRetrySource(first).maxRetries, 3)
    const second = core.transformRetrySource(first, true, 5)
    assert.equal(core.inspectRetrySource(second).maxRetries, 5)
    assert.equal(sha(core.transformRetrySource(second, false, 5)), sha(bytes))
  })
}
