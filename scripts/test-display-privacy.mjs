import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import Module, { createRequire } from 'node:module'
import path from 'node:path'

const root = path.resolve('.')
const require = createRequire(import.meta.url)
const { createPinia, setActivePinia } = require('pinia')
const { nextTick, ref, effectScope } = require('vue')
require('ant-design-vue')
async function loadBundled(entry) {
  const result = await build({
    entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs',
    logLevel: 'silent', packages: 'external', alias: { '@shared': path.join(root, 'src/shared') }
  })
  const filename = path.join(root, '__privacy_test_bundle.cjs')
  const mod = new Module(filename)
  mod.filename = filename
  mod.paths = Module._nodeModulePaths(root)
  mod._compile(result.outputFiles[0].text, filename)
  return mod.exports
}
const { maskSensitive, maskKey, displayKey } = await loadBundled('src/renderer/src/utils/display.ts')

test('credential masks hide short, boundary, empty, and absent values', () => {
  assert.equal(maskSensitive(undefined), '-')
  assert.equal(maskSensitive(''), '-')
  for (const value of ['x', 'abcdefgh', 'abcdefghijklmn']) {
    const masked = maskSensitive(value)
    assert.equal(masked, '•'.repeat(24))
    assert.ok(!masked.includes(value))
  }
  assert.equal(maskSensitive('abcdefghijklmno'), `abcdefgh${'•'.repeat(24)}jklmno`)
  assert.equal(maskSensitive('short-key', 8, 8), '•'.repeat(24))
  assert.equal(maskSensitive('abcdefghijklmnopq', 8, 8), `abcdefgh${'•'.repeat(24)}jklmnopq`)
})

test('password and shared key masks never expose an entire short secret', () => {
  for (const value of ['x', 'ab']) assert.equal(maskSensitive(value, 1, 1, '********'), '********')
  assert.equal(maskSensitive('abc', 1, 1, '********'), 'a********c')
  for (const value of ['x', 'abcd']) assert.ok(!maskKey(value).includes(value))
  assert.equal(displayKey('abcd', false), 'abcd', 'explicit unmasked mode remains available')
  assert.ok(!displayKey('abcd', true).includes('abcd'))
  assert.equal(maskKey('abcdefghijklmnopq'), 'abcdefgh*' + 'jklmnopq')
})

test('switching or closing a drawer resets revealed credentials and passwords', async () => {
  const { useSecretReveal } = await loadBundled('src/renderer/src/composables/useSecretReveal.ts')
  const id = ref('first')
  const privacy = ref(true)
  const scope = effectScope()
  const reveal = scope.run(() => useSecretReveal(() => [id.value, privacy.value]))
  reveal.showSecrets.value = true
  reveal.showPassword.value = true
  id.value = 'second'
  assert.equal(reveal.showSecrets.value, false)
  assert.equal(reveal.showPassword.value, false)
  reveal.showSecrets.value = true
  privacy.value = false
  assert.equal(reveal.showSecrets.value, false)
  reveal.showSecrets.value = true
  id.value = undefined
  assert.equal(reveal.showSecrets.value, false)
  scope.stop()
})

test('legacy accent setting is preserved while light and dark palettes stay fixed', async () => {
  let listener
  const media = { matches: false, addEventListener: (_event, callback) => { listener = callback } }
  const css = new Map()
  globalThis.window = {
    matchMedia: () => media,
    api: {
      getSettings: async () => ({ success: true, data: { primaryColor: '#f5222d', themeMode: 'auto', privacyMode: true } }),
      getAppInfo: async () => ({ success: false }),
      saveSettings: async (patch) => ({ success: true, data: { primaryColor: '#f5222d', themeMode: 'auto', privacyMode: true, ...patch } })
    }
  }
  globalThis.document = { documentElement: { classList: { toggle() {} }, style: { setProperty: (key, value) => css.set(key, value) } } }
  const { useSettingsStore } = await loadBundled('src/renderer/src/stores/settings.ts')
  setActivePinia(createPinia())
  const store = useSettingsStore()
  await store.load()
  assert.equal(store.settings.primaryColor, '#f5222d', 'legacy field is not overwritten')
  assert.equal(store.settings.privacyMode, true, 'unrelated settings remain intact')
  assert.equal(store.themeConfig.token.colorPrimary, '#6843aa')
  assert.equal(store.themeConfig.token.colorLink, '#6843aa')
  assert.equal(css.get('--kal-primary'), '#6843aa')
  listener({ matches: true })
  await nextTick()
  assert.equal(store.themeConfig.token.colorPrimary, '#bda5ff')
  assert.equal(store.themeConfig.token.colorLink, '#bda5ff')
  assert.equal(css.get('--kal-primary'), '#bda5ff')
  await store.update({ componentSize: 'large' })
  assert.equal(store.settings.primaryColor, '#f5222d')
  assert.equal(store.settings.privacyMode, true)
  assert.equal(store.themeConfig.token.colorPrimary, '#bda5ff')
})
