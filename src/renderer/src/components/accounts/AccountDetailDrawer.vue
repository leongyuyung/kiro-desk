<script setup lang="ts">
import { computed, ref } from 'vue'
import { message } from 'ant-design-vue'
import '@/components/common/detail-drawer.css'
import DetailCreditUsage from '@/components/common/DetailCreditUsage.vue'
import { DownOutlined } from '@ant-design/icons-vue'
import ExportAccountsModal from '@/components/accounts/ExportAccountsModal.vue'
import { useAccountsStore, type AccountLoginAction } from '@/stores/accounts'
import { useSettingsStore } from '@/stores/settings'
import {
  IDP_META,
  STATUS_META,
  formatDate,
  formatDateTime,
  subscriptionLabel
} from '@/utils/format'
import { displayEmail, displayName, displayNote, maskSensitive } from '@/utils/display'
import { usePrivacy } from '@/composables/usePrivacy'
import { useSecretReveal } from '@/composables/useSecretReveal'
import { toPlain } from '@/utils/ipc'
import { copyText, notifyResult } from '@/utils/ui'
import { regionLabel } from '@shared/regions'
import type { Account } from '@shared/types'

const props = defineProps<{
  account: Account | null
  /** 列表页该账号正在进行的操作（与卡片同一份），登录按钮据此转圈 */
  busyAction?: string | null
}>()
const emit = defineEmits<{ close: []; login: [action: AccountLoginAction, account: Account] }>()

const accountsStore = useAccountsStore()
const settingsStore = useSettingsStore()

const { showSecrets, showPassword } = useSecretReveal(() => props.account?.id)
const busy = ref(false)
const exportOpen = ref(false)
const portalOpening = ref(false)

// 列表里的行对象在 store 更新后会被替换，这里始终取最新副本
const account = computed(() =>
  props.account ? (accountsStore.get(props.account.id) ?? props.account) : null
)

const precision = computed(() => settingsStore.settings.usagePrecision)
const { maskAccount } = usePrivacy()

const email = computed(() =>
  displayEmail(account.value?.email ?? '', maskAccount('email'))
)

/** 备注同样跟随隐私打码，否则卡片遮住了、点开详情又露出来 */
const note = computed(() =>
  displayNote(account.value?.note, maskAccount('note'))
)

/** 昵称跟随打码 */
const nickname = computed(() => {
  const a = account.value
  if (!a) return '-'
  if (maskAccount('nickname')) return displayName(a, true)
  return a.nickname || '-'
})

/**
 * 抽屉宽度：与 API Key 详情抽屉同一口径。
 * 窄窗口下退回视口的 92%，避免抽屉宽过窗口本身。
 */
const drawerWidth = computed(() => Math.min(720, Math.round(window.innerWidth * 0.92)))

const tokenExpiry = computed(() => {
  const expiresAt = account.value?.credentials.expiresAt
  if (!expiresAt) return { text: '-', expired: false }
  const expired = expiresAt <= Date.now()
  const minutes = Math.round((expiresAt - Date.now()) / 60_000)
  return {
    text: expired ? `Expired ${formatDateTime(expiresAt)}` : `${formatDateTime(expiresAt)}(in about ${minutes} min)`,
    expired
  }
})

function mask(value?: string): string {
  if (!value) return '-'
  if (showSecrets.value) return value
  return maskSensitive(value)
}

/** 注册密码单独的显隐开关，与凭证区互不影响 */
/**
 * 遮挡注册密码：只露首尾各一位，中间固定 8 个星号。
 * 中间位数与真实长度无关，避免从展示长度反推出密码位数。
 */
function maskPassword(value?: string): string {
  if (!value) return '-'
  if (showPassword.value) return value
  return maskSensitive(value, 1, 1, '********')
}

function copy(label: string, value?: string): void {
  if (!value) return void message.warning(`No ${label} to copy`)
  copyText(value, `${label} copied`)
}

/** 凭证区展示的字段，顺序即界面顺序 */
const credentialFields = computed(() => {
  const target = account.value
  if (!target) return []
  return [
    { label: 'Access Token', value: target.credentials.accessToken },
    { label: 'Refresh Token', value: target.credentials.refreshToken },
    { label: 'Client ID', value: target.credentials.clientId },
    { label: 'Client Secret', value: target.credentials.clientSecret },
    { label: 'Profile ARN', value: target.profileArn || target.credentials.profileArn }
  ]
})

/** 用该账号凭证在私密窗口打开官网后台 */
async function openPortal(): Promise<void> {
  const target = account.value
  if (!target) return
  portalOpening.value = true
  try {
    // 响应式代理无法结构化克隆，过 IPC 前先剥成普通对象
    const res = await window.api.openAccountPortal(toPlain(target))
    if (!res.success) return void message.error(res.error || 'Could not open the Kiro portal')
  } finally {
    portalOpening.value = false
  }
}

