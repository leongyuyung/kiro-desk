import * as os from 'node:os'
import { existsSync as existsLocalFile, readFileSync as readLocalFile } from 'node:fs'
import { request as requestHttp } from 'node:http'
import { join, resolve, sep } from 'node:path'
import { Agent, ProxyAgent, fetch as undiciFetch } from 'undici'

let sandbox

export function configurePlatform(config) {
  sandbox = config
}

export const app = {
  getVersion: () => '1.0.0',
  isPackaged: false,
  getPath: (name) => name === 'home' ? homedir() : join(sandbox.dir, name)
}
export const ipcMain = { on() {} }
export default { app, ipcMain }
export { Agent, ProxyAgent, os }
export * from 'node:os'

export function homedir() {
  return join(sandbox.dir, 'home')
}

export function hostname() {
  return 'kiro-simulation'
}

export function readFileSync(path, options) {
  const target = resolve(path)
  if (!target.startsWith(resolve(sandbox.dir) + sep)) {
    throw new Error('Simulation blocked a machine identity read outside the sandbox')
  }
  return readLocalFile(target, options)
}

export function existsSync(path) {
  const target = resolve(path)
  return target.startsWith(resolve(sandbox.dir) + sep) && existsLocalFile(target)
}

export function assertKeyGatewaySupported() {}

export function findBinary() {
  return null
}

export function execFileSync() {
  throw new Error('Host process execution disabled in simulation')
}

export const execFile = execFileSync

function loopbackTarget(hostname, path) {
  if (!/(^|\.)(kiro\.dev|amazonaws\.com)$/i.test(hostname)) {
    throw new Error('Simulation blocked unexpected upstream host: ' + hostname)
  }
  return new URL(sandbox.origin + path)
}

export function request(options, respond) {
  const target = loopbackTarget(options.hostname, options.path)
  const headers = { ...options.headers, 'x-simulation-upstream': options.hostname }
  return requestHttp(target, { method: options.method, timeout: options.timeout, headers }, respond)
}

export function fetch(input, options) {
  const source = new URL(input)
  const target = loopbackTarget(source.hostname, source.pathname + source.search)
  const headers = new Headers(options.headers)
  headers.set('x-simulation-upstream', source.hostname)
  return undiciFetch(target, { ...options, headers, dispatcher: sandbox.agent, redirect: 'manual' })
}
