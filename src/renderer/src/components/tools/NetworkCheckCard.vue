<script setup lang="ts">
import DeskToolGroup from '@/components/tools/DeskToolGroup.vue'
import { computed, onMounted, reactive, ref } from 'vue'
import { message } from 'ant-design-vue'
import { copyText } from '@/utils/ui'
import type { IpInfo, SiteTestId, SiteTestResult } from '@shared/types'

const SITES: { id: SiteTestId; name: string; host: string }[] = [
  { id: 'github', name: 'GitHub', host: 'github.com' },
  { id: 'google', name: 'Google', host: 'google.com' },
  { id: 'youtube', name: 'YouTube', host: 'youtube.com' },
  { id: 'kiro', name: 'Kiro', host: 'kiro.dev' },
  { id: 'amazon', name: 'Amazon', host: 'amazon.com' }
]

// ============ 出口 IP ============
const ip = ref<IpInfo | null>(null)
const ipError = ref('')
const ipLoading = ref(false)

async function loadIp(): Promise<void> {
  ipLoading.value = true
  ipError.value = ''
  try {
    const res = await window.api.getIpInfo()
    if (!res.success || !res.data) {
      ip.value = null
      ipError.value = res.error || 'Could not look up IP'
      return
    }
    ip.value = res.data
  } finally {
    ipLoading.value = false
  }
}

const location = computed(() => {
  const info = ip.value
  if (!info) return ''
  const parts = [info.country || info.countryCode, info.region, info.city].filter(Boolean)
  // 城市与省份同名（如新加坡、香港）时去重
  return [...new Set(parts)].join(' · ')
})

// ============ 网站测试 ============
const results = reactive<Partial<Record<SiteTestId, SiteTestResult>>>({})
const testing = reactive<Partial<Record<SiteTestId, boolean>>>({})
const anyTesting = computed(() => SITES.some((s) => testing[s.id]))

async function testOne(id: SiteTestId): Promise<void> {
  if (testing[id]) return
  testing[id] = true
  try {
    const res = await window.api.testSite(id)
    if (res.success && res.data) results[id] = res.data
    else results[id] = { id, url: '', ok: false, error: res.error || 'Test failed' }
  } finally {
    testing[id] = false
  }
}

/** 五个站点并行测，各自出结果就各自刷新，不必等最慢的那个 */
function testAll(): void {
  for (const site of SITES) void testOne(site.id)
}

function refreshAll(): void {
  void loadIp()
  testAll()
}

/** 延迟分档着色：绿色流畅、橙色可用但偏慢、红色很慢或不通 */
function latencyLevel(result?: SiteTestResult): 'good' | 'fair' | 'poor' | 'fail' | '' {
  if (!result) return ''
  if (!result.ok) return 'fail'
  const ms = result.latencyMs ?? 0
  if (ms < 500) return 'good'
  if (ms < 1500) return 'fair'
  return 'poor'
}

function copyIp(): void {
  if (ip.value) copyText(ip.value.ip, 'IP copied')
  else message.warning('No IP result yet')
}

onMounted(refreshAll)
</script>

<template>
  <DeskToolGroup title="Network check">
    <template #description>Check the outbound IP and connectivity from this app.</template>
    <template #actions><a-button size="small" :loading="ipLoading || anyTesting" @click="refreshAll">Retest all</a-button></template>
    <div class="setting-line">
      <span class="setting-name">Outbound IP</span>
      <div v-if="ipLoading" class="quiet-state" role="status">Checking IP…</div>
      <div v-else-if="ip"><div class="setting-controls">
        <code class="ip-address">{{ ip.ip }}</code><button type="button" class="row-action" @click="copyIp">Copy</button>
      </div><div class="ip-meta"><span v-if="location">{{ location }}</span><span v-if="ip.org">{{ ip.org }}</span><span v-if="ip.timezone">{{ ip.timezone }}</span><span>Source {{ ip.source }}</span></div></div>
      <div v-else-if="ipError" class="network-error" role="status">{{ ipError }}</div><span v-else class="quiet-state">No outbound IP result yet.</span>
    </div>
    <div class="plain-table-wrap"><table class="plain-table network-table">
      <thead><tr><th scope="col">Website</th><th scope="col">Latency</th><th scope="col">HTTP status</th><th scope="col"><span class="sr-label">Actions</span></th></tr></thead>
      <tbody><tr v-for="site in SITES" :key="site.id">
        <td>{{ site.name }} <span class="site-host">{{ site.host }}</span></td>
        <td :class="{ 'network-error': latencyLevel(results[site.id]) === 'fail' }" :title="results[site.id]?.error">
          <span v-if="testing[site.id]">Checking…</span><span v-else-if="results[site.id]?.ok">{{ results[site.id]?.latencyMs }} ms</span><span v-else-if="results[site.id]">Unreachable</span><span v-else>—</span>
        </td>
        <td>{{ !testing[site.id] && results[site.id]?.status ? results[site.id]?.status : '—' }}</td>
        <td class="last-action"><button type="button" class="row-action" :disabled="testing[site.id]" :title="results[site.id]?.error || 'Retest ' + site.host" :aria-label="'Retest ' + site.name" @click="testOne(site.id)">Retest</button></td>
      </tr></tbody>
    </table></div>
    <p class="setting-note">Tests use the configured proxy or system proxy environment variables. Latency includes DNS, TCP and TLS until the response headers arrive. Any HTTP response counts as reachable.</p>
  </DeskToolGroup>
</template>

<style scoped>
.ip-address { color: var(--desk-text); font-size: 16px; font-weight: 550; }
.ip-meta { display: flex; flex-wrap: wrap; gap: 4px 14px; color: var(--desk-muted); font-size: 12px; }
.network-error { color: var(--ant-color-error, #be4852); }
.site-host { margin-left: 8px; color: var(--desk-muted); font-size: 12px; overflow-wrap: anywhere; }
.last-action { text-align: right; }
.sr-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
</style>
