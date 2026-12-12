// node --test scripts/test-updates-ui.mjs
// Actual Pinia actions and compiled Vue components. Every IPC, including the
// install request and external links, terminates in this in-memory test harness.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getEventListeners } from 'node:events'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setImmediate as settle } from 'node:timers/promises'
import { build } from 'esbuild'
import { compileScript, parse } from '@vue/compiler-sfc'
import { createRenderer, h, nextTick } from 'vue'
import { createPinia } from 'pinia'

const require = createRequire(import.meta.url)
const { createMemoryHistory, createRouter } = require('vue-router')
const repo = fileURLToPath(new URL('../', import.meta.url))
const github = 'https://github.com/leongyuyung/kiro-desk'
const current = '1.1.0'
const sixHours = 6 * 60 * 60 * 1000

async function loadRenderer() {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        export { default as About } from '@/views/AboutView.vue'
        export { default as Sidebar } from '@/components/layout/AppSidebar.vue'
        export { default as TopNav } from '@/components/layout/AppTopNav.vue'
        export { default as UpdateDialog } from '@/components/common/UpdateAvailableModal.vue'
        export { useSettingsStore } from '@/stores/settings'
        export { useUpdateStore } from '@/stores/update'
      `,
      resolveDir: repo
    },
    alias: { '@': resolve(repo, 'src/renderer/src'), '@shared': resolve(repo, 'src/shared') },
    platform: 'node', packages: 'external', bundle: true, write: false, format: 'cjs',
    loader: { '.png': 'empty', '.jpg': 'empty' },
    define: { 'import.meta.hot': 'undefined' },
    plugins: [{
      name: 'compile-update-components',
      setup(plugin) {
        plugin.onLoad({ filter: /\.vue$/ }, async ({ path }) => {
          const { descriptor, errors } = parse(await readFile(path, 'utf8'), { filename: path })
          assert.deepEqual(errors, [])
          return { contents: compileScript(descriptor, { id: 'test', inlineTemplate: true }).content, loader: 'ts' }
        })
      }
    }]
  })
  const mod = { exports: {} }
  const icons = new Proxy({}, { get: () => () => null })
  const load = name => name === '@ant-design/icons-vue' ? icons : require(name)
  new Function('module', 'require', outputFiles[0].text)(mod, load)
  return mod.exports
}
const { About, Sidebar, TopNav, UpdateDialog, useSettingsStore, useUpdateStore } = await loadRenderer()

function release(latest = '1.1.1') {
  const name = 'kiro-desk-' + latest + '-win-x64-setup.exe'
  return {
    current, latest, hasUpdate: latest !== current, releaseUrl: github + '/releases',
    name: 'Kiro Desk ' + latest, notes: 'Fixture release', publishedAt: '2026-05-01T00:00:00Z',
    asset: { name, size: 5000, sha256: 'a'.repeat(64), url: github + '/releases/download/v' + latest + '/' + name }
  }
}
const ok = data => ({ success: true, data })
function progress(version, phase) {
  const asset = release(version).asset
  return {
    version, phase, fileName: asset.name, received: phase === 'ready' ? asset.size : 800,
    total: asset.size, speed: 50, expectedSha256: asset.sha256,
    actualSha256: phase === 'ready' ? asset.sha256 : undefined
  }
}

function session(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.UTC(2026, 5, 1) })
  const page = new EventTarget()
  const subscriptions = new Set()
  const storage = new Map()
  const events = { checks: 0, downloads: [], installs: [], links: [], cancellations: 0 }
  const state = { release: release() }
  const api = {
    async checkUpdate() { events.checks++; return ok(state.release) },
    async getUpdateProgress() { return ok(progress('', 'idle')) },
    onUpdateProgress(callback) {
      subscriptions.add(callback)
      return () => subscriptions.delete(callback)
    },
    async downloadUpdate(version) {
      events.downloads.push(version)
      return ok(progress(version, 'ready'))
    },
    async cancelUpdate() {
      events.cancellations++
      return ok(progress(state.release.latest, 'canceled'))
    },
    async installUpdate(version) { events.installs.push(version); return ok({ quitting: true }) },
    async openExternal(url) { events.links.push(url); return ok(true) }
  }
  globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key)
  }
  globalThis.window = Object.assign(page, {
    api, localStorage, setInterval, clearInterval, setTimeout, clearTimeout,
    matchMedia: () => ({ matches: false, addEventListener() {} })
  })
  const pinia = createPinia()
  const store = useUpdateStore(pinia)
  const settings = useSettingsStore(pinia)
  settings.appInfo = { version: current, platform: 'FixtureOS', electron: 'FixtureRuntime', node: 'FixtureNode' }
  t.after(() => {
    store.dispose()
    delete globalThis.window
    delete globalThis.localStorage
  })
  return {
    store, settings, pinia, events, state, api, storage, subscriptions,
    focus: () => page.dispatchEvent(new Event('focus')),
    push: data => subscriptions.forEach(fn => fn(data))
  }
}

test('startup ignores the legacy upstream cache and downloads one release without interrupting work', async t => {
  const { store, events, storage, focus } = session(t)
  const old = { ...release('9.9.9'), releaseUrl: 'https://github.com/lucks-cloud/kiro-manager-lite/releases' }
  storage.set('kal:update-check:v1', JSON.stringify({ checkedAt: Date.now(), result: old }))
  await Promise.all([store.initialize(current), store.initialize(current)])
  focus()
  await settle()
  assert.equal(events.checks, 1)
  assert.deepEqual(events.downloads, ['1.1.1'])
  assert.equal(store.hasUpdate, true)
  assert.equal(store.phase, 'ready')
  assert.equal(store.modalOpen, false)
  assert.equal(store.overlayOpen, false)
  assert.deepEqual(events.installs, [])
  store.showModal()
  assert.equal(store.modalOpen, true)
  store.closeModal()
  assert.equal(store.modalOpen, false)
  assert.deepEqual(events.installs, [])
  await store.installUpdate()
  assert.deepEqual(events.installs, ['1.1.1'])
})

test('manual and startup checks share an in-flight request, then use the six-hour interval and dispose', async t => {
  const { store, api, subscriptions, focus } = session(t)
  const pending = Promise.withResolvers()
  const check = t.mock.method(api, 'checkUpdate', () => pending.promise)
  const first = store.initialize(current)
  const manual = store.checkNow()
  focus()
  await settle()
  assert.equal(check.mock.callCount(), 1)
  pending.resolve(ok(release(current)))
  await Promise.all([first, manual])
  assert.equal(store.hasUpdate, false)
  t.mock.timers.tick(sixHours - 1)
  focus()
  await settle()
  assert.equal(check.mock.callCount(), 1)
  t.mock.timers.tick(1)
  await settle()
  assert.equal(check.mock.callCount(), 2)
  store.dispose()
  assert.equal(subscriptions.size, 0)
  assert.equal(getEventListeners(window, 'focus').length, 0)
  t.mock.timers.tick(sixHours * 2)
  focus()
  await settle()
  assert.equal(check.mock.callCount(), 2)
})

test('verified progress stays in the background and an obsolete installer cannot be launched', async t => {
  const { store, api, push, events } = session(t)
  const pending = Promise.withResolvers()
  const download = t.mock.method(api, 'downloadUpdate', () => pending.promise)
  const first = store.initialize(current)
  await settle()
  assert.equal(store.phase, 'downloading')
  assert.equal(store.busy, true)
  assert.equal(store.overlayOpen, false)
  push(progress('1.1.1', 'verifying'))
  assert.equal(store.phase, 'verifying')
  assert.equal(store.busy, true)
  await store.startUpdate(true)
  assert.equal(download.mock.callCount(), 1)
  await store.installUpdate()
  assert.deepEqual(events.installs, [])
  pending.resolve(ok(progress('1.1.1', 'ready')))
  await first
  await settle()
  assert.equal(store.phase, 'ready')
  assert.equal(store.busy, false)
  store.result = release('1.1.2')
  await store.installUpdate()
  assert.deepEqual(events.installs, [])
})

test('cancel suppresses silent retries for that release only', async t => {
  const { store, events, state } = session(t)
  await store.initialize(current)
  await settle()
  await store.cancelUpdate()
  assert.equal(events.cancellations, 1)
  assert.equal(store.overlayOpen, false)
  t.mock.timers.tick(sixHours)
  await settle()
  assert.deepEqual(events.downloads, ['1.1.1'])
  state.release = release('1.1.2')
  t.mock.timers.tick(sixHours)
  await settle()
  assert.deepEqual(events.downloads, ['1.1.1', '1.1.2'])
  assert.equal(store.modalOpen, false)
  assert.deepEqual(events.installs, [])
})

test('a new session respects a canceled version and refreshes the cache on focus after sleep', async t => {
  const { store, events, state, focus } = session(t)
  await store.initialize(current)
  await settle()
  await store.cancelUpdate()
  store.dispose()
  const reopened = useUpdateStore(createPinia())
  await reopened.initialize(current)
  await settle()
  assert.equal(reopened.hasUpdate, true)
  assert.deepEqual(events.downloads, ['1.1.1'])
  assert.equal(events.checks, 1)
  state.release = release('1.1.2')
  t.mock.timers.setTime(Date.now() + sixHours + 1)
  focus()
  await settle()
  assert.equal(events.checks, 2)
  assert.deepEqual(events.downloads, ['1.1.1', '1.1.2'])
  assert.equal(reopened.modalOpen, false)
  assert.deepEqual(events.installs, [])
  reopened.dispose()
})

test('an unsuccessful download stays quiet and a user can retry it explicitly', async t => {
  const { store, api, events } = session(t)
  const download = t.mock.method(api, 'downloadUpdate', async () => ({ success: false, error: 'Offline' }), { times: 1 })
  await store.initialize(current)
  await settle()
  assert.equal(store.phase, 'error')
  assert.equal(store.modalOpen, false)
  assert.equal(store.overlayOpen, false)
  await store.checkInBackground()
  assert.equal(download.mock.callCount(), 1)
  await store.startUpdate()
  assert.equal(store.phase, 'ready')
  assert.equal(store.modalOpen, true)
  assert.deepEqual(events.downloads, ['1.1.1'])
  assert.deepEqual(events.installs, [])
})

test('release without a platform asset can notify but never downloads, installs or opens a link silently', async t => {
  const { store, state, events } = session(t)
  delete state.release.asset
  await store.initialize(current)
  await settle()
  assert.equal(store.hasUpdate, true)
  assert.equal(store.modalOpen, false)
  assert.deepEqual(events.downloads, [])
  assert.deepEqual(events.installs, [])
  assert.deepEqual(events.links, [])
})


test('a slow initial check does not defer the next check to twelve hours', async t => {
  const { api, store } = session(t)
  const pending = Promise.withResolvers()
  const check = t.mock.method(api, 'checkUpdate', () => pending.promise)
  const first = store.initialize(current)
  await settle()
  t.mock.timers.tick(1500)
  pending.resolve(ok(release(current)))
  await first
  t.mock.timers.tick(sixHours - 1500)
  await settle()
  t.mock.timers.tick(1500)
  await settle()
  assert.equal(check.mock.callCount(), 2)
})

test('disposing with a pending check cannot create a late background download', async t => {
  const { api, store, events, subscriptions } = session(t)
  const pending = Promise.withResolvers()
  t.mock.method(api, 'checkUpdate', () => pending.promise)
  const first = store.initialize(current)
  await settle()
  store.dispose()
  pending.resolve(ok(release()))
  await first
  await settle()
  assert.equal(subscriptions.size, 0)
  assert.deepEqual(events.downloads, [])
})

test('rapid install clicks only start one installer', async t => {
  const { api, store } = session(t)
  const pending = Promise.withResolvers()
  const install = t.mock.method(api, 'installUpdate', () => pending.promise)
  await store.initialize(current)
  await settle()
  const first = store.installUpdate()
  const second = store.installUpdate()
  pending.resolve(ok({ quitting: true }))
  await Promise.all([first, second])
  assert.equal(install.mock.callCount(), 1)
})

test('untrusted release links and damaged checksums cannot start a silent download', async t => {
  const { store, state, events } = session(t)
  state.release.asset.url = state.release.asset.url.replace('leongyuyung/kiro-desk', 'lucks-cloud/kiro-manager-lite')
  await store.initialize(current)
  assert.equal(store.hasUpdate, false)
  state.release = release()
  state.release.asset.sha256 = 'missing'
  await store.checkInBackground()
  assert.equal(store.hasUpdate, false)
  assert.deepEqual(events.downloads, [])
  assert.deepEqual(events.installs, [])
  assert.deepEqual(events.links, [])
})

// Render the production SFCs with a tiny Vue host, an in-memory router and
// pass-through Ant containers. No browser, external navigation or native UI.
const element = (tag, text = '') => ({ tag, text, props: {}, children: [] })
const renderer = createRenderer({
  createElement: tag => element(tag),
  createText: text => element('#text', text),
  createComment: () => element('#comment'),
  setText: (node, text) => { node.text = text },
  setElementText: (node, text) => { node.text = text; node.children = [] },
  patchProp: (node, key, _, value) => { node.props[key] = value },
  insert(node, parent, anchor) {
    if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1)
    node.parent = parent
    parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, node)
  },
  remove(node) {
    node.parent.children.splice(node.parent.children.indexOf(node), 1)
    node.parent = null
  },
  parentNode: node => node.parent,
  nextSibling: node => node.parent.children[node.parent.children.indexOf(node) + 1]
})
const nodes = node => [node, ...node.children.flatMap(nodes)]
const content = node => node.text + node.children.map(content).join('')
async function mount(t, Component, pinia) {
  const root = element('root')
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ['home', 'about'].map(name => ({ path: '/' + name, name, component: Component }))
  })
  await router.push('/home')
  const app = renderer.createApp(Component)
  app.use(pinia)
  app.use(router)
  for (const tag of ['button', 'modal', 'progress', 'menu', 'menu-item']) {
    app.component('a-' + tag, (attrs, { slots }) =>
      tag === 'modal' && !attrs.open ? null : h(tag, attrs, [slots.default?.(), slots.footer?.()]))
  }
  app.mount(root)
  t.after(() => app.unmount())
  return { router, all: () => nodes(root), text: () => content(root) }
}

test('About keeps version, author, fork and upstream attribution without runtime, community or payment clutter', async t => {
  const { pinia, events, store } = session(t)
  const page = await mount(t, About, pinia)
  assert.equal(page.text().split(current).length - 1, 1)
  assert.match(page.text(), /leongyuyung/)
  assert.doesNotMatch(page.text(), /FixtureOS|FixtureRuntime|FixtureNode|Built with|Community|WeChat|Alipay|Support\b/i)
  const links = page.all().filter(n => n.tag === 'a')
  const fork = links.find(n => n.props.href === github)
  const author = links.find(n => n.props.href === 'https://github.com/leongyuyung')
  const upstream = links.filter(n => n.props.href === 'https://github.com/lucks-cloud/kiro-manager-lite')
  assert.ok(fork && author)
  assert.equal(upstream.length, 1)
  assert.match(content(upstream[0]), /Kiro\s*Manager\s*Lite/i)
  assert.equal(page.all().find(n => n.tag === 'li').children[0], upstream[0])
  assert.ok(page.text().indexOf('Credits') >= 0 && page.text().indexOf('Credits') < page.text().indexOf(content(upstream[0])))
  assert.deepEqual(events.links, [])
  for (const link of [fork, author, upstream[0]]) link.props.onClick({ preventDefault() {} })
  assert.deepEqual(events.links, [github, 'https://github.com/leongyuyung', upstream[0].props.href])
  const check = page.all().find(n => n.tag === 'button' && /check for updates/i.test(content(n)))
  assert.ok(check)
  await check.props.onClick()
  await settle()
  assert.equal(events.checks, 1)
  assert.equal(store.modalOpen, true)
  store.closeModal()
  await nextTick()
  assert.match(page.text(), /ready to install/i)
  page.all().find(n => n.tag === 'button' && /Install update/.test(content(n))).props.onClick()
  assert.equal(store.modalOpen, true)
  assert.deepEqual(events.installs, [])
})

test('horizontal navigation places one update indicator on About only', async t => {
  const { store, pinia } = session(t)
  const page = await mount(t, TopNav, pinia)
  const marks = () => page.all().filter(n => n.props.class === 'topnav-update-dot')
  assert.equal(marks().length, 0)
  await store.initialize(current)
  await settle()
  assert.equal(marks().length, 1)
  assert.equal(marks()[0].parent.props['aria-label'], 'About — update available')
  assert.equal(marks()[0].props['aria-hidden'], 'true')
})

test('the About indicator follows updates in both sidebar sizes and navigation stays usable', async t => {
  const { store, pinia, settings, events } = session(t)
  const sidebar = await mount(t, Sidebar, pinia)
  const about = () => sidebar.all().find(n => n.tag === 'button' && /^About/.test(n.props['aria-label']))
  assert.equal(about().props['aria-label'], 'About')
  await store.initialize(current)
  await settle()
  for (const collapsed of [false, true]) {
    settings.settings.sidebarCollapsed = collapsed
    await nextTick()
    assert.match(about().props['aria-label'], /update|new version|1\.1\.1/i)
    const marks = sidebar.all().filter(n => n.props.class === 'desk-update-dot')
    assert.equal(marks.length, 1)
    assert.equal(marks[0].parent, about())
    assert.equal(marks[0].props['aria-hidden'], 'true')
  }
  about().props.onClick()
  await settle()
  assert.equal(sidebar.router.currentRoute.value.name, 'about')
  assert.equal(about().props['aria-current'], 'page')
  assert.deepEqual(events.installs, [])
  store.result = release(current)
  await nextTick()
  assert.equal(about().props['aria-label'], 'About')
  assert.ok(!nodes(about()).some(n => n.tag === 'span' && n.props['aria-hidden'] === 'true'))
})

test('the update dialog remains silent until opened and only its install button starts installation', async t => {
  const { store, pinia, state, events } = session(t)
  state.release.notes = ''
  const dialog = await mount(t, UpdateDialog, pinia)
  await store.initialize(current)
  await settle()
  assert.equal(dialog.all().some(n => n.tag === 'modal'), false)
  assert.deepEqual(events.installs, [])
  store.showModal()
  await nextTick()
  const install = dialog.all().find(n => n.tag === 'button' && /install/i.test(content(n)))
  assert.ok(install)
  assert.deepEqual(events.installs, [])
  await install.props.onClick()
  await settle()
  assert.deepEqual(events.installs, ['1.1.1'])
})
