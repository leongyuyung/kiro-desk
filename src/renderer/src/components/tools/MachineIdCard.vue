<script setup lang="ts">
import DeskToolGroup from '@/components/tools/DeskToolGroup.vue'
import { computed, onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import { copyText, confirmDanger } from '@/utils/ui'
import { formatDateTime } from '@/utils/format'
import type { MachineIdActionResult, MachineIdField, MachineIdStatus } from '@shared/types'

const status = ref<MachineIdStatus | null>(null)
const loading = ref(false)
/** 当前正在执行的动作，用于给对应按钮上 loading、同时禁用其它按钮 */
const busy = ref<'' | 'reset' | 'restore'>('')

const backup = computed(() => status.value?.backup ?? null)

/** 顶部状态标签：没备份 / 与原始一致 / 已被改动 */
const stateTag = computed(() => {
  if (!status.value) return { color: 'default', text: 'Loading' }
  if (!backup.value) return { color: 'default', text: 'Not backed up' }
  if (status.value.matchesBackup) return { color: 'success', text: 'Original machine ID' }
  return { color: 'processing', text: 'Reset' }
})

const rows = computed(() =>
  (status.value?.locations ?? []).map((loc) => {
    const value = status.value?.current[loc.field]
    const original = backup.value?.ids[loc.field]
    return {
      ...loc,
      value,
      // 有备份时标出和原始值不同的项，一眼看出这次重置改了哪些
      changed: !!backup.value && (value ?? '') !== (original ?? ''),
      // Windows 的共享 deviceid 在注册表里，没有文件可定位
      revealable: !loc.path.startsWith('HKCU\\')
    }
  })
)

async function refresh(): Promise<void> {
  loading.value = true
  try {
    const res = await window.api.getMachineIdStatus()
    if (!res.success || !res.data) return void message.error(res.error || 'Could not read machine ID')
    status.value = res.data
  } finally {
    loading.value = false
  }
}

/**
 * 点「重新读取」按钮：读取本就很快，这里至少转 1 秒并在完成后给成功提示，
 * 让用户能感知到这次重新读取确实执行了（onMounted 的首次加载走 refresh，不提示）。
 */
async function reread(): Promise<void> {
  if (loading.value || busy.value) return
  loading.value = true
  try {
    const started = Date.now()
    const res = await window.api.getMachineIdStatus()
    const wait = 1000 - (Date.now() - started)
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
    if (!res.success || !res.data) return void message.error(res.error || 'Could not read machine ID')
    status.value = res.data
    message.success('Machine ID reloaded')
  } finally {
    loading.value = false
  }
}

async function reveal(field: MachineIdField): Promise<void> {
  const res = await window.api.revealMachineIdLocation(field)
  if (!res.success) message.error(res.error || 'Could not open folder')
}

/** 重置 / 恢复共用的结果提示：说明 IDE 被关闭、重启的情况，并逐条列出失败项 */
function reportAction(result: MachineIdActionResult, done: string): void {
  status.value = result.status
  const ide = result.ideClosed
    ? result.ideRestarted
      ? '; Kiro IDE restarted'
      : '; Kiro IDE closed; reopen it manually'
    : '; effective next time Kiro IDE starts'
  if (result.warnings.length) {
    message.warning(`${done}${ide}; some locations were not updated: ${result.warnings.join('; ')}`, 6)
  } else {
    message.success(`${done}${ide}`)
  }
}

function onReset(): void {
  confirmDanger({
    title: 'Reset Kiro machine ID?',
    content:
      (backup.value
        ? 'Generate new device identifiers. The original backup remains available for restore.'
        : 'Generate new device identifiers. The current ID is backed up before the first reset.') +
      ' If Kiro IDE is running, it will close before writing and reopen afterwards.',
    okText: 'Reset',
    okButtonProps: { type: 'primary', danger: true },
    onOk: async () => {
      busy.value = 'reset'
      try {
        const res = await window.api.resetMachineId()
        if (!res.success || !res.data) return void message.error(res.error || 'Reset failed')
        reportAction(res.data, 'Machine ID reset')
      } finally {
        busy.value = ''
      }
    }
  })
}

function onRestore(): void {
  if (!backup.value) return
  confirmDanger({
    title: 'Restore original machine ID?',
    content: `Restore the machine ID backed up at ${formatDateTime(backup.value.savedAt)}. If Kiro IDE is running, it will close before writing and reopen afterwards.`,
    okText: 'Restore',
    okButtonProps: { type: 'primary' },
    onOk: async () => {
      busy.value = 'restore'
      try {
        const res = await window.api.restoreMachineId()
        if (!res.success || !res.data) return void message.error(res.error || 'Restore failed')
        reportAction(res.data, 'Original machine ID restored')
      } finally {
        busy.value = ''
      }
    }
  })
}

onMounted(() => void refresh())
</script>

<template>
  <DeskToolGroup title="Machine ID">
    <template #status>{{ stateTag.text }}</template>
    <template #description>Reset Kiro’s device identifiers or restore them from the original backup.</template>
    <template #actions>      <a-space :size="8" wrap>
        <a-button size="small" :loading="loading" :disabled="!!busy" @click="reread">

          Reload
        </a-button>
        <a-button
          size="small"
          :loading="busy === 'restore'"
          :disabled="!!busy || !backup || status?.matchesBackup"
          @click="onRestore"
        >
          Restore original
        </a-button>
        <a-button
          size="small"
          type="primary"
          danger
          :loading="busy === 'reset'"
          :disabled="!!busy || status?.kiroMissing"
          @click="onReset"
        >
          Reset machine ID
        </a-button>
      </a-space></template>
    <p class="setting-note">The shared DeveloperTools device ID also changes for VS Code and other tools. Resetting closes a running Kiro IDE before writing to its files and registry entries.</p>
    <div class="setting-line">
      <span class="setting-name">Original backup</span>
      <span>{{ backup ? formatDateTime(backup.savedAt) : 'Created automatically before the first reset' }}</span>
    </div>
        <a-alert
      v-if="status?.kiroMissing"
      class="tool-alert"
      type="warning"
      show-icon
      message="Kiro data folder not found. Install and launch Kiro IDE first."
    />
    <div class="plain-table-wrap" v-if="rows.length">
      <table class="plain-table">
        <thead><tr><th scope="col">Identifier</th><th scope="col">Current value</th><th scope="col">Location</th></tr></thead>
        <tbody><tr v-for="row in rows" :key="row.field">
          <td><span>{{ row.field === 'sharedDeviceId' ? 'Shared device ID' : row.label }}</span><span class="changed-label" v-if="row.changed">Changed from backup</span></td>
          <td><code class="id-value">{{ row.value || (row.value === '' ? '(empty)' : '(missing)') }}</code>
            <button v-if="row.value" type="button" class="row-action copy-id" :aria-label="'Copy ' + (row.field === 'sharedDeviceId' ? 'Shared device ID' : row.label)" @click="copyText(row.value, 'Copied')">Copy</button>
          </td>
          <td><button v-if="row.revealable" class="row-action" type="button" :title="row.path" @click="reveal(row.field)">Show file</button><span v-else class="quiet-state" :title="row.path">Registry</span></td>
        </tr></tbody>
      </table>
    </div>
    <p class="setting-note">The identifiers are stored in <code>storage.json</code>, <code>machineid</code>, <code>state.vscdb</code>, and the shared Microsoft DeveloperTools <code>deviceid</code>.</p>
  </DeskToolGroup>
</template>

<style scoped>
.id-value { overflow-wrap: anywhere; }
.copy-id { margin-inline-start: 8px; }
.changed-label { display: block; color: var(--desk-secondary); font-size: 12px; }
.tool-alert { margin-top: 12px; }
</style>
