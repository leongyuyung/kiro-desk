import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

// This client targets only the synthetic review profile started through the UI.
const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:19832')
assert.equal(origin.protocol, 'http:')
assert.equal(origin.hostname, '127.0.0.1')
const reportDir = resolve(process.argv[3] ?? 'work/review-results')
const [anonymous, authorized, malformed] = await Promise.all([
  fetch(new URL('/v1/chat/completions', origin), {
    method: 'POST', headers: { 'Content-Type': 'application/json', Connection: 'close' },
    body: '{}', signal: AbortSignal.timeout(5000)
  }),
  fetch(new URL('/v1/models', origin), {
    headers: { Authorization: 'Bearer sk-review-local-only', Connection: 'close' }, signal: AbortSignal.timeout(5000)
  }),
  fetch(new URL('/v1/chat/completions', origin), {
    method: 'POST', headers: {
      Authorization: 'Bearer sk-review-local-only', 'Content-Type': 'application/json', Connection: 'close'
    }, body: '{}', signal: AbortSignal.timeout(5000)
  })
])
const models = await authorized.json()
await Promise.all([anonymous.text(), malformed.text()])
const report = {
  transport: 'Native Electron UI → preload IPC → production local proxy → loopback HTTP',
  unauthorizedStatus: anonymous.status, authorizedStatus: authorized.status,
  authenticatedEmptyMessageStatus: malformed.status,
  cachedModels: models.data?.length ?? 0,
  containsOnlySyntheticData: true
}
assert.equal(anonymous.status, 401)
assert.equal(authorized.status, 200)
assert.equal(malformed.status, 400)
assert.ok(Array.isArray(models.data) && models.data.length > 0)
await mkdir(reportDir, { recursive: true })
await writeFile(resolve(reportDir, 'native-proxy-smoke.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify(report))
