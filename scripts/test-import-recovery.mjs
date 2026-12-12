import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const root = path.resolve('.')
const source = await fs.readFile('src/main/ipc.ts', 'utf8')
const parsed = ts.createSourceFile('ipc.ts', source, ts.ScriptTarget.Latest, true)
const modules = new Map()
for (const statement of parsed.statements) {
  if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue
  const specifier = statement.moduleSpecifier.text
  if (specifier !== 'electron' && !specifier.startsWith('.')) continue
  const bindings = statement.importClause?.namedBindings
  if (!bindings || !ts.isNamedImports(bindings)) continue
  modules.set(specifier, [...new Set([
    ...(modules.get(specifier) ?? []),
    ...bindings.elements.filter(binding => !binding.isTypeOnly).map(binding => binding.propertyName?.text ?? binding.name.text)
  ])])
}
const { outputFiles } = await build({
  entryPoints: ['src/main/ipc.ts'], write: false, bundle: true, platform: 'node', format: 'cjs',
  plugins: [{ name: 'isolated-import-ipc', setup(plugin) {
    plugin.onResolve({ filter: /^(?:electron|\.)/ }, ({ path: name, importer }) =>
      importer.endsWith('ipc.ts') && modules.has(name) ? { path: name, namespace: 'ipc-fixture' } : undefined)
    plugin.onLoad({ filter: /.*/, namespace: 'ipc-fixture' }, ({ path: name }) => ({
      contents: modules.get(name).map(symbol =>
        ['app', 'dialog', 'ipcMain'].includes(symbol)
          ? `export const ${symbol}=__ipcFixture.${symbol};`
          : `export const ${symbol}=(...args)=>__ipcFixture.call(${JSON.stringify(symbol)},args);`
      ).join('\n'), loader: 'js'
    }))
  } }]
})

async function fixture(t, options = {}) {
  const dir = await fs.mkdtemp(path.join(root, '.import-recovery-'))
  assert.equal(path.dirname(dir), root)
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'backup.json')
  await fs.writeFile(file, '{}')
  const handlers = new Map()
  const calls = []
  const state = {
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    app: { isPackaged: true, relaunch: () => calls.push('relaunch'), exit: () => calls.push('exit') },
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [file] }) },
    call(name, args) {
      calls.push(name)
      if (name === 'errorMessage') return args[0] instanceof Error ? args[0].message : String(args[0])
      if (name === 'getKeyData') return { enabled: options.running !== false }
      if (name === 'proxyStatus') return { running: options.running !== false }
      if (name === 'parseBackup') return { sections: {} }
      if (name === 'summarizeBackup') return {}
      if (name === 'applyBackup' && options.fail !== false) throw new Error('Synthetic disk full')
      if (name === 'enableGateway' && options.failRecovery) throw new Error('Synthetic port busy')
    }
  }
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', '__ipcFixture', outputFiles[0].text)(require, mod, mod.exports, state)
  mod.exports.registerIpc(() => null)
  assert.equal((await handlers.get('data:import-pick')({})).success, true)
  return { calls, apply: () => handlers.get('data:import-apply')({}) }
}

test('a failed import restores previously running services without relaunching', async t => {
  const x = await fixture(t)
  const result = await x.apply()
  assert.equal(result.success, false)
  assert.match(result.error, /Synthetic disk full/)
  for (const name of ['shutdownKeyServiceSync', 'shutdownProxySync', 'resumeBackupScheduler', 'scheduleForActiveAccount', 'enableGateway', 'startProxy']) {
    assert.equal(x.calls.filter(call => call === name).length, 1, name)
  }
  assert(!x.calls.includes('relaunch'))
  assert(!x.calls.includes('exit'))
})

test('failed recovery reports the stopped service while still attempting other recoveries', async t => {
  const x = await fixture(t, { failRecovery: true })
  const result = await x.apply()
  assert.equal(result.success, false)
  assert.match(result.error, /Synthetic disk full.*Some background services could not be resumed/)
  assert(x.calls.includes('startProxy'))
  assert(x.calls.includes('resumeBackupScheduler'))
  assert(!x.calls.includes('relaunch'))
})

test('a failed import never enables a previously stopped gateway or proxy', async t => {
  const x = await fixture(t, { running: false })
  assert.equal((await x.apply()).success, false)
  assert(!x.calls.includes('enableGateway'))
  assert(!x.calls.includes('startProxy'))
})

test('a successful import follows the existing immediate relaunch path', async t => {
  const x = await fixture(t, { fail: false })
  assert.equal((await x.apply()).success, true)
  assert(x.calls.includes('relaunch'))
  assert(x.calls.includes('exit'))
  assert(!x.calls.includes('resumeBackupScheduler'))
  assert(!x.calls.includes('enableGateway'))
})
