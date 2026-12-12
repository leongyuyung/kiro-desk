// Run with node --test scripts/test-gateway-history.mjs. No Electron or network.
// Compile the shipped Vue SFCs and exercise their actual event handlers in memory.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { compileScript, parse } from '@vue/compiler-sfc'
import { createRenderer, h, nextTick } from 'vue'
import { createPinia } from 'pinia'

const repo = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(import.meta.url)
async function components() {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        export { default as Card } from '@/components/keys/KeyCard.vue'
        export { default as History } from '@/components/keys/GatewayHistoryModal.vue'
        export { useSettingsStore } from '@/stores/settings'
        export { useKeysStore } from '@/stores/keys'
      `,
      resolveDir: repo
    },
    alias: { '@': resolve(repo, 'src/renderer/src'), '@shared': resolve(repo, 'src/shared') },
    platform: 'node', packages: 'external', bundle: true, write: false, format: 'cjs',
    define: { 'import.meta.hot': 'undefined' },
    plugins: [{
      name: 'in-memory-components',
      setup(plugin) {
        plugin.onLoad({ filter: /\.vue$/ }, async ({ path }) => {
          const source = await readFile(path, 'utf8')
          const { descriptor } = parse(source, { filename: path })
          const script = compileScript(descriptor, { id: 'test', inlineTemplate: true })
          return { contents: script.content, loader: 'ts' }
        })
        plugin.onResolve({ filter: /^@\/utils\/now$/ }, () => ({
          path: resolve(repo, 'scripts/simulation/clock.ts')
        }))
      }
    }]
  })
  const mod = { exports: {} }
  const icons = new Proxy({}, { get: () => () => null })
  const load = name => name === '@ant-design/icons-vue' ? icons : require(name)
  new Function('module', 'require', outputFiles[0].text)(mod, load)
  return mod.exports
}

const element = (tag, text = '') => ({ tag, text, props: {}, children: [] })
const renderer = createRenderer({
  createElement: tag => element(tag),
  createText: text => element('#text', text),
  createComment: () => element('#comment'),
  setText: (node, text) => { node.text = text },
  setElementText: (node, text) => { node.text = text; node.children = [] },
  patchProp: (node, name, _, value) => { node.props[name] = value },
  insert(node, parent, anchor) {
    node.parent = parent
    const index = anchor ? parent.children.indexOf(anchor) : parent.children.length
    parent.children.splice(index, 0, node)
  },
  remove(node) { node.parent.children.splice(node.parent.children.indexOf(node), 1) },
  parentNode: node => node.parent,
  nextSibling: node => node.parent.children[node.parent.children.indexOf(node) + 1]
})
const nodes = node => [node, ...node.children.flatMap(nodes)]
const content = node => node.text + node.children.map(content).join('')
const settle = async () => { await Promise.resolve(); await nextTick() }

test('gateway history entries, focus metric, reload, confirmed reset and failures', async t => {
  const { Card, History, useKeysStore, useSettingsStore } = await components()
  const { Modal, message } = require('ant-design-vue')
  const entry = { id: 'fixture', key: 'synthetic', note: 'Sample', region: 'us-east-1' }
  const stats = { requests: 4, succeeded: 3, failed: 1, rpm: 2, metered: 1.25 }
  let history = [{ at: 120000, requests: 4, succeeded: 3, credits: 1.25 }]
  let readFailed = false
  let clearFailed = true
  let confirmation
  const notifications = []
  t.mock.method(Modal, 'confirm', options => { confirmation = options })
  for (const kind of ['error', 'success']) t.mock.method(message, kind, () => notifications.push(kind))
  globalThis.window = {
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    api: {
      abortStaleRefreshTaskLogs: async () => ({ success: true, data: [] }),
      getKeyGatewayHistory: async id => ({ success: !readFailed && id === entry.id, data: history }),
      resetKeyGatewayStats: async id => ({ success: !clearFailed && id === entry.id, data: { other: stats } })
    }
  }
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  t.after(() => { delete globalThis.window; delete globalThis.ResizeObserver })
  function mount(component, props) {
    const root = element('root')
    const app = renderer.createApp(component, props)
    const pinia = createPinia()
    app.use(pinia)
    for (const tag of ['card', 'button', 'checkbox', 'modal', 'tag', 'radio-button', 'radio-group', 'table', 'tooltip']) {
      app.component('a-' + tag, (attrs, { slots }) => h(tag, attrs, tag === 'modal' ? [slots.title?.(), slots.default?.()] : slots.default?.()))
    }
    app.mount(root)
    return { settings: useSettingsStore(pinia).settings, all: () => nodes(root), unmount: () => app.unmount(), store: useKeysStore(pinia) }
  }

  for (const mode of ['card', 'compact', 'list']) {
    for (const populated of [false, true]) {
      const emitted = []
      const card = mount(Card, {
        mode, entry, active: false, selected: false, selecting: false, syncing: false, contextActive: false,
        stats: populated ? stats : undefined,
        onHistory: (target, metric) => emitted.push([target.id, metric]),
        onToggleSelect: () => assert.fail('Unexpected selection')
      })
      const buttons = card.all().filter(n => n.tag === 'button' && n.props['aria-haspopup'] === 'dialog')
      assert.deepEqual(buttons.map(content), populated
        ? ['Requests4', 'Success rate75.00%', 'RPM2', 'Credits1.25']
        : ['Requests-', 'Success rate-', 'RPM-', 'Credits-'])
      let stops = 0
      for (const button of buttons) button.props.onClick({ stopPropagation() { stops++ } })
      assert.equal(stops, 4)
      assert.deepEqual(emitted, ['requests', 'successRate', 'requests', 'credits'].map(metric => [entry.id, metric]))
      card.unmount()
    }
  }

  const privacy = mount(History, { keyEntry: { ...entry, key: 'q1z', note: '' }, metric: 'requests' })
  privacy.settings.privacyMode = true
  await settle()
  const title = () => content(privacy.all().find(node => node.props.class === 'history-title'))
  assert.equal(title(), 'Gateway history for ********')
  privacy.settings.privacyMode = false
  await settle()
  assert.equal(title(), 'Gateway history for q1z')
  privacy.unmount()

  const modal = mount(History, { keyEntry: entry, metric: 'successRate' })
  const find = tag => modal.all().find(node => node.tag === tag)
  const action = label => modal.all().find(node => node.tag === 'button' && content(node).trim() === label)
  await settle()
  assert.equal(find('radio-group').props.value, 'successRate')
  assert.ok(find('circle'), 'single minute is visible')
  find('svg').props.onFocus()
  await settle()
  assert.match(content(find('modal')), /Success rate 75.00%/)
  for (const [metric, label] of [['requests', 'Requests'], ['credits', 'Credits used']]) {
    find('radio-group').props['onUpdate:value'](metric)
    await settle()
    assert.ok(find('svg').props['aria-label'].startsWith(label))
  }
  history = Array.from({ length: 21 }, (_, i) => ({ ...history[0], at: (i + 1) * 60000 }))
  await action('Refresh').props.onClick()
  await settle()
  assert.equal(find('table').props.pagination.pageSize, 20)
  assert.equal(find('table').props['data-source'].length, 21)
  assert.equal(find('table').props['data-source'][0].at, 1260000)
  readFailed = true
  await action('Refresh').props.onClick()
  await settle()
  assert.equal(action('Clear').props.disabled, true)
  assert.ok(find('table'))
  assert.match(content(find('modal')), /Could not load history/)
  readFailed = false
  await action('Refresh').props.onClick()
  await settle()
  modal.store.gatewayStats = { fixture: stats, other: stats }
  action('Clear').props.onClick()
  assert.ok(confirmation)
  assert.deepEqual(notifications, [])
  await confirmation.onOk()
  await settle()
  assert.deepEqual(notifications, ['error'])
  assert.ok(find('table'))
  assert.equal(modal.store.gatewayStats.fixture.requests, 4)
  clearFailed = false
  action('Clear').props.onClick()
  await confirmation.onOk()
  await settle()
  assert.deepEqual(notifications, ['error', 'success'])
  assert.deepEqual(Object.keys(modal.store.gatewayStats), ['other'])
  assert.match(content(find('modal')), /No gateway history yet/)
  assert.equal(action('Clear').props.disabled, true)
  modal.unmount()
})

