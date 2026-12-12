import assert from 'node:assert/strict'
import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { NtExecutable, NtExecutableResource } from 'pe-library'
import { Data, Resource } from 'resedit'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const [sourceArg, destinationArg] = process.argv.slice(2)
if (process.platform !== 'win32' || !sourceArg || !destinationArg) {
  throw new Error('Usage on Windows: node scripts/review/brand-runtime.mjs <existing-runtime.exe> <new-preview.exe>')
}
const verifyOnly = sourceArg === '--verify'
const source = verifyOnly ? null : resolve(sourceArg)
const destination = resolve(destinationArg)
const icon = resolve(repo, 'resources/icons/kiro-desk-icon.ico')
if (!verifyOnly) {
  assert.notEqual(source.toLowerCase(), destination.toLowerCase(), 'Keep the original executable as a fallback.')
  assert.ok(!existsSync(destination), 'Choose a new preview executable path instead of overwriting an existing binary.')
  copyFileSync(source, destination)
  const edit = spawnSync(resolve(repo, 'node_modules/electron-winstaller/vendor/rcedit.exe'), [
    destination, '--set-icon', icon,
    '--set-version-string', 'FileDescription', 'Kiro Desk',
    '--set-version-string', 'ProductName', 'Kiro Desk',
    '--set-version-string', 'InternalName', 'KiroDesk',
    '--set-version-string', 'OriginalFilename', basename(destination)
  ], { windowsHide: true, encoding: 'utf8' })
  if (edit.error || edit.status !== 0) throw edit.error ?? new Error(edit.stderr || `Resource editor exited ${edit.status}`)
}

const executable = NtExecutable.from(readFileSync(destination), { ignoreCert: true })
const resources = NtExecutableResource.from(executable)
const expected = Data.IconFile.from(readFileSync(icon)).icons.map(frame => frame.data)
const groups = Resource.IconGroupEntry.fromEntries(resources.entries)
assert.ok(groups.some(group => {
  const embedded = group.getIconItemsFromEntries(resources.entries)
  return embedded.length === expected.length && expected.every(frame => embedded.some(item =>
    (item.width || 256) === frame.width && (item.height || 256) === frame.height && item.isRaw() && frame.isRaw()
    && Buffer.from(item.bin).equals(Buffer.from(frame.bin))))
}), 'The executable must contain the exact transparent icon frames.')
console.log(JSON.stringify({ executable: destination, iconSizes: expected.map(frame => frame.width), verified: true }))
