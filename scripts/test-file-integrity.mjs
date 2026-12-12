import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const root = path.resolve('.')
const { outputFiles } = await build({
  entryPoints: ['src/main/kiroPermissions.ts'], bundle: true, write: false,
  platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'isolated-permission-files', setup(plugin) {
    const stubs = {
      './store': 'const h=__permissionFixture; export const getShellApproveBackup=()=>h.backup; export const setShellApproveBackup=value=>{h.backup=value};',
      './kiroSettings': 'const h=__permissionFixture; export const isKiroInstalled=()=>false; export const kiroSettingsPath=()=>h.ideSettings; export const readKiroSettingsObject=async()=>({}); export const writeKiroSettingsObject=async()=>{};',
      './logger': 'export const log=()=>{};',
      os: 'const h=__permissionFixture; export const homedir=()=>h.home;',
      'fs/promises': `import * as real from 'node:fs/promises';
        export * from 'node:fs/promises';
        const h=__permissionFixture;
        const failure=code=>Object.assign(new Error('Synthetic file error'),{code});
        export const readFile=(file,...args)=>{
          if(file===h.file){h.readCount=(h.readCount??0)+1;if(h.readError||(h.readErrorAt&&h.readCount>=h.readErrorAt))return Promise.reject(failure('EACCES'));}
          return real.readFile(file,...args);
        };
        export const unlink=(file,...args)=>h.unlinkError&&file===h.file?Promise.reject(failure('EBUSY')):real.unlink(file,...args);`
    }
    plugin.onResolve({ filter: /^(?:\.\/store|\.\/kiroSettings|\.\/logger|os|fs\/promises)$/ }, ({ path: name }) => ({ path: name, namespace: 'permission-fixture' }))
    plugin.onLoad({ filter: /.*/, namespace: 'permission-fixture' }, ({ path: name }) => ({ contents: stubs[name], loader: 'js' }))
  } }]
})

async function directory(t) {
  const value = await fs.mkdtemp(path.join(root, '.file-integrity-'))
  assert.equal(path.dirname(value), root)
  t.after(() => fs.rm(value, { recursive: true, force: true }))
  return value
}

async function permissions(t, original, faults = {}) {
  const home = await directory(t)
  const file = path.join(home, '.kiro/settings/permissions.yaml')
  await fs.mkdir(path.dirname(file), { recursive: true })
  if (original !== null) await fs.writeFile(file, original)
  const fixture = { home, file, ideSettings: path.join(home, 'settings.json'), backup: null, ...faults }
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', '__permissionFixture', outputFiles[0].text)(require, mod, mod.exports, fixture)
  if (faults.readErrorAt) await assert.rejects(mod.exports.enableShellAutoApprove(), { code: 'EACCES' })
  else await mod.exports.enableShellAutoApprove()
  return { ...mod.exports, file, fixture }
}

const original = 'rules:\n  - capability: all\n    effect: ask\npolicies:\n  - approve-for-me\n'

test('disabling restores an untouched permissions file exactly', async t => {
  const x = await permissions(t, original)
  await x.disableShellAutoApprove()
  assert.equal(await fs.readFile(x.file, 'utf8'), original)
})

test('disabling keeps permission rules and comments added after enabling', async t => {
  const x = await permissions(t, original)
  const current = await fs.readFile(x.file, 'utf8')
  const edited = current.replace('policies:', '  # Added by the user while the manager is enabled.\n  - capability: fs_write\n    effect: deny\npolicies:')
  await fs.writeFile(x.file, edited)
  await x.disableShellAutoApprove()
  const remaining = await fs.readFile(x.file, 'utf8')
  assert(remaining.includes('# Added by the user'))
  assert(remaining.includes('  - capability: fs_write\n    effect: deny'))
  assert(!remaining.includes('kiro-manager-lite:shell-auto-approve'))
})

