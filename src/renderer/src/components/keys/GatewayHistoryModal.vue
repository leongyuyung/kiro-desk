<script setup lang="ts">
/**
 * 网关调用历史：请求量 / 成功率 / 积分消耗三条曲线 + 明细表。
 *
 * 数据来自主进程按分钟聚合的时间序列（见 gatewayHistory），
 * 与账号积分历史弹窗保持同样的观感与交互。
 */
import { computed, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import { ReloadOutlined } from '@ant-design/icons-vue'
import { CHART_HEIGHT, timeTicks, useChartFrame, valueTicks } from '@/composables/useChartFrame'
import { useKeysStore } from '@/stores/keys'
import type { GatewayHistoryMetric } from '@/utils/keyEntry'
import { usePrivacy } from '@/composables/usePrivacy'
import { confirmDanger } from '@/utils/ui'
import { smoothLinePath } from '@/utils/chart'
import { displayKey, displayNote } from '@/utils/display'
import { formatDateTime } from '@/utils/format'
import type { GatewayCallPoint, KeyEntry } from '@shared/types'

const props = defineProps<{
  keyEntry: KeyEntry | null
  metric: GatewayHistoryMetric
}>()
const emit = defineEmits<{ close: [] }>()
const keysStore = useKeysStore()
const { maskKey } = usePrivacy()

const points = ref<GatewayCallPoint[]>([])
const loading = ref(false)
/** 当前展示哪条曲线，打开时取 props.metric，之后可在弹窗内切换 */
const view = ref<GatewayHistoryMetric>(props.metric)

const title = computed(() => {
  if (!props.keyEntry) return 'Gateway history'
  // 备注同样受隐私打码约束，否则这里会把卡片上遮住的备注原样显示出来
  const label =
    displayNote(props.keyEntry.note, maskKey('note')) || displayKey(props.keyEntry.key, maskKey('apiKey'))
  return `Gateway history for ${label}`
})

const loadError = ref(false)
const clearing = ref(false)
async function load(): Promise<void> {
  const id = props.keyEntry?.id
  if (!id || clearing.value) return
  loading.value = true
  loadError.value = false
  try {
    const res = await window.api.getKeyGatewayHistory(id)
    if (props.keyEntry?.id !== id) return
    if (!res.success || !res.data) throw new Error()
    // Older histories can contain successes recorded after the request minute.
    points.value = res.data.map(p => ({ ...p, requests: Math.max(p.requests, p.succeeded) }))
  } catch {
    if (props.keyEntry?.id === id) loadError.value = true
  } finally {
    if (props.keyEntry?.id === id) loading.value = false
  }
}

watch(
  () => props.keyEntry?.id,
  () => {
    points.value = []
    view.value = props.metric
    void load()
  },
  { immediate: true }
)

// ============ 汇总 ============

const summary = computed(() => {
  const list = points.value
  let requests = 0
  let succeeded = 0
  let credits = 0
  for (const p of list) {
    requests += p.requests
    succeeded += p.succeeded
    credits += p.credits
  }
  return {
    requests,
    succeeded,
    failed: requests - succeeded,
    credits,
    rate: requests ? (succeeded / requests) * 100 : 0,
    /** 有请求的分钟数，用于算平均速率 */
    activeMinutes: list.filter((p) => p.requests > 0).length
  }
})

const avgRpm = computed(() =>
  summary.value.activeMinutes ? summary.value.requests / summary.value.activeMinutes : 0
)

// ============ 曲线 ============

// y 轴标签仍在绘图区外，但比通用用量图更紧凑，给曲线留出更多横向空间。
const PAD = { top: 14, right: 16, bottom: 26, left: 58 }

// 容器宽度（量的是模板里 ref="chartBox" 的元素）、悬停命中与浮层定位见 useChartFrame
const { chartWidth, hoverIndex, hoverPoint, onMove, tooltipStyle } = useChartFrame(
  () => plot.value.points
)

/** 当前视图下每个点的取值与格式化方式 */
const viewMeta = computed(() => {
  if (view.value === 'credits') {
    return { value: (p: GatewayCallPoint) => p.credits, format: (v: number) => v.toFixed(2), label: 'Credits used' }
  }
  if (view.value === 'successRate') {
    return {
      value: (p: GatewayCallPoint) => (p.succeeded / p.requests) * 100,
      format: (v: number) => v.toFixed(2) + '%',
      label: 'Success rate'
    }
  }
  return {
    value: (p: GatewayCallPoint) => p.requests,
    format: (v: number) => String(Math.round(v)),
    label: 'Requests'
  }
})

function browseChart(event: KeyboardEvent): void {
  const last = plot.value.points.length - 1
  const current = hoverIndex.value ?? last
  switch (event.key) {
    case 'ArrowLeft': hoverIndex.value = Math.max(0, current - 1); break
    case 'ArrowRight': hoverIndex.value = Math.min(last, current + 1); break
    case 'Home': hoverIndex.value = 0; break
    case 'End': hoverIndex.value = last; break
    default: return
  }
  event.preventDefault()
}

watch([view, points], () => { hoverIndex.value = null })

interface Plotted {
  x: number
  y: number
  point: GatewayCallPoint
}

const plot = computed(() => {
  const list = view.value === 'successRate' ? points.value.filter(p => p.requests > 0) : points.value
  const innerW = Math.max(80, chartWidth.value - PAD.left - PAD.right)
  const innerH = CHART_HEIGHT - PAD.top - PAD.bottom
  const empty = { points: [] as Plotted[], line: '', area: '', yTicks: [], xTicks: [], innerW, innerH }
  if (!list.length) return empty

  const meta = viewMeta.value
  const values = list.map(meta.value)
  const maxValue = Math.max(...values, 0)
  // 成功率固定 0-100，其余按数据上界留 15% 余量
  const ceiling = maxValue > 0 ? maxValue * 1.15 : 1
  const top = view.value === 'successRate' ? 100 : view.value === 'requests' ? Math.ceil(ceiling / 4) * 4 : ceiling
  const times = list.map((p) => p.at)
  const minTime = Math.min(...times)
  const maxTime = Math.max(...times)
  const span = maxTime - minTime || 1

  const plotted: Plotted[] = list.map((point) => ({
    x: PAD.left + ((point.at - minTime) / span) * innerW,
    y: PAD.top + innerH - (meta.value(point) / top) * innerH,
    point
  }))
  if (plotted.length === 1) plotted[0].x = PAD.left + innerW / 2

  const line = smoothLinePath(plotted)
  const baseY = PAD.top + innerH
  const area = `${line} L${plotted.at(-1)!.x.toFixed(2)},${baseY} L${plotted[0].x.toFixed(2)},${baseY} Z`

  const yTicks = valueTicks(top, PAD, innerH, view.value === 'successRate' ? v => v + '%' : meta.format)
  const xTicks = timeTicks(minTime, span, list.length, PAD, innerW)

  return { points: plotted, line, area, yTicks, xTicks, innerW, innerH }
})

// ============ 明细表 ============

const rows = computed(() =>
  points.value.map(p => ({
    ...p,
    key: p.at,
    failed: p.requests - p.succeeded,
    rate: p.requests ? (p.succeeded / p.requests) * 100 : null
  })).reverse()
)

const columns = [
  { title: 'Time (by minute)', key: 'at', dataIndex: 'at', width: 170 },
  { title: 'Requests', key: 'requests', dataIndex: 'requests', width: 80, align: 'right' as const },
  { title: 'Succeeded', key: 'succeeded', dataIndex: 'succeeded', width: 80, align: 'right' as const },
  { title: 'Failed', key: 'failed', dataIndex: 'failed', width: 80, align: 'right' as const },
  { title: 'Success rate', key: 'rate', dataIndex: 'rate', width: 100, align: 'right' as const },
  { title: 'Credits', key: 'credits', dataIndex: 'credits', width: 100, align: 'right' as const }
]

function reset(): void {
  const entry = props.keyEntry
  if (!entry?.id || loading.value || clearing.value) return
  confirmDanger({
    title: 'Clear gateway statistics for this key',
    content: 'This permanently removes all local gateway totals and minute history for this key. Your account balance will stay the same.',
    okText: 'Clear',
    onOk: async () => {
      clearing.value = true
      try {
        await keysStore.resetStats(entry.id)
        if (entry.id === props.keyEntry?.id) points.value = []
        message.success('Gateway statistics cleared')
      } catch {
        message.error('Could not clear gateway statistics. Refresh and try again.')
      } finally {
        clearing.value = false
      }
    }
  })
}
</script>

<template>
  <a-modal
    :open="!!keyEntry"
    :width="920"
    centered
    :footer="null"
    class="gw-history-modal"
    :body-style="{
      height: points.length || loading ? 'clamp(500px, calc(100dvh - 110px), 760px)' : '280px',
      display: 'flex',
      flexDirection: 'column',
      gap: '12px',
      paddingTop: '8px',
      overflow: 'hidden',
      boxSizing: 'border-box'
    }"
    @cancel="emit('close')"
  >
    <template #title><div class="history-title">{{ title }}</div></template>
    <div class="gw-body">
      <div v-if="points.length" class="summary">
        <div class="sum-cell">
          <span class="muted">Chat requests</span>
          <strong>{{ summary.requests }}</strong>
        </div>
        <div class="sum-cell">
          <span class="muted">Succeeded / Failed</span>
          <strong>
            <span class="highlight">{{ summary.succeeded }}</span>
            /
            <span :style="{ color: summary.failed ? '#ff4d4f' : 'inherit' }">{{ summary.failed }}</span>
          </strong>
        </div>
        <div class="sum-cell">
          <span class="muted">Success rate</span>
          <strong>{{ summary.requests ? summary.rate.toFixed(2) + '%' : '-' }}</strong>
        </div>
        <div class="sum-cell">
          <span class="muted">Credits used</span>
          <strong>{{ summary.credits.toFixed(2) }}</strong>
        </div>
        <div class="sum-cell">
          <span class="muted">Avg. RPM</span>
          <strong>{{ avgRpm ? avgRpm.toFixed(1) : '-' }}<small> · active minutes</small></strong>
        </div>
      </div>

      <div class="toolbar">
        <a-radio-group v-model:value="view" name="gateway-history-view" aria-label="History metric" size="small" button-style="solid">
          <a-radio-button value="requests">Requests</a-radio-button>
          <a-radio-button value="successRate">Success rate</a-radio-button>
          <a-radio-button value="credits">Credits used</a-radio-button>
        </a-radio-group>
        <span class="spacer" />
        <span v-if="loadError" role="alert" class="load-error">Could not load history</span>
        <a-button size="small" :disabled="clearing" :loading="loading" @click="load">
          <template #icon><ReloadOutlined /></template>
          Refresh
        </a-button>
        <a-button size="small" danger :disabled="!points.length || loading || clearing || loadError" @click="reset">Clear</a-button>
      </div>

      <div ref="chartBox" class="chart-box">
        <svg
          v-if="plot.points.length"
          :key="view"
          class="chart"
          tabindex="0"
          role="img"
          :aria-label="viewMeta.label + ' by minute. Use left and right arrows to inspect values.'"
          @focus="hoverIndex = plot.points.length - 1"
          @blur="hoverIndex = null"
          @keydown="browseChart"
          :viewBox="`0 0 ${chartWidth} ${CHART_HEIGHT}`"
          :height="CHART_HEIGHT"
          preserveAspectRatio="none"
          @mousemove="onMove"
          @mouseleave="hoverIndex = null"
        >
          <defs>
            <linearGradient id="gw-area" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--desk-accent)" stop-opacity="0.26" />
              <stop offset="100%" stop-color="var(--desk-accent)" stop-opacity="0.02" />
            </linearGradient>
          </defs>

          <line
            v-for="tick in plot.yTicks"
            :key="`g${tick.y}`"
            :x1="PAD.left"
            :x2="chartWidth - PAD.right"
            :y1="tick.y"
            :y2="tick.y"
            class="grid"
          />
          <text
            v-for="tick in plot.yTicks"
            :key="`yt${tick.y}`"
            :x="PAD.left - 4"
            :y="tick.y + 3"
            class="axis"
            text-anchor="end"
          >{{ tick.label }}</text>
          <text
            v-for="tick in plot.xTicks"
            :key="`xt${tick.x}`"
            :x="tick.x"
            :y="CHART_HEIGHT - 8"
            class="axis"
            :text-anchor="tick.anchor"
          >{{ tick.label }}</text>

          <path :d="plot.area" fill="url(#gw-area)" />
          <path
            :d="plot.line"
            fill="none"
            stroke="var(--desk-accent)"
            stroke-width="1.8"
            stroke-linejoin="round"
          />
          <circle
            v-if="plot.points.length === 1"
            class="single-minute"
            :cx="plot.points[0].x" :cy="plot.points[0].y" r="3.5" fill="var(--desk-accent)"
          />
          <template v-if="hoverPoint">
            <line
              :x1="hoverPoint.x"
              :x2="hoverPoint.x"
              :y1="PAD.top"
              :y2="PAD.top + plot.innerH"
              class="kal-chart-cursor"
            />
            <circle :cx="hoverPoint.x" :cy="hoverPoint.y" r="3.5" fill="var(--desk-accent)" />
          </template>
        </svg>

        <div v-else class="chart-empty muted" role="status">
          <template v-if="loading">Loading…</template>
          <template v-else-if="loadError">Refresh to try again.</template>
          <template v-else-if="points.length">No chat requests with a recorded outcome.</template>
          <template v-else>
            <strong>No gateway history yet</strong>
            <span>Chat requests routed through the local gateway appear here by minute.</span>
          </template>
        </div>

        <div v-if="hoverPoint" class="chart-tip" role="status" :style="tooltipStyle">
          <div class="tip-time">{{ formatDateTime(hoverPoint.point.at) }}</div>
          <div>Requests {{ hoverPoint.point.requests }}, succeeded {{ hoverPoint.point.succeeded }}</div>
          <div v-if="hoverPoint.point.requests">
            Success rate {{ (hoverPoint.point.succeeded / hoverPoint.point.requests * 100).toFixed(2) }}%
          </div>
          <div>Credits {{ hoverPoint.point.credits.toFixed(2) }}</div>
        </div>
      </div>

      <div v-if="rows.length" class="table-wrap">
        <a-table
          :columns="columns"
          :data-source="rows"
          size="small"
          :pagination="{ pageSize: 20, size: 'small', showSizeChanger: false, hideOnSinglePage: true }"
          :scroll="{ y: '100%' }"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'at'">{{ formatDateTime(record.at) }}</template>
            <template v-else-if="column.key === 'rate'">
              <span v-if="record.rate === null" class="muted">-</span>
              <span v-else>
                {{ record.rate.toFixed(2) }}%
              </span>
            </template>
            <template v-else-if="column.key === 'failed'">
              <span :style="{ color: record.failed ? '#ff4d4f' : 'inherit' }">{{ record.failed }}</span>
            </template>
            <template v-else-if="column.key === 'credits'">{{ record.credits.toFixed(2) }}</template>
          </template>
        </a-table>
      </div>
    </div>
  </a-modal>
