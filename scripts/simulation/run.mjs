import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire, registerHooks } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { Agent } from 'undici'
import { configurePlatform } from './platform.mjs'
import { startUpstream } from './upstream.mjs'
import { runScenarios } from './scenarios.mjs'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const reportIndex = process.argv.indexOf('--report-dir')
const reportDir = reportIndex === -1 ? undefined : process.argv[reportIndex + 1]
if (reportIndex !== -1 && !reportDir) throw new Error('Supply a path after --report-dir')
const dir = await mkdtemp(join(scriptDir, '.sandbox-'))
const platformFile = join(scriptDir, 'platform.mjs')
const upstream = await startUpstream()
const agent = new Agent({ keepAliveTimeout: 1000 })
configurePlatform({ dir, origin: upstream.origin, agent })
globalThis.__kiroSimulationWindow = {
  matchMedia: () => ({ matches: false, addEventListener() {} })
}

const report = {
  generatedAt: new Date().toISOString(),
  platform: process.platform,
  runtime: process.version,
  isolation: 'Synthetic credentials, disposable store and IDE directories, loopback HTTP only.',
  scenarios: [],
  beyondScope: [
    'Live Kiro or AWS authorization, browser OAuth callbacks, installed IDE/CLI execution and macOS Keychain.',
    'Production TLS, upstream availability, real accounts, charges, or quota accuracy.'
  ]
}

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'electron') return { url: pathToFileURL(platformFile).href, shortCircuit: true }
    return next(specifier, context)
  }
})

async function availablePorts(count) {
  const sockets = Array.from({ length: count }, () => createServer())
  await Promise.all(sockets.map((socket) => {
    socket.listen(0, '127.0.0.1')
    return once(socket, 'listening')
  }))
  const ports = sockets.map((socket) => socket.address().port)
  await Promise.all(sockets.map((socket) => new Promise((done) => socket.close(done))))
  return ports
}

async function compileBackend() {
  for (const name of ['userData', 'home', 'appdata', 'localappdata', 'xdg', 'xdg-data']) {
    await mkdir(join(dir, name))
  }
  const routes = new Set(['https', 'node:https', 'os', 'node:os', 'undici', 'child_process', 'node:child_process'])
  const outfile = join(dir, 'backend.cjs')
  await build({
    entryPoints: [join(scriptDir, 'backend.ts')],
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile,
    alias: { '@': resolve(scriptDir, '../../src/renderer/src'), '@shared': resolve(scriptDir, '../../src/shared') },
    define: { 'import.meta.hot': 'undefined', window: 'globalThis.__kiroSimulationWindow', ...Object.fromEntries(Object.entries({
      APPDATA: join(dir, 'appdata'),
      LOCALAPPDATA: join(dir, 'localappdata'),
      XDG_CONFIG_HOME: join(dir, 'xdg'),
      XDG_DATA_HOME: join(dir, 'xdg-data'),
      HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: ''
    }).map(([key, value]) => [`process.env.${key}`, JSON.stringify(value)])) },
    plugins: [{
      name: 'simulation-boundaries',
      setup(plugin) {
        plugin.onResolve({ filter: /^(?:node:)?(?:fs|https|os|undici|child_process)$|^\.\/kiroCapability$|^\.\/proxyClientInstall$|^@\/utils\/now$/ }, ({ path, importer }) => {
          const cliAuth = importer.endsWith('kiroCliAuth.ts')
          if (path === '@/utils/now') return { path: join(scriptDir, 'clock.ts') }
          const isolatedFs = (path === 'fs' || path === 'node:fs') && (importer.endsWith('kiroEndpoints.ts') || cliAuth)
          if (routes.has(path) || path === './kiroCapability' || isolatedFs || (path === './proxyClientInstall' && cliAuth)) {
            return { path: platformFile, external: true }
          }
        })
      }
    }]
  })
  return createRequire(import.meta.url)(outfile)
}