test('a new permissions file with later user rules is retained when disabling', async t => {
  const x = await permissions(t, null)
  await fs.appendFile(x.file, '  - capability: shell\n    effect: ask\n')
  await x.disableShellAutoApprove()
  assert.equal(await fs.readFile(x.file, 'utf8'), 'rules:\n  - capability: shell\n    effect: ask\n')
})

test('a user replacement or deletion of permissions is never reverted', async t => {
  const x = await permissions(t, original)
  const replacement = 'rules: []\n# Replaced outside the manager.\n'
  await fs.writeFile(x.file, replacement)
  await x.disableShellAutoApprove()
  assert.equal(await fs.readFile(x.file, 'utf8'), replacement)
  const y = await permissions(t, original)
  await fs.unlink(y.file)
  await y.disableShellAutoApprove()
  await assert.rejects(fs.access(y.file), { code: 'ENOENT' })
})

test('only an untouched manager-created permissions file is removed', async t => {
  const x = await permissions(t, null)
  await x.disableShellAutoApprove()
  await assert.rejects(fs.access(x.file), { code: 'ENOENT' })
})

test('permission read and removal failures retain the original backup for retry', async t => {
  const x = await permissions(t, original)
  const before = await fs.readFile(x.file, 'utf8')
  x.fixture.readError = true
  await assert.rejects(x.disableShellAutoApprove(), { code: 'EACCES' })
  assert(x.fixture.backup)
  assert.equal(await fs.readFile(x.file, 'utf8'), before)
  const y = await permissions(t, null)
  await fs.appendFile(y.file, '\n')
  y.fixture.unlinkError = true
  await assert.rejects(y.disableShellAutoApprove(), { code: 'EBUSY' })
  assert(y.fixture.backup)
  await fs.access(y.file)
})

test('a failed permission readback retains restoration data for the completed write', async t => {
  const x = await permissions(t, original, { readErrorAt: 2 })
  assert(x.fixture.backup)
  assert((await fs.readFile(x.file, 'utf8')).includes('kiro-manager-lite:shell-auto-approve'))
  x.fixture.readErrorAt = undefined
  await x.disableShellAutoApprove()
  assert.equal(await fs.readFile(x.file, 'utf8'), original)
})

test('concurrent writes keep complete JSON and recover after shared-file locks', async t => {
  const { outputFiles: utilsCode } = await build({
    entryPoints: ['src/main/utils.ts'], write: false, bundle: true,
    platform: 'node', format: 'cjs', packages: 'external'
  })
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', utilsCode[0].text)(require, mod, mod.exports)
  const dir = await directory(t)
  const file = path.join(dir, 'settings.json')
  await fs.writeFile(file, JSON.stringify({ id: -1, text: 'initial' }))
  let done = false
  let reads = 0
  const invalid = []
  const readWhileWriting = (async () => {
    while (!done) {
      try {
        const value = JSON.parse(await fs.readFile(file, 'utf8'))
        assert.equal(typeof value.id, 'number')
        assert.equal(value.text, value.id < 0 ? 'initial' : String(value.id).repeat(100_000))
        reads++
      } catch (error) { invalid.push(error.message) }
      await new Promise(resolve => setImmediate(resolve))
    }
  })()
  let writes
  try {
    writes = await Promise.allSettled(Array.from({ length: 24 }, (_, id) =>
      mod.exports.writeFileAtomic(file, JSON.stringify({ id, text: String(id).repeat(100_000) }))
    ))
  } finally { done = true }
  await readWhileWriting
  // Windows readers can temporarily prevent replacement. Report those writes
  // as failures while preserving the original file, then recover when free.
  for (const write of writes) {
    if (write.status === 'rejected') assert(['EACCES', 'EBUSY', 'EPERM'].includes(write.reason.code))
  }
  assert(reads > 0)
  assert.deepEqual(invalid, [])
  const final = JSON.stringify({ id: 25, text: '25'.repeat(100_000) })
  await mod.exports.writeFileAtomic(file, final)
  assert.equal(await fs.readFile(file, 'utf8'), final)
  assert.deepEqual(await fs.readdir(dir), ['settings.json'])
})
