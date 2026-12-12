<script setup lang="ts">
import { computed, ref } from 'vue'
import { message } from 'ant-design-vue'
import '@/components/common/detail-drawer.css'
import DetailCreditUsage from '@/components/common/DetailCreditUsage.vue'
import RegionSelect from '@/components/common/RegionSelect.vue'
import { useKeysStore } from '@/stores/keys'
import { useSettingsStore } from '@/stores/settings'
import { usePrivacy } from '@/composables/usePrivacy'
import { useSecretReveal } from '@/composables/useSecretReveal'
import { copyText } from '@/utils/ui'
import {
  displayEmail as maskedEmail,
  displayNote as maskedNote,
  displayUserId,
  maskSensitive
} from '@/utils/display'
import { formatDate, formatDateTime } from '@/utils/format'
import { regionLabel } from '@shared/regions'
import type { KeyEntry } from '@shared/types'

const props = defineProps<{ keyEntry: KeyEntry | null; manageInKeys?: boolean }>()
const emit = defineEmits<{ close: []; test: [KeyEntry]; edit: [KeyEntry]; select: [KeyEntry]; manage: [] }>()
const keysStore = useKeysStore()
const settingsStore = useSettingsStore()
const { maskKey } = usePrivacy()
const { showSecrets: showSecret } = useSecretReveal(() => [props.keyEntry?.id, maskKey('apiKey')])
const busy = ref('')

/**
 * 抽屉宽度：完整 API Key 与 User ID 都是 40+ 字符的长串，560 太窄会挤成多行。
 * 窄窗口下退回视口的 92%，避免抽屉宽过窗口本身。
 */
const drawerWidth = computed(() => Math.min(680, Math.round(window.innerWidth * 0.92)))

const entry = computed(() =>
  props.keyEntry
    ? keysStore.data.keys.find((item) => item.id === props.keyEntry?.id) ?? props.keyEntry
    : null
)
const precision = computed(() => settingsStore.settings.usagePrecision)

/** 已用占比（0-1），用于进度条 */
const percentUsed = computed(() => {
  const e = entry.value
  if (!e || !e.totalCredits) return 0
  return Math.min(1, (e.usedCredits || 0) / e.totalCredits)
})

/** 下次重置剩余天数；无重置时间则不显示 */
const resetDays = computed(() => {
  const at = entry.value?.nextResetAt
  if (!at) return undefined
  const days = Math.ceil((at - Date.now()) / 86_400_000)
  return days >= 0 ? days : undefined
})
/** 邮箱跟随全局隐私打码；上游未返回时占位 */
const emailText = computed(() => {
  const value = entry.value?.email
  return value ? maskedEmail(value, maskKey('email')) : '-'
})
/** 备注同样跟随隐私打码，否则卡片遮住了、点开详情又露出来 */
const noteMasked = computed(() =>
  maskedNote(entry.value?.note, maskKey('note'))
)
const noteText = computed(() => noteMasked.value || '-')
/** 标题也用打码后的备注，否则遮了正文却从标题露出去 */
const drawerTitle = computed(() => noteMasked.value || 'API key details')
const maskedKey = computed(() => {
  const key = entry.value?.key || ''
  if (!key) return '-'
  if (!maskKey('apiKey') || showSecret.value) return key
  return maskSensitive(key, 8, 8)
})
/**
 * 账号唯一标识，来自 Get-Usage-Limits 响应的 userInfo.userId，随刷新用量一起更新。
 * 与邮箱同样跟随全局隐私打码，但不受「显示完整凭证」按钮影响：那个按钮只管 API Key 本身。
 */
const userIdText = computed(() => {
  const value = entry.value?.userId
  return value ? displayUserId(value, maskKey('email')) : '-'
})
const isCurrent = computed(() => entry.value?.id === keysStore.data.activeKeyId)
/** 与卡片一致：管理面同步错误与对话测活错误取并集 */
const issue = computed(() => entry.value?.lastError || entry.value?.lastChatError)

