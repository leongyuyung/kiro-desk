<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import { useUpdateStore } from '@/stores/update'
import { formatBytes } from '@/utils/format'
import { handleMarkdownClick, renderMarkdown } from '@/utils/markdown'
const updateStore = useUpdateStore()
const update = computed(() => updateStore.result)
const progress = computed(() => updateStore.progress)
const phase = computed(() => updateStore.phase)
const percent = computed(() => progress.value?.total ? Math.min(100, Math.round(progress.value.received / progress.value.total * 100)) : 0)
const notesHtml = ref('')
watch(() => update.value?.notes ?? '', notes => {
  const summary = notes.split(/^#{1,6}\s*(?:📦\s*)?(?:下载|Downloads?)\s*$/im)[0].trim()
  void renderMarkdown(summary).then(html => { if ((update.value?.notes ?? '') === notes) notesHtml.value = html })
}, { immediate: true })
function openGithub(): void { if (update.value?.releaseUrl) void window.api.openExternal(update.value.releaseUrl) }
async function install(): Promise<void> { const response = await updateStore.installUpdate(); if (response.error) message.error(response.error) }
</script>

<template>
  <a-modal :open="updateStore.modalOpen" title="Software update" :width="620" centered
    :closable="phase !== 'installing'" :mask-closable="phase !== 'installing'" :keyboard="phase !== 'installing'" @cancel="updateStore.closeModal">
    <p class="update-version">Kiro Desk {{ update?.latest }}</p>
    <div v-if="notesHtml" class="release-notes markdown" v-html="notesHtml" @click="handleMarkdownClick" />
    <div class="download-status" role="status" aria-live="polite">
      <template v-if="phase === 'downloading' || phase === 'verifying'">
        <p>{{ phase === 'verifying' ? 'Verifying download…' : `Downloading in the background · ${percent}%` }}</p>
        <a-progress :percent="percent" :show-info="false" :stroke-width="4" />
        <p class="muted">{{ formatBytes(progress?.received ?? 0) }} of {{ formatBytes(progress?.total ?? 0) }}. You can close this window and keep working.</p>
      </template>
      <p v-else-if="phase === 'installing'">Preparing installation. Kiro Desk will close and open the installer.</p>
      <p v-else-if="updateStore.ready">Downloaded and verified. Install when you’re ready; Kiro Desk will restart and local gateway connections will briefly stop.</p>
      <p v-else-if="phase === 'error'" class="download-error">{{ progress?.error || 'The update could not be downloaded. Try again.' }}</p>
      <p v-else-if="!update?.asset" class="muted">No verified installer is available for this platform. Visit GitHub for downloads.</p>
      <p v-else class="muted">The update will download in the background. Installation starts when you choose it.</p>
    </div>
    <template #footer>
      <div class="update-actions">
        <a-button type="text" @click="openGithub">View on GitHub</a-button>
        <div>
          <a-button v-if="phase === 'downloading' || phase === 'verifying'" @click="updateStore.cancelUpdate">Cancel download</a-button>
          <a-button v-if="phase !== 'installing'" @click="updateStore.closeModal">Later</a-button>
          <a-button v-if="updateStore.ready" type="primary" @click="install">Install and restart</a-button>
          <a-button v-else-if="update?.asset && !updateStore.busy" type="primary" @click="updateStore.startUpdate(false)">{{ phase === 'error' ? 'Retry download' : 'Download update' }}</a-button>
          <a-button v-else-if="phase === 'installing'" type="primary" loading>Installing</a-button>
        </div>
      </div>
    </template>
  </a-modal>
</template>
<style scoped>
.update-version { margin: 8px 0 20px; font-family: var(--desk-display-font); font-stretch: 110%; font-size: 23px; font-weight: 650; }
.release-notes { max-height: min(340px, 42vh); overflow: auto; line-height: 1.7; font-size: 13px; }
.release-notes :deep(h2), .release-notes :deep(h3) { margin: 18px 0 8px; font-size: 15px; }
.release-notes :deep(ul) { padding-left: 20px; }
.download-status { margin-top: 24px; padding-top: 16px; border-top: 1px solid var(--desk-line); font-size: 13px; line-height: 1.7; }
.download-status p { margin: 0 0 8px; }
.download-error { color: var(--kal-error, #d84867); }
.update-actions { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.update-actions > div { display: flex; gap: 8px; flex-wrap: wrap; }
</style>
