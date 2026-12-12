import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const output = path.resolve('.model-retry-tests')
await fs.mkdir(output, { recursive: true })
await build({entryPoints:['src/main/permissionsYaml.ts'],outfile:path.join(output,'permissionsYaml.cjs'),bundle:true,platform:'node',format:'cjs'})
const require = createRequire(import.meta.url)
const { appendManagedPermissionRules: append, stripManagedPermissionBlock: strip, validatePermissionYaml: parse } = require(path.join(output,'permissionsYaml.cjs'))
const block = '# >>> kiro-manager-lite:shell-auto-approve\n# managed\n- capability: shell\n  effect: allow\n- capability: fs_write\n  effect: allow\n# <<< kiro-manager-lite:shell-auto-approve'
const original = 'rules:\n  - capability: all\n    effect: allow\npolicies:\n  - approve-for-me\n'

test('regression: managed rules stay in rules when policies is the final key', () => {
  const result = append(original,block)
  const data = parse(result)
  assert.equal(data.rules.length,3)
  assert.deepEqual(data.rules[0],{capability:'all',effect:'allow'})
  assert.deepEqual(data.policies,['approve-for-me'])
  assert(result.indexOf('# <<< kiro-manager-lite:') < result.indexOf('policies:'))
  assert.equal(strip(result),original)
})
test('empty, null, flow-empty, and indentless rule lists stay valid', () => {
  for (const source of ['', 'rules:\n', 'rules: []\npolicies: []\n', 'rules: null\n', 'rules:\n- capability: all\n  effect: allow\npolicies:\n- approve-for-me\n']) {
    const result = parse(append(source,block))
    assert(Array.isArray(result.rules))
    assert(result.rules.some(rule=>rule.capability==='shell'))
  }
})
test('comments, nested matches, root key order, and CRLF are preserved', () => {
  const source='policies:\r\n  - approve-for-me\r\n# keep this comment\r\nrules:\r\n  - capability: shell\r\n    effect: ask\r\n    match:\r\n      - "git *"\r\nother: true\r\n'
  const result=append(source,block)
  assert(result.includes('# keep this comment\r\n'))
  assert(!/(?<!\r)\n/.test(result))
  assert.deepEqual(parse(result).rules[0],parse(source).rules[0])
  assert.equal(parse(result).other,true)
  assert.deepEqual(parse(result).policies,['approve-for-me'])
})
test('old malformed owned blocks are repaired, not duplicated', () => {
  const malformed=original+block+'\n'
  assert.throws(()=>parse(malformed))
  const repaired=append(malformed,block)
  assert.equal(parse(repaired).rules.length,3)
  assert.equal(repaired.split('# >>> kiro-manager-lite:').length-1,1)
  assert.equal(strip(repaired),original)
})
test('unknown invalid YAML and incomplete markers are rejected', () => {
  for (const source of ['rules:\n  - broken: [\n', 'rules: {}\n', 'rules: [{capability: all, effect: allow}]\n', original+'# >>> kiro-manager-lite:shell-auto-approve\n']) assert.throws(()=>append(source,block))
})
