<script setup lang="ts">
// 用 API Key 连接 Kiro CLI：一键写入环境变量 KIRO_API_KEY（新开的终端自动生效），或复制命令手动设置
import { computed, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import {
  CheckCircleFilled,
  CopyOutlined,
  DeleteOutlined,
  ExportOutlined,
  ThunderboltOutlined
} from '@ant-design/icons-vue'
import { useSettingsStore } from '@/stores/settings'
import { usePrivacy } from '@/composables/usePrivacy'
import { displayKey as maskedKey } from '@/utils/display'
import type { KiroCliEnvStatus } from '@shared/types'

const props = defineProps<{
  open: boolean
  /** 完整 Key：用于写入与复制，界面上展示的是 displayKey */
  apiKey: string
  /** 按隐私设置处理过的 Key，用于展示 */
  displayKey: string
}>()
const emit = defineEmits<{ (e: 'update:open', value: boolean): void }>()

const settingsStore = useSettingsStore()
const { maskKey } = usePrivacy()
const DOC_URL = 'https://kiro.dev/docs/getting-started/authentication/#use-the-api-key'

const isWindows = /win/i.test(navigator.platform)
const isMac = /mac/i.test(navigator.platform)

// ============ 一键写入 ============

const env = ref<KiroCliEnvStatus | null>(null)
const busy = ref<'' | 'write' | 'remove'>('')

async function loadStatus(): Promise<void> {
  const res = await window.api.getKiroCliEnv()
  env.value = res.success && res.data ? res.data : null
}

/** 当前写着的是不是这张卡片的 Key */
const writtenThis = computed(() => env.value?.value === props.apiKey)
const writtenOther = computed(() => !!env.value?.value && !writtenThis.value)
const otherLabel = computed(() =>
  env.value?.value ? maskedKey(env.value.value, maskKey('apiKey')) : ''
)

async function writeEnv(): Promise<void> {
  busy.value = 'write'
  const res = await window.api.writeKiroCliEnv(props.apiKey)
  busy.value = ''
  if (!res.success || !res.data) {
    message.error(`Could not save the variable (${res.error || 'Unknown error'})`)
    return
  }
  env.value = res.data
  message.success('Variable saved. Open a new terminal to use kiro-cli.')
}

async function removeEnv(): Promise<void> {
  busy.value = 'remove'
  const res = await window.api.removeKiroCliEnv()
  busy.value = ''
  if (!res.success || !res.data) {
    message.error(`Could not remove the variable (${res.error || 'Unknown error'})`)
    return
  }
  env.value = res.data
  message.success('KIRO_API_KEY removed')
}

// ============ 手动设置 ============

/** macOS 默认 zsh，Linux 发行版大多默认 bash */
type Shell = 'zsh' | 'bash' | 'powershell' | 'cmd'
const defaultShell = (): Shell => (isWindows ? 'powershell' : isMac ? 'zsh' : 'bash')
const shell = ref<Shell>(defaultShell())

watch(
  () => props.open,
  (open) => {
    if (!open) return
    // 每次打开都回到本机系统对应的写法，并重新读一次写入状态
    shell.value = defaultShell()
    void loadStatus()
  },
  { immediate: true }
)

/**
 * 持久化写法：写进启动文件 / 用户环境变量，以后新开的终端都生效；
 * 第二行顺带让当前这个窗口也立刻生效，不用重开。
 * 同一份命令两种形态：展示用（可能打码）与复制用（完整 Key）。
 */
function command(key: string, kind: Shell): string {
  switch (kind) {
    case 'zsh':
      return `echo 'export KIRO_API_KEY=${key}' >> ~/.zshrc\nsource ~/.zshrc`
    case 'bash':
      return `echo 'export KIRO_API_KEY=${key}' >> ~/.bashrc\nsource ~/.bashrc`
    case 'powershell':
      return (
        `[Environment]::SetEnvironmentVariable('KIRO_API_KEY', '${key}', 'User')\n` +
        `$env:KIRO_API_KEY = '${key}'`
      )
    case 'cmd':
      // setx 只影响以后新开的窗口，当前窗口再 set 一次
      return `setx KIRO_API_KEY ${key}\nset KIRO_API_KEY=${key}`
  }
}

/** 每种写法写到了哪里、怎么撤掉 */
const SHELL_HINT: Record<Shell, string> = {
  zsh: 'Adds the line to ~/.zshrc, the default shell setup on macOS. To undo, remove that line.',
  bash: 'Adds the line to ~/.bashrc for Bash. To undo, remove that line.',
  powershell: 'Sets a Windows user environment variable for PowerShell and cmd. To undo, replace the key in the first line with $null and run it again.',
  cmd: 'Sets a Windows user environment variable for cmd and PowerShell. To undo, remove KIRO_API_KEY in Windows user environment settings.'
}

const shown = computed(() => command(props.displayKey, shell.value))

function copyCommand(): void {
  window.api.writeClipboard(command(props.apiKey, shell.value))
  message.success('Command copied, including the full API key')
}

function openDoc(): void {
  window.api.openExternal(DOC_URL)
}
</script>

<template>
  <a-modal
    :open="open"
    title="Connect Kiro CLI with an API key"
    centered
    :width="640"
    :footer="null"
    @cancel="emit('update:open', false)"
  >
    <p class="lead">
      Kiro CLI can read <code>KIRO_API_KEY</code> for CI/CD and scripts without opening a browser.
    </p>

    <!-- 一键写入：写到新开终端会自动读取的位置 -->
    <section class="block">
      <div class="block-head">
        <span class="block-title">Save API key</span>
        <span class="muted">
          {{
            isWindows
              ? 'Set a Windows user environment variable for new PowerShell and cmd windows.'
              : 'Save the key in the zsh, Bash, or fish startup file for new terminals.'
          }}
        </span>
      </div>

      <div class="env-state">
        <template v-if="writtenThis">
          <CheckCircleFilled class="ok" />
          <span>This key is saved</span>
        </template>
        <template v-else-if="writtenOther">
          <span class="warn">Another key is saved <span class="mono">{{ otherLabel }}</span></span>
        </template>
        <span v-else class="muted">No key saved</span>
      </div>
      <div v-if="env?.locations.length" class="locations muted">
        <div v-for="loc in env.locations" :key="loc" class="mono">{{ loc }}</div>
      </div>

      <a-space :size="10" class="block-actions">
        <a-button
          type="primary"
          :loading="busy === 'write'"
          :disabled="writtenThis || busy === 'remove'"
          @click="writeEnv"
        >
          <template #icon><ThunderboltOutlined /></template>
          {{ writtenOther ? 'Replace key' : 'Save key' }}
        </a-button>
        <a-button
          v-if="env?.managed"
          danger
          :loading="busy === 'remove'"
          :disabled="busy === 'write'"
          @click="removeEnv"
        >
          <template #icon><DeleteOutlined /></template>
          Remove
        </a-button>
      </a-space>
      <div class="hint muted">
        Open a new terminal for the change to take effect.
        {{
          isWindows
            ? 'For terminals opened from VS Code or another running editor, restart the editor first.'
            : 'Or run source ~/.zshrc in this terminal. For Bash, use ~/.bashrc.'
        }}
      </div>
    </section>

    <!-- 手动设置：只在当前终端窗口生效，不改任何文件 -->
    <section class="block">
      <div class="block-head">
        <span class="block-title">Manual setup</span>
        <span class="muted">Copy and run this once to set up future terminals.</span>
      </div>
      <a-segmented
        v-model:value="shell"
        size="small"
        :options="[
          { label: 'macOS（zsh）', value: 'zsh' },
          { label: 'Linux（bash）', value: 'bash' },
          { label: 'PowerShell', value: 'powershell' },
          { label: 'cmd', value: 'cmd' }
        ]"
      />
      <div class="cmd-box">
        <pre class="mono">{{ shown }}</pre>
        <a-button size="small" class="cmd-copy" @click="copyCommand">
          <template #icon><CopyOutlined /></template>
          Copy
        </a-button>
      </div>
      <div class="hint muted">{{ SHELL_HINT[shell] }}</div>
    </section>

    <ul class="notes muted">
      <li>API keys work with <code>kiro-cli chat --no-interactive</code>. Interactive chat requires browser sign-in.</li>
      <li>
        An existing <code>kiro-cli login</code> session takes precedence over this key.
        Run <code>kiro-cli whoami</code> to check the active sign-in method.
      </li>
      <li>Available with Kiro Pro, Pro+, Pro Max, and Power. Requests use credits from that subscription.</li>
      <li>The key is stored as plain text. Keep it out of repositories and revoke it in the Kiro console if exposed.</li>
    </ul>

    <div class="footer">
      <a-button type="link" size="small" class="doc-link" @click="openDoc">
        <template #icon><ExportOutlined /></template>
        Open Kiro documentation
      </a-button>
      <a-button @click="emit('update:open', false)">Close</a-button>
    </div>
  </a-modal>