/** 切换逻辑复用卡片：交给父级 KeysView 处理（含网关未开启时的开启+冲突+重启流程） */
function onSwitch(): void {
  const target = entry.value
  if (!target || isCurrent.value) return
  emit('select', target)
}

// ============ 换区 ============
const regionOpen = ref(false)
const regionValue = ref('')
const savingRegion = ref(false)

function openRegion(): void {
  regionValue.value = entry.value?.region || ''
  regionOpen.value = true
}

async function submitRegion(): Promise<void> {
  const target = entry.value
  if (!target) return
  const next = regionValue.value.trim()
  if (!next) return void message.warning('Choose or enter a region')
  if (next === target.region) {
    regionOpen.value = false
    return
  }
  savingRegion.value = true
  try {
    const error = await keysStore.setRegion(target.id, next)
    if (error) return void message.error(error)
    regionOpen.value = false
    message.success(`Region changed to ${next}. Credits updated.`)
  } finally {
    savingRegion.value = false
  }
}

async function sync(): Promise<void> {
  const target = entry.value
  if (!target || busy.value) return
  busy.value = 'sync'
  try {
    const error = await keysStore.sync(target.id)
    if (error) return void message.error(error)
    message.success('Subscription and credits updated')
  } finally {
    busy.value = ''
  }
}

function copyKey(): void {
  const target = entry.value
  if (target) copyText(target.key, 'Full API key copied')
}

/** 复制的始终是完整原值，与界面是否打码无关 */
function copyUserId(): void {
  const value = entry.value?.userId
  if (value) copyText(value, 'User ID copied')
}

function copyEmail(): void {
  const value = entry.value?.email
  if (value) copyText(value, 'Email copied')
}

async function exportKey(): Promise<void> {
  const target = entry.value
  if (!target) return
  const result = await window.api.exportToFile(target.key + '\n', `kiro-api-key-${target.id}.txt`)
  if (!result.success) message.error(result.error || 'Export failed')
  else if (result.data?.saved) message.success('Exported')
}

</script>

