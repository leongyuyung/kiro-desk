import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire, Module } from 'node:module'
import path from 'node:path'
import { build } from 'esbuild'

const root = path.resolve('.')
const require = createRequire(import.meta.url)
const nativeTheme = new EventEmitter()
nativeTheme.shouldUseDarkColors = true
nativeTheme.shouldUseDarkColorsForSystemIntegratedUI = false
const app = { isPackaged: false }
const result = await build({
  entryPoints: ['src/main/appIcons.ts'], bundle: true, write: false, platform: 'node', format: 'cjs',
  packages: 'external', define: { 'process.platform': '"win32"', 'process.resourcesPath': JSON.stringify(path.join(root,'review-runtime/resources')) }
})
const filename = path.join(root, 'out/main/__icon_test.cjs')
const mod = new Module(filename)
mod.filename = filename
mod.paths = Module._nodeModulePaths(root)
mod.require = name => name === 'electron' ? { app, nativeTheme } : require(name)
mod._compile(result.outputFiles[0].text, filename)
const { appIconPath, followSystemIcon } = mod.exports

test('system light icons remain dark when the application uses dark mode', () => {
  assert.equal(path.basename(appIconPath()), 'kiro-desk-icon-light.ico')
  assert.equal(path.basename(appIconPath('tray')), 'kiro-desk-symbol-light.png')
  assert.equal(path.dirname(appIconPath()), path.join(root, 'resources/icons'))
})

test('system dark icons remain light when the application uses light mode', () => {
  nativeTheme.shouldUseDarkColors = false
  nativeTheme.shouldUseDarkColorsForSystemIntegratedUI = true
  assert.equal(path.basename(appIconPath()), 'kiro-desk-icon-dark.ico')
  assert.equal(path.basename(appIconPath('tray')), 'kiro-desk-symbol-dark.png')
})

test('packaged icon resources resolve to the unpacked asset directory', () => {
  app.isPackaged = true
  assert.equal(appIconPath(), path.join(root, 'review-runtime/resources/app.asar.unpacked/resources/icons/kiro-desk-icon-dark.ico'))
  app.isPackaged = false
})

test('an existing window follows system updates and releases its listener on close', () => {
  const window = new EventEmitter()
  const calls = []
  window.isDestroyed = () => false
  window.setIcon = icon => calls.push(path.basename(icon))
  followSystemIcon(window)
  nativeTheme.shouldUseDarkColorsForSystemIntegratedUI = false
  nativeTheme.emit('updated')
  assert.deepEqual(calls, ['kiro-desk-icon-dark.ico', 'kiro-desk-icon-light.ico'])
  window.emit('closed')
  assert.equal(nativeTheme.listenerCount('updated'), 0)
  nativeTheme.emit('updated')
  assert.equal(calls.length, 2)
})
