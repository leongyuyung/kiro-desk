import { load } from 'js-yaml'

const BEGIN = '# >>> kiro-manager-lite:shell-auto-approve'
const END = '# <<< kiro-manager-lite:shell-auto-approve'
const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function stripManagedPermissionBlock(text: string): string {
  const starts = text.split(BEGIN).length - 1
  const ends = text.split(END).length - 1
  if (starts !== ends) throw new Error('权限文件中的管理器标记不完整，未修改文件。')
  return text.replace(new RegExp(`^[ \\t]*${escape(BEGIN)}[^\\n]*\\n[\\s\\S]*?^[ \\t]*${escape(END)}[^\\n]*(?:\\n|$)`, 'gm'), '')
}

export function validatePermissionYaml(text: string): Record<string, unknown> {
  const value = load(text)
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('permissions.yaml 顶层必须是映射。')
  const result = value as Record<string, unknown>
  if (result.rules != null && !Array.isArray(result.rules)) throw new Error('permissions.yaml 的 rules 必须是列表。')
  if (result.policies != null && !Array.isArray(result.policies)) throw new Error('permissions.yaml 的 policies 必须是列表。')
  return result
}

/** Insert into the rules sequence, before the next root key; retain user text and comments. */
export function appendManagedPermissionRules(text: string, managedBlock: string): string {
  const cleaned = stripManagedPermissionBlock(text)
  const base = cleaned.trim() ? cleaned : 'rules:\n'
  const original = validatePermissionYaml(base)
  const eol = base.includes('\r\n') ? '\r\n' : '\n'
  const lines = base.split(/\r?\n/)
  const header = lines.findIndex(line => /^rules[ \t]*:/.test(line))
  if (header < 0) throw new Error('permissions.yaml 缺少可识别的 rules 顶层键，未修改文件。')
  const emptyHeader = lines[header].match(/^(rules[ \t]*:)[ \t]*(?:\[\]|null|~)?[ \t]*(#.*)?$/)
  if (!emptyHeader) throw new Error('rules 使用了不支持自动编辑的行内格式，未修改文件。')
  lines[header] = emptyHeader[1] + (emptyHeader[2] ? ` ${emptyHeader[2]}` : '')
  let end = header + 1
  for (; end < lines.length; end++) {
    const line = lines[end]
    if (line.trim() && !line.trimStart().startsWith('#') && /^[^ \t-]/.test(line)) break
  }
  const firstItem = lines.slice(header + 1, end).find(line => /^[ ]*-\s/.test(line))
  const indentation = firstItem?.match(/^[ ]*/)?.[0] ?? '  '
  const block = managedBlock.split(/\r?\n/).map(line => line.startsWith('#') ? line : indentation + line).join(eol)
  const before = lines.slice(0, end).join(eol)
  const after = lines.slice(end).join(eol)
  const result = before + (before.endsWith(eol) ? '' : eol) + block + eol + after
  const final = validatePermissionYaml(result)
  const originalCount = Array.isArray(original.rules) ? original.rules.length : 0
  const addedCount = (managedBlock.match(/^- capability:/gm) ?? []).length
  if (!Array.isArray(final.rules) || final.rules.length !== originalCount + addedCount) throw new Error('新增规则未正确归入 rules，未修改文件。')
  for (const key of Object.keys(original).filter(key => key !== 'rules')) {
    if (JSON.stringify(original[key]) !== JSON.stringify(final[key])) throw new Error('其他权限配置发生变化，未修改文件。')
  }
  return result
}