async function scenario(name, run) {
  const started = performance.now()
  try {
    const evidence = await run()
    report.scenarios.push({ name, result: 'passed', ms: Math.round(performance.now() - started), evidence })
    console.log('PASS', name)
  } catch (error) {
    report.scenarios.push({ name, result: 'failed', ms: Math.round(performance.now() - started), error: error.code ?? error.name })
    console.error('FAIL', name, error)
  } finally {
    upstream.setBehavior()
  }
}

let backend
try {
  backend = await compileBackend()
  assert.ok(resolve(backend.getStorePath()).startsWith(resolve(dir) + sep), 'Electron store escaped sandbox')
  const settingsPath = resolve(backend.kiroSettingsPath())
  assert.ok(settingsPath.startsWith(resolve(dir) + sep), 'IDE settings escaped sandbox')
  await mkdir(dirname(settingsPath), { recursive: true })
  const settings = { 'editor.fontSize': 15 }
  await writeFile(settingsPath, JSON.stringify(settings), 'utf8')
  const globalStorage = join(dirname(settingsPath), 'globalStorage')
  await mkdir(globalStorage)
  await writeFile(join(globalStorage, 'storage.json'), JSON.stringify({ 'telemetry.machineId': '0123456789abcdef'.repeat(4) }))
  await runScenarios({ backend, upstream, scenario, sandbox: dir, availablePorts, settingsPath, settings })
  assert.deepEqual(JSON.parse(await readFile(settingsPath, 'utf8')), {
    ...settings,
    'codewhisperer.config.krsEndpoints': [],
    'codewhisperer.config.cpsEndpoints': []
  }, 'Only synthetic endpoint settings should be restored')
} catch (error) {
  report.scenarios.push({ name: 'Simulation environment', result: 'failed', error: error.code ?? error.name })
  console.error(error)
} finally {
  backend?.shutdownKeyServiceSync()
  backend?.shutdownProxySync()
  backend?.flushProxyData()
  backend?.flushRefreshTaskLog()
  backend?.flushGatewayHistory()
  backend?.flushUsageHistory()
  backend?.flushStore()
  hooks.deregister()
  delete globalThis.__kiroSimulationWindow
  await agent.destroy()
  await upstream.close()
  const [actualDir, actualParent] = await Promise.all([realpath(dir), realpath(scriptDir)])
  assert.ok(actualDir.startsWith(join(actualParent, '.sandbox-')), 'Refusing to remove a path outside the simulation workspace')
  await rm(actualDir, { recursive: true, force: true, maxRetries: 3 })
}

const passed = report.scenarios.filter((test) => test.result === 'passed').length
report.summary = { passed, failed: report.scenarios.length - passed, requests: upstream.calls.length }
console.log(JSON.stringify(report.summary))
if (reportDir) {
  await mkdir(reportDir, { recursive: true })
  await writeFile(join(reportDir, 'simulation-results.json'), JSON.stringify(report, null, 2) + '\n')
  const lines = [
    '# Kiro Desk 多凭据集成模拟',
    '',
    `通过 ${passed} 项，失败 ${report.summary.failed} 项。模拟上游收到 ${report.summary.requests} 次请求。`,
    '',
    '| 场景 | 结果 |', '| --- | --- |',
    ...report.scenarios.map(test => `| ${test.name} | ${test.result === 'passed' ? '通过' : '失败'} |`),
    '',
    '网关使用显式选中的单个 API Key。本地代理可在账号模式或 API Key 模式内部轮询，两种来源不混池。',
    '',
    '模拟使用真实持久化、网关和本地代理，以及回环地址上的合成上游。没有使用真实账户、密钥、线上服务或现有 Kiro 用户配置。',
    '本地代理在新请求开始前检查客户端额度。已经获准并发执行的请求仍会完成，因此额度并非并发硬上限。',
    '客户端用量按原认证凭据对应的当前条目归账。删除后不重建统计，升为默认时保留归属。报告仅记录结论与计数。',
    '',
    '真实 AWS 或 Kiro 登录、IDE／CLI 可执行程序、macOS 钥匙串、生产 TLS 和真实计费不在本次模拟覆盖内。'
  ]
  await writeFile(join(reportDir, 'simulation-report.md'), lines.join('\n') + '\n')
}
process.exitCode = report.summary.failed ? 1 : 0
