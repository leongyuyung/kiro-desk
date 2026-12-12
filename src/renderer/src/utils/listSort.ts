import { ref, watch, type Ref } from 'vue'

/**
 * 账号与 API Key 列表共用的排序。
 *
 * 排序项是「字段 + 方向」。菜单按字段分二级：一级是字段，点它直接按Descending排；
 * 展开后的二级里可改选Descending或Ascending（见 SortMenu）。
 * 缺值（没同步过的用量、没有重置时间的免费档等）不论升Descending都排在最后，
 * 否则Ascending时一排空值顶在最前面，真正想看的反而被挤到下面。
 */
export type SortField =
  | 'createdAt'
  | 'email'
  | 'usage'
  | 'usedCredits'
  | 'remainingCredits'
  | 'reset'
  | 'token'
  | 'recent30'
  | 'recent60'
export type SortDir = 'asc' | 'desc'

/** 按最近一段时间实际消耗排序的两个字段，值要另外向主进程批量取 */
export const RECENT_SORT_FIELDS: readonly SortField[] = ['recent30', 'recent60']
export type SortKey = `${SortField}:${SortDir}`

export interface SortFieldOption {
  field: SortField
  label: string
}

/** 菜单里的字段顺序 */
export const SORT_FIELDS: SortFieldOption[] = [
  { field: 'createdAt', label: 'Date added' },
  { field: 'email', label: 'Email' },
  { field: 'usage', label: 'Usage' },
  { field: 'usedCredits', label: 'Credits used' },
  { field: 'remainingCredits', label: 'Credits remaining' },
  { field: 'recent30', label: 'Usage in the last 30 minutes' },
  { field: 'recent60', label: 'Usage in the last hour' },
  { field: 'reset', label: 'Days until reset' },
  { field: 'token', label: 'Token expiry' }
]

export const DIR_LABELS: Record<SortDir, string> = { desc: 'Descending', asc: 'Ascending' }

export const DEFAULT_SORT: SortKey = 'createdAt:desc'

export function parseSortKey(key: SortKey): [SortField, SortDir] {
  return key.split(':') as [SortField, SortDir]
}

/** 按钮上显示的文字，如「UsageDescending」 */
export function sortLabelOf(fields: SortFieldOption[], key: SortKey): string {
  const [field, dir] = parseSortKey(key)
  const label = fields.find((f) => f.field === field)?.label ?? fields[0].label
  return `${label}${DIR_LABELS[dir]}`
}

/** 取字段值的函数：返回 undefined / 空串表示缺值 */
type SortGetter<T> = (item: T, field: SortField) => number | string | undefined

/**
 * 按排序项比较两条记录。缺值固定排最后；邮箱按本地化字母序、不分大小写。
 * 相等时按Date addedDescending兜底，保证顺序稳定、刷新后不乱跳。
 */
export function compareBy<T>(
  key: SortKey,
  get: SortGetter<T>,
  createdAt: (item: T) => number
): (a: T, b: T) => number {
  const [field, dir] = parseSortKey(key)
  const sign = dir === 'asc' ? 1 : -1
  return (a, b) => {
    const va = get(a, field)
    const vb = get(b, field)
    const missingA = va === undefined || va === ''
    const missingB = vb === undefined || vb === ''
    if (missingA !== missingB) return missingA ? 1 : -1
    if (!missingA && !missingB) {
      const diff =
        typeof va === 'string' && typeof vb === 'string'
          ? va.localeCompare(vb, undefined, { sensitivity: 'base' })
          : Number(va) - Number(vb)
      if (diff) return diff * sign
    }
    return createdAt(b) - createdAt(a)
  }
}

/**
 * 记在 localStorage 里的排序项：切换页面、重启应用后仍沿用。
 * 读到不在 fields 里的字段（存档损坏、字段已移除）时回到默认排序。
 */
export function persistentSortKey(storageKey: string, fields: SortFieldOption[]): Ref<SortKey> {
  const valid = (key: string | null): key is SortKey => {
    if (!key) return false
    const [field, dir] = key.split(':')
    return fields.some((f) => f.field === field) && (dir === 'asc' || dir === 'desc')
  }
  const stored = localStorage.getItem(storageKey)
  const sortKey = ref<SortKey>(valid(stored) ? stored : DEFAULT_SORT)
  watch(sortKey, (key) => {
    try {
      localStorage.setItem(storageKey, key)
    } catch {
      // localStorage 不可写时只在本次会话内生效
    }
  })
  return sortKey
}