async function act(kind: 'refresh' | 'check'): Promise<void> {
  const target = account.value
  if (!target) return
  busy.value = true
  try {
    if (kind === 'refresh') {
      notifyResult(await accountsStore.refreshToken(target.id), { success: 'Credentials refreshed' })
    } else {
      notifyResult(await accountsStore.checkStatus(target.id), { success: 'Usage refreshed' })
    }
  } finally {
    busy.value = false
  }
}

// ============ 登录按钮组 ============
interface LoginButton {
  action: AccountLoginAction
  label: string
  primary?: boolean
  danger?: boolean
}

/** 规则与账号卡片的「登录 / 退出」下拉一致；状态直接读 store 里的最新账号，登录 / 退出后立即跟着变 */
const loginButtons = computed<LoginButton[]>(() => {
  const a = account.value
  if (!a) return []
  const buttons: LoginButton[] = [
    a.isActive
      ? { action: 'logout', label: 'Sign out of Kiro IDE', danger: true }
      : { action: 'switch', label: 'Sign in to Kiro IDE', primary: true },
    a.isActiveCli
      ? { action: 'logout-cli', label: 'Sign out of Kiro CLI and KiroCrew', danger: true }
      : { action: 'cli-login', label: 'Sign in to Kiro CLI and KiroCrew', primary: true }
  ]
  if (!a.isActive && !a.isActiveCli) {
    buttons.push({ action: 'login-all', label: 'Sign in to IDE and CLI', primary: true })
  }
  return buttons
})

function onLoginMenu({ key }: { key: string | number }): void {
  if (account.value) emit('login', String(key) as AccountLoginAction, account.value)
}

/** 任一登录动作进行中时，「快捷登录」转圈并禁用，避免两端同时写 */
const loginBusy = computed(() =>
  ['switch', 'cli-login', 'login-all', 'logout', 'logout-cli'].includes(props.busyAction ?? '')
)
</script>

