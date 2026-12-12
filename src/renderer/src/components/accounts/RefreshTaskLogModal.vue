<script setup lang="ts">
/**
 * 刷新任务管理：列出最近 30 次手动 / 自动刷新任务。
 * scope 为 account 时是账号刷新（密钥、用量积分各占一列），为 apikey 时是 API Key 的用量刷新。
 * 列里绿色为成功数、红色为失败数；点「查看」打开逐条结果
 * （RefreshTaskDetailModal，全局挂在标题栏组件里）。
 */
import { computed, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import { DeleteOutlined, ProfileOutlined, SyncOutlined } from '@ant-design/icons-vue'
import { kindSteps, useRefreshLogStore } from '@/stores/refreshLog'
import { useAccountsStore } from '@/stores/accounts'
import { useKeysStore } from '@/stores/keys'
import { now } from '@/utils/now'
import {

  REFRESH_STATUS_META,
  REFRESH_TABLE_BODY_STYLE
} from '@/components/accounts/refreshTaskMeta'
import type { RefreshStepCount, RefreshTaskLog, RefreshTaskScope } from '@shared/types'

const KIND_TEXT = { key: 'Credentials', usage: 'Usage', both: 'Credentials and usage', apikey: 'API key usage' } as const

const props = withDefaults(defineProps<{ scope?: RefreshTaskScope }>(), { scope: 'account' })
const open = defineModel<boolean>('open', { default: false })

const logStore = useRefreshLogStore()
const accountsStore = useAccountsStore()
const keysStore = useKeysStore()

const isKeyScope = computed(() => props.scope === 'apikey')
const scopeLogs = computed(() => logStore.logsOf(props.scope))
const titleText = computed(() => (isKeyScope.value ? 'API key refresh tasks' : 'account refresh tasks'))

/** 这一类当前是否有可终止的任务 */
const canAbort = computed(() =>
  isKeyScope.value ? keysStore.syncRunning : accountsStore.refreshTaskRunning
)
const aborting = computed(() =>
  isKeyScope.value ? keysStore.refreshAborting : accountsStore.refreshAborting
)

const loading = ref(false)

async function reload(): Promise<void> {
  loading.value = true
  try {
    await logStore.load(true)
  } finally {
    loading.value = false
  }
}

watch(open, (value) => {
  if (value) void reload()
})

function durationText(log: RefreshTaskLog): string {
  const end = log.finishedAt ?? (log.status === 'running' ? now.value : undefined)
  if (!end) return '-'
  const seconds = Math.max(0, Math.round((end - log.startedAt) / 1000))
  if (seconds < 60) return `${seconds} seconds`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ${seconds % 60} seconds`
  return `${Math.floor(minutes / 60)} hours ${minutes % 60} min`
}

/** API Key 只有用量积分这一步，不显示密钥刷新列 */
const columns = computed(() => [
  { title: 'Started', key: 'startedAt', width: 170 },
  { title: 'Type', key: 'kind', width: 180 },
  { title: 'Trigger', key: 'trigger', width: 70 },
  {
    title: isKeyScope.value ? 'Keys' : 'Accounts',
    key: 'total',
    width: 80,
    align: 'right' as const
  },
  ...(isKeyScope.value
    ? []
    : [{ title: 'Credentials', key: 'keyStep', width: 120, align: 'center' as const }]),
  { title: 'Usage', key: 'usageStep', width: 120, align: 'center' as const },
  { title: 'Duration', key: 'duration', width: 120 },
  { title: 'Status', key: 'status', width: 130 },
  { title: 'Actions', key: 'action', width: 140, fixed: 'right' as const }
])

/** 某一步的成功 / 失败数；这类任务不含这一步时返回 null，显示为「-」 */
function stepCell(log: RefreshTaskLog, columnKey: unknown): RefreshStepCount | null {
  const step = columnKey === 'keyStep' ? 'key' : 'usage'
  return kindSteps(log.kind)[step] ? log[`${step}Count`] : null
}

/**
 * 终止这条「进行中」日志对应的任务：账号刷新按日志类型找到它所在的通道（密钥 / 用量各一条）。
 * 关闭软件或重新加载页面留下的残留已在加载时改成「已中止」，不会出现在这里。
 */
function abortTask(log: RefreshTaskLog): void {
  if (isKeyScope.value) keysStore.abortRefresh()
  else accountsStore.abortRefresh(log.kind === 'usage' ? 'usage' : 'key')
  message.info('Stop requested; waiting for current requests to finish')
}

async function clearAll(): Promise<void> {
  const cleared = await logStore.clear(props.scope)
  message.success(`Cleared ${cleared} task logs`)
}
</script>

<template>
  <a-modal
    v-model:open="open"
    width="min(1240px, calc(100vw - 48px))"
    :footer="null"
    centered
    :body-style="REFRESH_TABLE_BODY_STYLE"
  >
    <template #title>
      <span class="title">
        <ProfileOutlined />
        Task history
        <span class="muted subtitle">Last 30 {{ titleText }}</span>
      </span>
    </template>

    <div class="toolbar">
      <span class="muted">{{ scopeLogs.length }} tasks</span>
      <a-space>
        <a-tooltip title="Reload">
          <a-button size="middle" :loading="loading" @click="reload">
            <template #icon><SyncOutlined /></template>
          </a-button>
        </a-tooltip>
        <a-popconfirm
          title="Clear task history? Running tasks will be retained."
          ok-text="Clear"
          cancel-text="Cancel"
          @confirm="clearAll"
        >
          <a-button size="middle" danger :disabled="!scopeLogs.length">
            <template #icon><DeleteOutlined /></template>
          </a-button>
        </a-popconfirm>
      </a-space>
    </div>

    <div class="table-box">
      <a-table
        :columns="columns"
        :data-source="scopeLogs"
        :loading="loading"
        row-key="id"
        size="middle"
        :pagination="false"
        :scroll="{ x: 1100, y: '100%' }"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'startedAt'">{{ new Date(record.startedAt).toLocaleString('en-US') }}</template>
          <template v-else-if="column.key === 'kind'">
            {{ KIND_TEXT[(record as RefreshTaskLog).kind] }}
          </template>
          <template v-else-if="column.key === 'trigger'">
            <a-tag :color="record.trigger === 'auto' ? 'blue' : 'purple'" :bordered="false">
              {{ record.trigger === 'auto' ? 'Automatic' : 'Manual' }}
            </a-tag>
          </template>
          <template v-else-if="column.key === 'total'">{{ record.total }}</template>
          <template v-else-if="column.key === 'keyStep' || column.key === 'usageStep'">
            <span v-if="!stepCell(record as RefreshTaskLog, column.key)" class="muted">-</span>
            <span v-else>
              <span class="ok">{{ stepCell(record as RefreshTaskLog, column.key)!.ok }}</span>
              <span class="sep">/</span>
              <span class="fail">{{ stepCell(record as RefreshTaskLog, column.key)!.fail }}</span>
            </span>
          </template>
          <template v-else-if="column.key === 'duration'">
            {{ durationText(record as RefreshTaskLog) }}
          </template>
          <template v-else-if="column.key === 'status'">
            <a-tag
              :color="REFRESH_STATUS_META[(record as RefreshTaskLog).status].color"
              :bordered="false"
            >
              {{ ({ running: 'Running', done: 'Completed', aborted: 'Stopped' } as const)[(record as RefreshTaskLog).status] }}
              <template v-if="record.status === 'running'">
                {{ record.success + record.failed }}/{{ record.total }}
              </template>
            </a-tag>
          </template>
          <template v-else-if="column.key === 'action'">
            <a-space :size="0">
              <a-button type="link" size="middle" @click="logStore.openDetail(record.id)">
                View
              </a-button>
              <template v-if="record.status === 'running' && canAbort">
                <span v-if="aborting" class="muted aborting">Stopping…</span>
                <a-popconfirm
                  v-else
                  title="Stop this refresh? Remaining accounts will be skipped."
                  ok-text="Stop"
                  cancel-text="Cancel"
                  :ok-button-props="{ danger: true }"
                  @confirm="abortTask(record)"
                >
                  <a-button type="link" size="middle" danger>Stop</a-button>
                </a-popconfirm>
              </template>
            </a-space>
          </template>
        </template>
      </a-table>
    </div>
  </a-modal>
</template>

<style scoped src="./refreshTaskTable.css"></style>