<template>
  <a-drawer
    root-class-name="desk-detail-drawer"
    :open="!!entry"
    :title="drawerTitle"
    :width="drawerWidth"
    placement="right"
    @close="emit('close')"
  >
    <!-- 底部：切换到该 Key 靠左，其余操作靠右；抽屉太窄时右侧一组整体换到下一行并仍靠右 -->
    <template v-if="entry" #footer>
      <div class="detail-drawer-footer">
        <a-button v-if="manageInKeys" type="primary" @click="emit('manage')">Manage API keys</a-button>
        <a-button
          v-else
          :type="isCurrent ? 'default' : 'primary'"
          :class="{ 'detail-in-use': isCurrent }"
          :disabled="isCurrent || !!busy"
          @click="onSwitch"
        >
          {{ isCurrent ? 'In use' : 'Use this key' }}
        </a-button>

        <div class="detail-footer-actions">
          <a-button
            :loading="busy === 'sync'"
            :disabled="!!busy && busy !== 'sync'"
            @click="sync"
          >
            Refresh usage
          </a-button>
          <a-button @click="emit('test', entry)">
            Test key
          </a-button>
          <a-button v-if="!manageInKeys" @click="emit('edit', entry)">Edit note</a-button>
          <a-button @click="exportKey">
            Export
          </a-button>
        </div>
      </div>
    </template>

    <template v-if="entry">
      <a-alert
        v-if="issue"
        class="detail-error"
        type="error"
        show-icon
        :message="issue"
      />

      <p class="detail-privacy-note">This key can access Kiro services. Keep it private.</p>

      <div class="detail-heading-with-action">
        <h3 class="detail-section-heading">API key</h3>
        <a-button
          v-if="maskKey('apiKey')"
          type="link"
          size="small"
          :aria-label="showSecret ? 'Hide full API key' : 'Show full API key'"
          @click="showSecret = !showSecret"
        >
          {{ showSecret ? 'Hide' : 'Show' }}
        </a-button>
      </div>
      <a-descriptions class="detail-fields" :column="1" size="small" bordered>
        <a-descriptions-item label="Full API key">
          <div class="cell-row">
            <span class="mono cell-key" :title="showSecret || !maskKey('apiKey') ? entry.key : undefined">
              {{ maskedKey }}
            </span>
            <a-button type="link" size="small" class="cell-action" aria-label="Copy full API key" @click="copyKey">
              Copy
            </a-button>
          </div>
        </a-descriptions-item>
        <a-descriptions-item label="Email">
          <div v-if="entry.email" class="cell-row">
            <span
              class="cell-key"
              :title="maskKey('email') ? undefined : entry.email"
            >{{ emailText }}</span>
            <a-button type="link" size="small" class="cell-action" aria-label="Copy email" @click="copyEmail">
              Copy
            </a-button>
          </div>
          <span v-else class="muted">-</span>
        </a-descriptions-item>
        <a-descriptions-item label="User ID">
          <div v-if="entry.userId" class="cell-row">
            <span
              class="mono cell-key"
              :title="maskKey('email') ? undefined : entry.userId"
            >{{ userIdText }}</span>
            <a-button type="link" size="small" class="cell-action" aria-label="Copy user ID" @click="copyUserId">
              Copy
            </a-button>
          </div>
          <span v-else class="muted">-</span>
        </a-descriptions-item>
      </a-descriptions>

      <h3 class="detail-section-heading">Details</h3>
      <a-descriptions class="detail-fields" :column="1" size="small" bordered>
        <a-descriptions-item label="Status">
          <a-tag class="detail-state" :color="issue ? 'red' : entry.lastCheckedAt ? 'green' : 'default'">
            {{ issue ? 'Issue' : entry.lastCheckedAt ? 'Healthy' : 'Unchecked' }}
          </a-tag>
          <a-tag class="detail-state" v-if="entry.id === keysStore.data.activeKeyId" color="green">In use</a-tag>
        </a-descriptions-item>
        <a-descriptions-item label="Note">{{ noteText }}</a-descriptions-item>
        <a-descriptions-item label="Region">
          <div class="cell-row">
            <span>{{ regionLabel(entry.region) }}</span>
            <a-button type="link" size="small" class="cell-action" aria-label="Change region" @click="openRegion">
              Change
            </a-button>
          </div>
        </a-descriptions-item>
        <a-descriptions-item label="Added">{{ formatDateTime(entry.createdAt) }}</a-descriptions-item>
        <a-descriptions-item label="Last synced">{{ formatDateTime(entry.lastCheckedAt) }}</a-descriptions-item>
      </a-descriptions>

      <h3 class="detail-section-heading">Subscription</h3>
      <a-descriptions class="detail-fields" :column="1" size="small" bordered>
        <a-descriptions-item label="Plan">
          <span class="detail-plan">{{ entry.subscription || 'Unknown' }}</span>
        </a-descriptions-item>
        <a-descriptions-item label="Next reset">
          {{ entry.nextResetAt ? formatDate(entry.nextResetAt) : '-' }}
          <span v-if="resetDays !== undefined" class="muted">({{ resetDays }} days from now)</span>
        </a-descriptions-item>
      </a-descriptions>

      <h3 class="detail-section-heading">Credits and usage</h3>
      <DetailCreditUsage
        :used="entry.usedCredits"
        :total="entry.totalCredits"
        :percent="percentUsed"
        :precision="precision"
        :base-used="entry.baseUsedCredits"
        :base-total="entry.baseTotalCredits"
        :bonus-used="entry.bonusUsedCredits"
        :bonus-total="entry.bonusTotalCredits"
        :bonuses="entry.bonuses"
      />

      <a-modal
        v-if="regionOpen"
        v-model:open="regionOpen"
        title="Change region"
        centered
        :confirm-loading="savingRegion"
        @ok="submitRegion"
      >
        <a-form layout="vertical">
          <a-form-item label="Region" required>
            <RegionSelect v-model:value="regionValue" />
          </a-form-item>
        </a-form>
        <a-alert
          type="warning"
          show-icon
          message="Changing region clears this key’s cached subscription, credits, and usage history. The app will sync again."
        />
      </a-modal>
    </template>
  </a-drawer>
</template>