</template>

<style scoped>
/*
 * 高度由 modal 的 body-style 限定，这里负责把空间分给三块：
 * 汇总与工具栏固定高度，图表固定高度，表格吃掉剩余空间并在内部滚动。
 * 关键是 min-height: 0——没有它，flex 子项会被内容撑开导致整体溢出弹窗。
 */
.gw-body { display: flex; flex-direction: column; gap: 12px; flex: 1 1 0; min-height: 0; }
.history-title { margin-right: 32px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.summary {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  padding-bottom: 12px;
  border-bottom: 1px solid var(--desk-line);
}
.highlight { color: var(--desk-accent); }
.load-error { color: var(--desk-secondary); font-size: 12px; }
.sum-cell + .sum-cell { border-left: 1px solid var(--desk-line); padding-left: 16px; }
.sum-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 2px 0;
  font-size: 12px;
}
.sum-cell strong { font-size: 16px; font-variant-numeric: tabular-nums; }
.sum-cell small { font-size: 11px; font-weight: 400; color: var(--kal-muted); }
.toolbar { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
.spacer { flex: 1 1 auto; }
.chart-box { position: relative; flex: 0 0 auto; }
.chart { display: block; width: 100%; }
.chart:focus-visible { outline: 2px solid var(--desk-accent); outline-offset: 2px; }
@media (prefers-reduced-motion: no-preference) {
  /* The SVG key changes with the metric. Keep grid, axes and cursor stable. */
  .chart > path, .chart > .single-minute {
    animation: chart-in var(--desk-motion-pane) var(--desk-motion-ease);
  }
}
@keyframes chart-in { from { opacity: .35; } }

.grid { stroke: var(--kal-border); stroke-width: 1; }
.axis { fill: var(--kal-muted); font-size: 10px; }
/* 悬停竖线 .kal-chart-cursor 与积分变化弹窗共用，在 assets/styles.css */
.chart-empty { display: flex; flex-direction: column; gap: 6px; align-items: center; justify-content: center; height: 220px; }
.chart-empty strong { color: var(--desk-text); font-size: 16px; }
.chart-tip {
  position: absolute;
  z-index: 2;
  padding: 6px 9px;
  border-radius: 8px;
  background: var(--kal-tip-bg, rgba(0, 0, 0, 0.82));
  color: #fff;
  font-size: 12px;
  line-height: 1.6;
  pointer-events: none;
  white-space: nowrap;
}
.tip-time { margin-bottom: 2px; opacity: 0.8; }
/*
 * 表格吃掉剩余高度。整条 flex 链都要 min-height: 0，
 * 否则表体按内容高度撑开，分页会被顶到弹窗外面。
 */
.table-wrap { flex: 1 1 0; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
.table-wrap :deep(.ant-table-wrapper) { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; }
.table-wrap :deep(.ant-spin-nested-loading) { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; }
.table-wrap :deep(.ant-spin-container) { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; }
.table-wrap :deep(.ant-table) { flex: 1 1 0; min-height: 0; }
.table-wrap :deep(.ant-table-container) { display: flex; flex-direction: column; height: 100%; }
.table-wrap :deep(.ant-table-body) { flex: 1 1 0; min-height: 0; overflow: auto !important; }
/* 表头与分页固定高度，只有表体伸缩并滚动 */
.table-wrap :deep(.ant-table-header),
.table-wrap :deep(.ant-table-pagination) { flex: 0 0 auto; }
.table-wrap :deep(.ant-table-pagination) { margin: 8px 0 0; }
.muted { color: var(--kal-muted); }
</style>