</template>

<style scoped>
.lead { margin: 0 0 12px; line-height: 1.7; }
code {
  padding: 0 4px;
  border-radius: 4px;
  background: var(--kal-block-bg);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}
.block {
  margin-bottom: 14px;
  padding: 12px 14px;
  border: 1px solid var(--kal-border, rgba(0, 0, 0, 0.08));
  border-radius: 10px;
}
.block-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; margin-bottom: 10px; font-size: 12px; }
.block-title { font-size: 13px; font-weight: 600; }
.env-state { display: flex; align-items: center; gap: 6px; font-size: 13px; }
.env-state .ok { color: #52c41a; }
.env-state .warn { color: #d48806; }
.locations { margin-top: 6px; font-size: 12px; line-height: 1.7; word-break: break-all; }
.block-actions { margin-top: 10px; }
.hint { margin-top: 8px; font-size: 12px; line-height: 1.7; }
.cmd-box {
  position: relative;
  margin-top: 10px;
  padding: 12px 84px 12px 12px;
  border-radius: 8px;
  background: var(--kal-block-bg);
}
.cmd-box pre {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-all;
  font-size: 12.5px;
  line-height: 1.7;
}
.cmd-copy { position: absolute; top: 10px; right: 10px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
.notes { margin: 0; padding-left: 18px; font-size: 12px; line-height: 1.8; }
.footer { display: flex; align-items: center; justify-content: space-between; margin-top: 14px; }
.doc-link { padding: 0; }
</style>
