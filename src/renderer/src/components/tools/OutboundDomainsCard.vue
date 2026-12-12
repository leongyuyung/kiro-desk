<script setup lang="ts">
import DeskToolGroup from '@/components/tools/DeskToolGroup.vue'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import { formatDateTime } from '@/utils/format'
import { copyText } from '@/utils/ui'
import type { OutboundDomainEntry, OutboundRequestEvent } from '@shared/types'

const list = ref<OutboundDomainEntry[]>([])
let timer: ReturnType<typeof setInterval> | null = null
/** 上一次列表的内容签名：内容没变就不重新赋值，避免 2 秒轮询把整块重渲染 */
let lastSig = ''

async function load(): Promise<void> {
  const res = await window.api.getOutboundDomains()
  if (!res.success || !res.data) return
  // 固定按「首次出现时间」升序：新域名追加到末尾，已有的不随 lastAt 变化而跳位，消除闪烁
  const next = [...res.data].sort((a, b) => a.firstAt - b.firstAt)
  const sig = next.map((d) => `${d.host}:${d.count}`).join('|')
  if (sig === lastSig) return
  lastSig = sig
  list.value = next
}

async function clear(): Promise<void> {
  const res = await window.api.clearOutboundDomains()
  if (!res.success) return void message.error(res.error || 'Could not clear')
  list.value = []
  lastSig = ''
  message.success('Outbound domain statistics cleared')
}

const totalHosts = computed(() => list.value.length)
const totalRequests = computed(() => list.value.reduce((sum, h) => sum + h.count, 0))

// ============ 明细弹窗 ============
const detailOpen = ref(false)
const detailHost = ref<string>('') // 空串表示查看全部Domain
const detailLoading = ref(false)
const events = ref<OutboundRequestEvent[]>([])

async function openDetail(host?: string): Promise<void> {
  detailHost.value = host || ''
  detailOpen.value = true
  detailLoading.value = true
  try {
    const res = await window.api.getOutboundEvents(host)
    events.value = res.success && res.data ? res.data : []
  } finally {
    detailLoading.value = false
  }
}

const detailTitle = computed(() =>
  detailHost.value ? `Outbound details · ${detailHost.value}` : 'Outbound details · all domains'
)

/** 时间戳（yyyymmdd-hhmmss），用于导出文件名 */
function stamp(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/** 下载当前明细为 xlsx（时间 / 域名 / 完整地址三列） */
async function downloadDetail(): Promise<void> {
  if (!events.value.length) return
  const sheet = {
    name: 'Outbound details',
    columns: [
      { title: 'Time', width: 22, format: 'datetime' as const },
      { title: 'Domain', width: 34 },
      { title: 'Full URL', width: 90, format: 'link' as const }
    ],
    rows: events.value.map((e) => [e.at, e.host, e.url])
  }
  const scope = detailHost.value ? detailHost.value.replace(/[^\w.-]/g, '_') : 'all'
  const res = await window.api.exportToXlsx(sheet, `outbound-${scope}-${stamp()}.xlsx`)
  if (!res.success) message.error(res.error || 'Export failed')
  else if (res.data?.saved) message.success('Details exported')
}

onMounted(() => {
  void load()
  // 边用边更新：应用发起新请求 / 内置浏览器导航后，这里每 2 秒刷新一次
  timer = setInterval(() => void load(), 2000)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <DeskToolGroup title="Outbound domains">
    <template #status>{{ totalHosts }} {{ totalHosts === 1 ? 'domain' : 'domains' }} · {{ totalRequests }} {{ totalRequests === 1 ? 'request' : 'requests' }}</template>
    <template #description>Hosts contacted by account refresh, usage, sign-in, proxy requests, and the built-in browser.</template>
    <template #actions>      <a-space>
        <a-button size="small" :disabled="!totalRequests" @click="openDetail()">

          Details
        </a-button>
        <a-button size="small" danger :disabled="!totalHosts" @click="clear">

          Clear
        </a-button>
      </a-space></template>
    <div v-if="totalHosts" class="plain-table-wrap"><table class="plain-table">
      <thead><tr><th scope="col">Domain</th><th scope="col">Requests</th><th scope="col"><span class="sr-label">Details</span></th></tr></thead>
      <tbody><tr v-for="d in list" :key="d.host">
        <td><code :title="d.sample">{{ d.host }}</code></td><td>{{ d.count }}</td>
        <td class="last-action"><button type="button" class="row-action" :aria-label="'Details for ' + d.host" @click="openDetail(d.host)">View details</button></td>
      </tr></tbody>
    </table></div>
    <p v-else class="empty muted">No outbound requests recorded yet.</p>
    <p class="setting-note">Hosts and subdomains are counted separately. Only domains, URLs and times are recorded. Request bodies and query parameters are excluded. Counts reset when the app restarts.</p>
    <a-modal
      v-model:open="detailOpen"
      :title="detailTitle"
      :width="760"
      centered
    >
      <a-spin :spinning="detailLoading">
        <div class="detail-body">
          <div class="detail-meta muted">
            {{ events.length }} records, newest first
          </div>
          <div class="detail-list">
            <div v-for="(ev, i) in events" :key="i" class="detail-row">
              <span class="ev-time muted">{{ formatDateTime(ev.at) }}</span>
              <button type="button"
                class="ev-url mono"
                :title="`${ev.url}\n(click to copy)`"
                @click="copyText(ev.url, 'Address copied')"
              >{{ ev.url }}</button>
            </div>
            <div v-if="!detailLoading && !events.length" class="empty muted">No details found.</div>
          </div>
        </div>
      </a-spin>

      <template #footer>
        <a-button @click="detailOpen = false">Close</a-button>
        <a-button type="primary" :disabled="!events.length" @click="downloadDetail">

          Download details
        </a-button>
      </template>
    </a-modal>
  </DeskToolGroup>
</template>

<style scoped>
.last-action { text-align: right; }
.sr-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.ev-url { background: transparent; border: 0; text-align: left; }
.empty { margin-top: 16px; font-size: 12px; }

/* 内容区设最小高度：记录很少时弹窗也不会缩成一条 */
.detail-body { min-height: 280px; }
.detail-meta { font-size: 12px; margin-bottom: 8px; }
.detail-list { max-height: 60vh; overflow: auto; }
.detail-row {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding: 6px 4px;
  font-size: 12.5px;
}
.detail-row + .detail-row { border-top: 1px dashed var(--kal-border); }
.ev-time { flex: 0 0 auto; font-size: 11.5px; white-space: nowrap; }
/* 超出一行省略；整行可点，悬停高亮提示可复制 */
.ev-url {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: inherit;
  cursor: pointer;
  border-radius: 4px;
  padding: 1px 4px;
  transition: background 0.15s, color 0.15s;
}
.ev-url:hover,
.ev-url:focus-visible {
  background: color-mix(in srgb, var(--kal-primary) 12%, transparent);
  color: var(--kal-primary);
  outline: none;
}

.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
.muted { color: var(--kal-muted); }
</style>
