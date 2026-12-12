<script setup lang="ts">
import DeskToolGroup from '@/components/tools/DeskToolGroup.vue'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import type { ModelRetryStatus } from '@shared/types'

const status = ref<ModelRetryStatus | null>(null)
const loading = ref(false)
const saving = ref(false)
const retries = ref(3)
let timer: ReturnType<typeof setInterval> | undefined
const stateLabel = computed(() => {
  if (!status.value) return 'Checking'
  if (!status.value.compatible) return 'Unsupported Kiro build'
  if (status.value.repairState === 'blocked') return 'Needs attention'
  if (status.value.repairState === 'waiting') return 'Waiting to restore'
  return status.value.enabled ? 'Enabled' : status.value.mode === 'legacy' ? 'Legacy stop mode' : 'Disabled'
})

async function refresh(notify = false, background = false): Promise<void> {
  if (saving.value || loading.value) return
  if (!background) loading.value = true
  try {
    const result = await window.api.getModelRetryStatus()
    if (!result.success || !result.data) {
      if (!background) message.error(result.error || 'Could not check model retry status')
      return
    }
    const previous = status.value
    if (!background || retries.value === previous?.maxRetries) retries.value = result.data.maxRetries
    status.value = result.data
    if (previous?.repairState === 'waiting' && result.data.enabled) {
      message.info('Retry restored after the Kiro update. Restart Kiro when your current task is finished.')
    }
    if (notify) message.success('Model retry status checked')
  } catch {
    if (!background) message.error('Could not check model retry status')
  } finally { if (!background) loading.value = false }
}

async function save(enabled: boolean): Promise<void> {
  if (saving.value) return
  saving.value = true
  try {
    const result = await window.api.setModelRetry(enabled, retries.value)
    if (!result.success || !result.data) return void message.error(result.error || 'Could not save model retry settings')
    status.value = result.data
    retries.value = result.data.maxRetries
    if (!enabled && result.data.reason) message.warning('Automatic recovery is off. The installed router could not be restored; see the status below.')
    else message.success(enabled ? 'Same-model retry saved with automatic update recovery. Restart Kiro to apply.' : 'Automatic retry recovery is off. Restart Kiro to use its default model routing.')
  } catch {
    message.error('Could not save model retry settings')
  } finally { saving.value = false }
}
onMounted(() => {
  void refresh()
  timer = setInterval(() => void refresh(false, true), 15000)
})
onUnmounted(() => { if (timer) clearInterval(timer) })
</script>

<template>
  <DeskToolGroup title="Retry Opus 5.5 after refusal">
    <template #status>{{ stateLabel }}</template>
    <template #description>Retry a refused request with the selected Opus 5.5 model. At the limit, Kiro reports the failure and leaves model selection to you.</template>
    <template #actions>      <a-switch
        aria-label="Retry Opus 5.5 after refusal"
        :checked="status?.desiredEnabled === true"
        :loading="saving || loading"
        :disabled="!status || (!status.desiredEnabled && (!status.compatible || !status.writable))"
        @change="(value: any) => save(!!value)"
      /></template>
    <a-alert v-if="status?.reason" class="retry-alert" type="warning" show-icon :message="status.reason" />
    <p v-else-if="status?.repairState === 'waiting'" class="setting-note">The installed router changed. Waiting for the Kiro update to settle before restoring your retry setting.</p>
    <div class="setting-line">
      <label class="setting-name" for="model-retry-limit">Maximum additional retries</label>
      <div class="setting-controls">
        <a-input-number id="model-retry-limit" aria-label="Maximum additional retries after refusal" v-model:value="retries" :min="1" :max="10" :precision="0" :disabled="saving || loading || !status?.compatible || !status?.writable" style="width: 76px" />
        <a-button :disabled="saving || loading || !status?.desiredEnabled || !status?.compatible || !status?.writable || (status?.enabled && status.autoRepairEnabled && retries === status.maxRetries && status.repairState !== 'blocked')" :loading="saving" @click="save(true)">{{ !status?.enabled ? 'Restore retry' : !status.autoRepairEnabled ? 'Enable recovery' : 'Apply limit' }}</a-button>
      </div>
    </div>
    <div class="setting-line">
      <span class="setting-name">Installed version</span>
      <div>
        <div class="setting-controls">
          <span>{{ status?.version ? 'Kiro ' + status.version : 'Version unavailable' }}</span>
          <a-button size="small" :loading="loading" :disabled="saving" @click="refresh(true)">Check again</a-button>
        </div>
        <p class="setting-note">{{ status?.autoRepairEnabled ? 'Automatic recovery is on while Kiro Desk is open, including in the tray. Compatible Kiro updates are detected and repaired automatically.' : 'Enable this setting to remember it and recover automatically after compatible Kiro updates.' }} If Kiro changes its routing structure, recovery pauses and shows the reason here.</p>
        <p class="setting-note">After an initial change or automatic repair, finish your current task and restart Kiro to load the updated router. If a session already switched models, select Opus 5.5 again.</p>
      </div>
    </div>
  </DeskToolGroup>
</template>

<style scoped>
.retry-alert { margin-top: 14px; }
</style>
