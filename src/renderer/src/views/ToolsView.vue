<script setup lang="ts">
import DeskPaneNav from '@/components/tools/DeskPaneNav.vue'
import DeskToolGroup from '@/components/tools/DeskToolGroup.vue'
import { computed, onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import { ExclamationCircleFilled } from '@ant-design/icons-vue'
import PathMenu from '@/components/common/PathMenu.vue'
import { useSettingsStore } from '@/stores/settings'
import MachineIdCard from '@/components/tools/MachineIdCard.vue'
import ModelRetryCard from '@/components/tools/ModelRetryCard.vue'
import KiroVersionCard from '@/components/tools/KiroVersionCard.vue'
import OutboundDomainsCard from '@/components/tools/OutboundDomainsCard.vue'
import NetworkCheckCard from '@/components/tools/NetworkCheckCard.vue'
import { RETRYABLE_STATUS_OPTIONS, normalizeRetryStatuses } from '@shared/retryPolicy'
import type { ShellAutoApproveStatus, ShellAutoApproveTarget } from '@shared/types'

const status = ref<ShellAutoApproveStatus | null>(null)
const loading = ref(false)
const busy = ref(false)
const confirmOpen = ref(false)

// ============ 网关错误自动续接 ============
const settingsStore = useSettingsStore()
const savingRetry = ref(false)
const savingStatuses = ref(false)
/** 与主进程 keyGateway 的 RETRY_DELAY_MS 保持一致，仅用于文案展示 */
const retryDisplay: Record<number, { label: string; desc: string }> = {
  429: { label: 'Too many requests', desc: 'Kiro is rate limiting requests; waiting often helps.' },
  500: { label: 'Internal server error', desc: 'A transient Kiro backend error may succeed on retry.' },
  502: { label: 'Bad gateway', desc: 'A temporary upstream gateway error.' },
  503: { label: 'Service unavailable', desc: 'The backend is busy or temporarily lacks capacity.' },
  504: { label: 'Gateway timeout', desc: 'The upstream request timed out; retry may help.' },
  408: { label: 'Request timeout', desc: 'The server did not receive the complete request in time.' },
  402: { label: 'Quota exhausted', desc: 'Quota exhaustion requires a reset; only other 402 reasons can be retried.' },
  403: { label: 'Access denied', desc: 'The key may be invalid, banned, or lack model access; retry is unlikely to help.' },
  409: { label: 'Conflict', desc: 'A concurrency or state conflict; retry may occasionally help.' }
}
const statusOptions = RETRYABLE_STATUS_OPTIONS.map((option) => ({ ...option, ...retryDisplay[option.status] }))
const maxAttempts = computed(() => settingsStore.settings.gatewayRetryMaxAttempts)
const retryDelay = computed(() => settingsStore.settings.gatewayRetryDelayMs)
const autoRetry = computed(() => settingsStore.settings.gatewayAutoRetryThrottle)
const selectedStatuses = computed(() =>
  normalizeRetryStatuses(settingsStore.settings.gatewayRetryStatuses)
)
/** 推荐项：重试通常有效的那些 */
const recommendedStatuses = statusOptions.filter((o) => o.recommended).map((o) => o.status)

async function onAutoRetry(next: boolean): Promise<void> {
  if (savingRetry.value) return
  savingRetry.value = true
  try {
    // 开启时如果一项都没勾，直接补上推荐项，避免"开了但什么都不重试"
    const patch: Record<string, unknown> = { gatewayAutoRetryThrottle: next }
    if (next && !selectedStatuses.value.length) patch.gatewayRetryStatuses = recommendedStatuses
    await settingsStore.update(patch)
    message.success(
      next ? 'Enabled: the gateway retries selected errors using the same key' : 'Disabled: errors pass through to Kiro IDE'
    )
  } finally {
    savingRetry.value = false
  }
}

/** 点一下切换某个状态码的勾选状态 */
async function toggleStatus(status: number): Promise<void> {
  if (savingStatuses.value) return
  const current = selectedStatuses.value
  const next = current.includes(status)
    ? current.filter((s) => s !== status)
    : [...current, status]
  savingStatuses.value = true
  try {
    await settingsStore.update({ gatewayRetryStatuses: normalizeRetryStatuses(next) })
  } finally {
    savingStatuses.value = false
  }
}

async function onMaxAttempts(value: unknown): Promise<void> {
  // 同上：只接受真正的数字，清空输入框不写入
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return
  await settingsStore.update({ gatewayRetryMaxAttempts: Math.min(100, Math.round(value)) })
}

async function onRetryDelay(value: unknown): Promise<void> {
  // 清空输入框时 a-input-number 会传 null，而 Number(null) 是 0——
  // 若照单全收就会静默变成「0ms 间隔」疯狂重试，所以只接受真正的数字。
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return
  await settingsStore.update({ gatewayRetryDelayMs: Math.min(60_000, Math.round(value)) })
}

async function resetStatuses(): Promise<void> {
  await settingsStore.update({ gatewayRetryStatuses: recommendedStatuses })
  message.success('Recommended status codes restored')
}

const enabled = computed(() => status.value?.enabled === true)
const partial = computed(() => status.value?.partial === true)
/** 已写入放行，但存在优先级更高的拦截规则，命令仍会被拦下 */
const denyConflict = computed(() => status.value?.denyConflict === true)
/** 开关关闭，但用户自己配了放行规则，命令依然不会弹窗 */
const externalAllow = computed(() => status.value?.externalAllow === true)
const blockedReason = computed(() => status.value?.blockedReason)
const targets = computed(() => status.value?.targets ?? [])

async function refresh(): Promise<void> {
  loading.value = true
  try {
    const res = await window.api.getShellAutoApproveStatus()
    if (!res.success || !res.data) return void message.error(res.error || 'Could not read permission settings')
    status.value = res.data
  } finally {
    loading.value = false
  }
}

/**
 * 点「重新检测」按钮：读取本就很快，这里至少转 1 秒并在完成后给成功提示，
 * 让用户能感知到这次重新检测确实执行了（onMounted 的首次加载走 refresh，不提示）。
 */
async function recheck(): Promise<void> {
  if (loading.value) return
  loading.value = true
  try {
    const started = Date.now()
    const res = await window.api.getShellAutoApproveStatus()
    const wait = 1000 - (Date.now() - started)
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
    if (!res.success || !res.data) return void message.error(res.error || 'Could not read permission settings')
    status.value = res.data
    message.success('Permission settings checked')
  } finally {
    loading.value = false
  }
}

async function reveal(target: ShellAutoApproveTarget): Promise<void> {
  const res = await window.api.revealShellApproveTarget(target.kind)
  if (!res.success) return void message.error(res.error || 'Could not open folder')
  if (!target.fileExists) message.info('The file does not exist yet; its folder was opened')
}

function onSwitch(next: boolean): void {
  if (busy.value) return
  if (next) {
    if (blockedReason.value) return void message.warning(blockedReason.value)
    confirmOpen.value = true
    return
  }
  void disable()
}

async function enable(): Promise<void> {
  busy.value = true
  try {
    const res = await window.api.enableShellAutoApprove()
    if (!res.success || !res.data) return void message.error(res.error || 'Could not enable')
    status.value = res.data
    confirmOpen.value = false
    // Kiro 实时读取设置并监听权限文件，两套机制都是热加载
    message.success('Enabled; Kiro applies changes immediately')
  } finally {
    busy.value = false
  }
}

async function disable(): Promise<void> {
  busy.value = true
  try {
    const restored = status.value?.hasBackup === true
    const res = await window.api.disableShellAutoApprove()
    if (!res.success || !res.data) return void message.error(res.error || 'Could not disable')
    status.value = res.data
    message.success(
      restored ? 'Disabled and previous settings restored' : 'Disabled and app-added permissions removed'
    )
  } finally {
    busy.value = false
  }
}

onMounted(() => void refresh())
const toolsPanes = [{ id: 'agent', label: 'Agent settings' }, { id: 'diagnostics', label: 'Diagnostics' }, { id: 'installation', label: 'Installation' }] as const
const toolsPane = ref<string>('agent')
</script>

<template>
  <div class="tools-page">
    <DeskPaneNav v-model="toolsPane" :panes="toolsPanes" id-base="tools" label="Tools" />
    <section v-show="toolsPane === 'agent'" id="tools-pane-agent" role="tabpanel" aria-labelledby="tools-tab-agent" tabindex="0" class="pane-content">
      <ModelRetryCard />
      <DeskToolGroup title="Automatic permissions">
        <template #status>{{ enabled ? 'Enabled' : partial ? 'Partially active' : 'Disabled' }}</template>
        <template #description>Allow commands, file operations, network requests, and searches without individual prompts.</template>
        <template #actions><a-switch aria-label="Automatic permissions"
          :checked="enabled || partial"
          :loading="busy || loading"
          :disabled="!!blockedReason && !enabled && !partial"
          @change="(next: any) => onSwitch(!!next)"
        /></template>
        <a-alert
        v-if="blockedReason"
        class="tool-alert"
        type="warning"
        show-icon
        :message="blockedReason"
      />
      <a-alert
        v-else-if="denyConflict"
        class="tool-alert"
        type="warning"
        show-icon
        message="Higher-priority deny rules may still block commands"
        :description="status?.denyConflictReason"
      />
      <a-alert
        v-else-if="externalAllow"
        class="tool-alert"
        type="info"
        show-icon
        message="Existing allow rules already permit these actions. They are not managed by this app and will not be changed when disabled."
      />

      <div class="settings-targets">
          <div v-for="item in targets" :key="item.kind" class="target">
            <div class="target-title"><span>{{ item.kind === 'trustedCommands' ? 'Kiro IDE trusted commands' : 'Kiro Agent permissions' }}</span>
              <span class="quiet-state">{{ !item.writable ? 'Unavailable' : item.applied ? 'Applied' : 'Not applied' }}</span>
            </div>
            <PathMenu :path="item.path" @reveal="reveal(item)" />
            <p v-if="item.note" class="setting-note">{{ item.note }}</p>
          </div>
        </div>
        <p class="setting-note">On Kiro 0.x, this adds a wildcard to <code>kiroAgent.trustedCommands</code> and temporarily clears the higher-priority <code>commandDenylist</code>. On 1.0 and later, this grants shell, file, network, and search permissions in <code>permissions.yaml</code>. Original settings are backed up and restored when disabled.</p>
        <div class="settings-foot"><span>Changes apply immediately.</span><a-button size="small" :loading="loading" @click="recheck">Check again</a-button></div>
      </DeskToolGroup>
      <DeskToolGroup title="Automatic gateway retry">
        <template #status>{{ autoRetry ? 'Enabled' : 'Disabled' }}</template>
        <template #description>Retry selected gateway errors with the current API key. Exhausted quota errors pass through immediately.</template>
        <template #actions><a-switch aria-label="Automatic gateway retry" :checked="autoRetry" :loading="savingRetry" @change="(v: any) => onAutoRetry(!!v)" /></template>
        <div class="setting-line"><label for="gateway-max-attempts" class="setting-name">Maximum retries</label><div class="setting-controls"><a-input-number id="gateway-max-attempts"
            :value="maxAttempts"
            :min="1"
            :max="100"
            :step="1"
            size="small"
            style="width: 82px"
            :disabled="!autoRetry"
            @change="(v: any) => onMaxAttempts(v)"
          /></div></div>
        <div class="setting-line"><label for="gateway-retry-interval" class="setting-name">Retry interval</label><div class="setting-controls"><a-input-number id="gateway-retry-interval"
            :value="retryDelay"
            :min="0"
            :max="60000"
            :step="50"
            size="small"
            style="width: 96px"
            :disabled="!autoRetry"
            @change="(v: any) => onRetryDelay(v)"
          /><span>ms</span></div></div>
        <div class="setting-line"><span class="setting-name" id="gateway-errors-label">Retry on these errors</span>
          <div role="group" aria-labelledby="gateway-errors-label">
            <div class="error-list">
              <div class="error-row" v-for="opt in statusOptions" :key="opt.status">
              <label :title="opt.desc"><input type="checkbox" :checked="selectedStatuses.includes(opt.status)" :disabled="!autoRetry || savingStatuses" @change="toggleStatus(opt.status)" /><code>{{ opt.status }}</code><span>{{ opt.label }}</span></label>
            </div>
            </div>
            <div class="settings-foot error-footer"><span>{{ selectedStatuses.length }} selected</span><a-button type="link" size="small" :disabled="!autoRetry" @click="resetStatuses">Restore recommended</a-button></div>
          </div>
        </div>
      </DeskToolGroup>
    </section>
    <section v-show="toolsPane === 'diagnostics'" id="tools-pane-diagnostics" role="tabpanel" aria-labelledby="tools-tab-diagnostics" tabindex="0" class="pane-content">
      <NetworkCheckCard />
      <OutboundDomainsCard />
    </section>
    <section v-show="toolsPane === 'installation'" id="tools-pane-installation" role="tabpanel" aria-labelledby="tools-tab-installation" tabindex="0" class="pane-content">
      <KiroVersionCard />
      <MachineIdCard />
    </section>
    <a-modal
      :open="confirmOpen"
      :width="560"
      centered
      :mask-closable="false"
      :closable="!busy"
      @cancel="confirmOpen = false"
    >
      <template #title>
        <span class="modal-title">
          <ExclamationCircleFilled style="color: #faad14" />
          Review the risks before enabling
        </span>
      </template>

      <p class="modal-lead">
        Kiro will run terminal commands, access files, and make network requests and searches without individual confirmation.
      </p>

      <a-alert
        type="error"
        show-icon
        style="margin-bottom: 14px"
        message="This grants AI access to the terminal, files, and network"
        description="Destructive commands such as rm -rf, del, and Remove-Item, file access, and network requests can run without review. Your command denylist is temporarily cleared. Instructions from external content may also influence the AI."
      />

      <ul class="modal-points">
        <li>
          Updates Kiro IDE settings <span class="mono">kiroAgent.trustedCommands</span> and
          <span class="mono">~/.kiro/settings/permissions.yaml</span> (allowing shell, file access, network requests and searches);
          existing entries are retained.
        </li>
        <li>Original settings are backed up and restored when disabled; newly created keys or files are removed.</li>
        <li>Kiro reads settings and permissions live; <strong>no restart is required</strong>.</li>
        <li>Use only in trusted projects and disable when finished.</li>
      </ul>

      <template #footer>
        <a-button :disabled="busy" @click="confirmOpen = false">Cancel</a-button>
        <a-button type="primary" danger :loading="busy" @click="enable">

          Enable with these risks
        </a-button>
      </template>
    </a-modal>
  </div>
</template>

<style scoped>
.tools-page { width: 100%; min-width: 0; container: tools-page / inline-size; color: var(--desk-text); }
.pane-content { min-width: 0; }
.pane-content:focus-visible { outline: 2px solid var(--desk-accent); outline-offset: 3px; }
.tool-alert { margin-top: 12px; }
.settings-targets { margin-top: 16px; }
.target { padding: 12px 0; border-top: 1px solid var(--desk-line); }
.target-title { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 16px; margin-bottom: 3px; color: var(--desk-text); font-size: 13px; font-weight: 550; }
.target :deep(.path-menu) { color: var(--desk-secondary); font-size: 12.5px; overflow-wrap: anywhere; }
.settings-foot { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-top: 12px; color: var(--desk-muted); font-size: 12px; }
.error-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 24px; max-width: 680px; }
@container tools-page (max-width: 760px) { .error-list { grid-template-columns: 1fr; } }
.error-row { min-height: 32px; display: flex; align-items: center; }
.error-row label { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 12px; cursor: pointer; }
.error-row input { accent-color: var(--desk-accent); width: 15px; height: 15px; margin: 0; }
.error-row label:has(input:disabled) { color: var(--desk-muted); cursor: default; }
.error-row code { min-width: 3ch; }
.error-footer { margin-top: 4px; }
.modal-title { display: inline-flex; align-items: center; gap: 8px; }
.modal-lead { margin: 0 0 12px; }
.modal-points { margin: 0; padding-left: 20px; color: var(--kal-muted); font-size: 12.5px; line-height: 1.9; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
.muted { color: var(--kal-muted); }
</style>
