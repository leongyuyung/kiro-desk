<script setup lang="ts">
import { computed } from 'vue'
import type { BonusUsage } from '@shared/types'
import { formatCreditsGrouped, formatDate } from '@/utils/format'

const props = withDefaults(defineProps<{
  used?: number
  total?: number
  percent?: number
  precision?: boolean
  label?: string
  unreported?: boolean
  baseUsed?: number
  baseTotal?: number
  trialUsed?: number
  trialTotal?: number
  trialExpiry?: string
  bonuses?: BonusUsage[]
  bonusUsed?: number
  bonusTotal?: number
}>(), { precision: false, label: 'credits', unreported: false })

function isAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function formatAmount(value: number | undefined): string {
  return isAmount(value) ? formatCreditsGrouped(value, props.precision) : '—'
}

const used = computed(() => !props.unreported && isAmount(props.used) ? props.used : undefined)
const total = computed(() => !props.unreported && isAmount(props.total) ? props.total : undefined)
const remaining = computed(() =>
  used.value !== undefined && total.value !== undefined
    ? Math.max(0, total.value - used.value)
    : undefined
)
const percentage = computed(() => {
  if (used.value === undefined || total.value === undefined || total.value <= 0) return undefined
  const fraction = typeof props.percent === 'number' && Number.isFinite(props.percent)
    ? props.percent
    : used.value / total.value
  return Math.min(1, Math.max(0, fraction)) * 100
})
const percentageText = computed(() => {
  const value = percentage.value
  if (value === undefined) return '—'
  if (value > 0 && value < 0.1) return '<0.1% used'
  if (value > 99.9 && value < 100) return '>99.9% used'
  return `${Math.round(value * 10) / 10}% used`
})

const resource = computed(() => props.label?.trim() || 'credits')
const remainingLabel = computed(() => /^credits?$/i.test(resource.value) ? 'remaining' : `${resource.value} remaining`)

interface BreakdownRow {
  key: string
  name: string
  used?: number
  total?: number
  expiry?: string
  note?: string
}
const breakdown = computed<BreakdownRow[]>(() => {
  const rows: BreakdownRow[] = []
  if (isAmount(props.baseTotal) || (isAmount(props.baseUsed) && props.baseUsed > 0)) {
    rows.push({ key: 'base', name: 'Base credits', used: props.baseUsed, total: props.baseTotal })
  }
  // A normal response also supplies zeroes for an absent trial.
  if ((isAmount(props.trialUsed) && props.trialUsed > 0) ||
      (isAmount(props.trialTotal) && props.trialTotal > 0) || props.trialExpiry) {
    rows.push({
      key: 'trial', name: 'Trial credits', used: props.trialUsed,
      total: props.trialTotal, expiry: props.trialExpiry
    })
  }
  for (const [index, bonus] of (props.bonuses ?? []).entries()) {
    rows.push({
      key: `bonus-${index}-${bonus.code || bonus.name}`,
      name: bonus.name || 'Bonus credits', used: bonus.current, total: bonus.limit,
      expiry: bonus.expiresAt, note: [bonus.bonusType, bonus.description].filter(Boolean).join(' · ')
    })
  }
  // Older key records can contain the bonus amounts without individually named bonuses.
  if (!props.bonuses?.length && ((isAmount(props.bonusUsed) && props.bonusUsed > 0) ||
      (isAmount(props.bonusTotal) && props.bonusTotal > 0))) {
    rows.push({ key: 'bonus-total', name: 'Bonus credits', used: props.bonusUsed, total: props.bonusTotal })
  }
  return rows
})
</script>

<template>
  <div class="detail-credit-summary" role="group" :aria-label="`${resource} usage`">
    <div class="detail-credit-topline">
      <p class="detail-credit-balance">
        <strong class="detail-credit-value">{{ formatAmount(remaining) }}</strong>
        <span class="detail-credit-unit">{{ remainingLabel }}</span>
      </p>
      <span class="detail-credit-percent" :aria-label="percentage === undefined ? 'Usage percentage unavailable' : undefined">
        {{ percentageText }}
      </span>
    </div>
    <div
      v-if="percentage !== undefined"
      class="detail-credit-track"
      role="meter"
      :aria-label="`${resource} used`"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuenow="percentage"
      :aria-valuetext="percentageText"
    >
      <span :style="{ width: percentage + '%' }"></span>
    </div>
    <dl class="detail-credit-facts">
      <div><dt>Used</dt><dd>{{ formatAmount(used) }}</dd></div>
      <div><dt>Total</dt><dd>{{ formatAmount(total) }}</dd></div>
    </dl>

    <table v-if="breakdown.length" class="detail-credit-breakdown" aria-label="Credit breakdown">
      <thead><tr><th scope="col">Source</th><th scope="col">Used</th><th scope="col">Total</th></tr></thead>
      <tbody>
        <tr v-for="row in breakdown" :key="row.key">
          <th scope="row">
            {{ row.name }}
            <span v-if="row.expiry" class="detail-secondary-line">Expires {{ formatDate(row.expiry) }}</span>
            <span v-if="row.note" class="detail-secondary-line">{{ row.note }}</span>
          </th>
          <td>{{ formatAmount(row.used) }}</td>
          <td>{{ formatAmount(row.total) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