<template>
  <a-drawer
    root-class-name="desk-detail-drawer"
    :open="!!account"
    :title="email || 'Account details'"
    :width="drawerWidth"
    placement="right"
    @close="emit('close')"
  >
    <template v-if="account">
      <a-alert
        v-if="account.lastError"
        class="detail-error"
        type="error"
        show-icon
        :message="account.lastError"
      />

      <h3 class="detail-section-heading">Details</h3>
      <a-descriptions class="detail-fields" :column="1" size="small" bordered>
        <a-descriptions-item label="Status">
          <a-tag class="detail-state" :color="STATUS_META[account.status].color">{{ STATUS_META[account.status].text }}</a-tag>
          <a-tag class="detail-state" v-if="account.isActive" color="green">In use by IDE</a-tag>
          <a-tag class="detail-state" v-if="account.isActiveCli" color="blue">In use by CLI</a-tag>
        </a-descriptions-item>
        <a-descriptions-item label="Sign-in method">
          <span class="detail-provider">{{ IDP_META[account.idp].text }}</span>
          <span class="muted">{{ account.credentials.authMethod }}</span>
        </a-descriptions-item>
        <a-descriptions-item label="Nickname">{{ nickname }}</a-descriptions-item>
        <a-descriptions-item label="Note">{{ note || '-' }}</a-descriptions-item>
        <a-descriptions-item label="User ID">
          <span class="mono">{{ account.userId || '-' }}</span>
        </a-descriptions-item>
        <a-descriptions-item label="Region">
          {{ regionLabel(account.credentials.region) }}
        </a-descriptions-item>
        <a-descriptions-item label="Registration password">
          <div class="cell-row">
            <span class="mono cell-key">{{ maskPassword(account.password) }}</span>
            <a-space v-if="account.password" class="cell-actions" :size="4">
              <a-button type="link" size="small" :aria-label="showPassword ? 'Hide registration password' : 'Show registration password'" @click="showPassword = !showPassword">
                {{ showPassword ? 'Hide' : 'Show' }}
              </a-button>
              <a-button type="link" size="small" @click="copy('Registration password', account.password)">
                Copy
              </a-button>
            </a-space>
          </div>
        </a-descriptions-item>
        <a-descriptions-item label="Added">{{ formatDateTime(account.createdAt) }}</a-descriptions-item>
        <a-descriptions-item label="Last checked">{{ formatDateTime(account.lastCheckedAt) }}</a-descriptions-item>
      </a-descriptions>

      <h3 class="detail-section-heading">Subscription</h3>
      <a-descriptions class="detail-fields" :column="1" size="small" bordered>
        <a-descriptions-item label="Plan">
          <span class="detail-plan">{{ subscriptionLabel(account.subscription) }}</span>
        </a-descriptions-item>
        <a-descriptions-item label="Original plan type">
          <span class="mono">{{ account.subscription.rawType || '-' }}</span>
        </a-descriptions-item>
        <a-descriptions-item label="Next reset">
          {{ formatDate(account.usage.nextResetDate) }}
          <span v-if="account.subscription.daysRemaining !== undefined" class="muted">
            ({{ account.subscription.daysRemaining }} days from now)
          </span>
        </a-descriptions-item>
      </a-descriptions>

      <h3 class="detail-section-heading">Credits and usage</h3>
      <DetailCreditUsage
        :used="account.usage.current"
        :total="account.usage.limit"
        :percent="account.usage.percentUsed"
        :precision="precision"
        :label="account.usage.resourceDetail?.displayNamePlural"
        :unreported="account.usage.lastUpdated === 0 && account.usage.current === 0 && account.usage.limit === 0 && account.usage.baseLimit == null"
        :base-used="account.usage.baseCurrent"
        :base-total="account.usage.baseLimit"
        :trial-used="account.usage.freeTrialCurrent"
        :trial-total="account.usage.freeTrialLimit"
        :trial-expiry="account.usage.freeTrialExpiry"
        :bonuses="account.usage.bonuses"
      />
      <a-descriptions
        v-if="account.usage.resourceDetail?.overageRate"
        class="detail-fields detail-credit-overage"
        :column="1"
        size="small"
        bordered
      >
        <a-descriptions-item label="Overage rate">
          {{ account.usage.resourceDetail.currency }} {{ account.usage.resourceDetail.overageRate }} /
          {{ account.usage.resourceDetail.unit }}
          <a-tag class="detail-state" :color="account.usage.resourceDetail.overageEnabled ? 'orange' : 'default'">
            {{ account.usage.resourceDetail.overageEnabled ? 'On' : 'Off' }}
          </a-tag>
        </a-descriptions-item>
      </a-descriptions>

      <div class="detail-heading-with-action">
        <h3 class="detail-section-heading">Credentials</h3>
        <a-button type="link" size="small" :aria-label="showSecrets ? 'Hide credentials' : 'Show credentials'" @click="showSecrets = !showSecrets">
          {{ showSecrets ? 'Hide' : 'Show' }}
        </a-button>
      </div>

      <a-alert
        :type="tokenExpiry.expired ? 'warning' : 'info'"
        show-icon
        class="detail-token-expiry"
        :message="`Access token expiry: ${tokenExpiry.text}`"
      />

      <dl class="detail-secret-list">
        <div v-for="field in credentialFields" :key="field.label" class="detail-secret-row">
          <dt>{{ field.label }}</dt>
          <dd class="cell-row">
            <span class="mono cell-key">{{ mask(field.value) }}</span>
            <a-button type="link" size="small" class="cell-action" :aria-label="'Copy ' + field.label" @click="copy(field.label, field.value)">
              Copy
            </a-button>
          </dd>
        </div>
      </dl>

      <!-- 只传当前账号，导出范围即当前账号，不受列表勾选影响 -->
      <ExportAccountsModal
        v-if="exportOpen"
        v-model:open="exportOpen"
        :selected-ids="[account.id]"
      />
    </template>

    <template v-if="account" #footer>
      <div class="detail-drawer-footer">
        <!--
          「快捷登录」下拉：Kiro IDE、Kiro CLI 各一项，按该端当前是否在用此账号显示「登录」或「退出」；
          两端都没登录此账号时再给「全部登录」。和账号卡片的「登录 / 退出」下拉完全同一套规则，
          执行也交给列表页的同一套处理（安装检测、切号结果弹窗、卡片加载态），两边状态同步。
        -->
        <a-dropdown :trigger="['click']" placement="topLeft" :disabled="loginBusy">
            <a-button type="primary" :loading="loginBusy">
              Sign-in options
              <DownOutlined />
            </a-button>
            <template #overlay>
              <a-menu @click="onLoginMenu">
                <a-menu-item v-for="item in loginButtons" :key="item.action" :danger="item.danger">
                  {{ item.label }}
                </a-menu-item>
              </a-menu>
            </template>
          </a-dropdown>

        <div class="detail-footer-actions">
          <a-button :loading="busy" @click="act('refresh')">Refresh credentials</a-button>
          <a-button :loading="busy" @click="act('check')">Refresh usage</a-button>
          <a-tooltip title="Open the Kiro portal in a private window with this account">
            <a-button :loading="portalOpening" @click="openPortal">
              Open Kiro portal
            </a-button>
          </a-tooltip>
          <a-button @click="exportOpen = true">
            Export
          </a-button>
        </div>
      </div>
    </template>
  </a-drawer>
</template>
