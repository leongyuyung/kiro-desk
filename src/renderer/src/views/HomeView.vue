<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { useRouter } from 'vue-router'
import AccountDetailDrawer from '@/components/accounts/AccountDetailDrawer.vue'
import { sumQuota } from '@/components/home/QuotaStatsCard.vue'
import ApiKeyDetailDrawer from '@/components/keys/ApiKeyDetailDrawer.vue'
import ApiKeyTestModal from '@/components/keys/ApiKeyTestModal.vue'
import { usePrivacy } from '@/composables/usePrivacy'
import { useAccountsStore, type AccountLoginAction } from '@/stores/accounts'
import { useKeysStore } from '@/stores/keys'
import { useSettingsStore } from '@/stores/settings'
import { displayEmail, displayKey, displayName, displayNote } from '@/utils/display'
import { formatCreditsGrouped } from '@/utils/format'
import { keyStatusKey } from '@/utils/keyEntry'
import type { Account, KeyEntry } from '@shared/types'

const AddAccountModal = defineAsyncComponent(() => import('@/components/accounts/AddAccountModal.vue'))
const AddApiKeyModal = defineAsyncComponent(() => import('@/components/keys/AddApiKeyModal.vue'))
const ImportAccountsFileModal = defineAsyncComponent(() => import('@/components/accounts/ImportAccountsFileModal.vue'))
const ImportAccountsTextModal = defineAsyncComponent(() => import('@/components/accounts/ImportAccountsTextModal.vue'))

const router = useRouter()
const accountsStore = useAccountsStore()
const keysStore = useKeysStore()
const settingsStore = useSettingsStore()
const { maskAccount, maskKey } = usePrivacy()

type CredentialKind = 'account' | 'key'
type Status = { label: string; tone: 'healthy' | 'issue' | 'neutral' }
type Selection = { kind: CredentialKind; id: string }

interface CredentialRow extends Selection {
  name: string
  identifier: string
  type: string
  status: Status
  remaining?: number
}

const accountStatuses: Record<Account['status'], Status> = {
  active: { label: 'Healthy', tone: 'healthy' },
  expired: { label: 'Expired', tone: 'issue' },
  error: { label: 'Issue', tone: 'issue' },
  banned: { label: 'Suspended', tone: 'issue' },
  unknown: { label: 'Unchecked', tone: 'neutral' }
}

const keyStatuses: Record<ReturnType<typeof keyStatusKey>, Status> = {
  normal: { label: 'Healthy', tone: 'healthy' },
  error: { label: 'Issue', tone: 'issue' },
  unchecked: { label: 'Unchecked', tone: 'neutral' }
}

const credentialQuery = ref('')
const selection = ref<Selection | null>(null)
const keyTestTarget = ref<KeyEntry | null>(null)
const addAccountOpen = ref(false)
const addKeyOpen = ref(false)
const importFileOpen = ref(false)
const importTextOpen = ref(false)
const detecting = ref(false)
const requestedBalanceSource = ref<'keys' | 'accounts'>('keys')
const precision = computed(() => settingsStore.settings.usagePrecision)

function credits(value: number | undefined): string {
  return formatCreditsGrouped(value, precision.value)
}

function accountLabel(account: Account): string {
  return displayName(account, maskAccount('nickname')) || 'Account'
}

function keyLabel(entry: KeyEntry): string {
  return displayNote(entry.note, maskKey('note')) || 'API key'
}

function remainingCredits(limit?: number, used?: number): number | undefined {
  if (limit == null || used == null || !Number.isFinite(limit) || !Number.isFinite(used) || limit <= 0) {
    return undefined
  }
  return Math.max(0, limit - used)
}

const credentialRows = computed<CredentialRow[]>(() => [
  ...keysStore.liveKeys.map((entry): CredentialRow => {
    const status = keyStatuses[keyStatusKey(entry)]
    return {
      kind: 'key',
      id: entry.id,
      name: keyLabel(entry),
      identifier: entry.key.length > 4 ? displayKey(entry.key, true) : '****',
      type: 'API key',
      status,
      remaining: status.tone === 'issue' ? undefined : remainingCredits(entry.totalCredits, entry.usedCredits)
    }
  }),
  ...accountsStore.liveAccounts.map((account): CredentialRow => ({
    kind: 'account',
    id: account.id,
    name: accountLabel(account),
    identifier: displayEmail(account.email, maskAccount('email')),
    type: 'Account',
    status: accountStatuses[account.status],
    remaining: account.status === 'active' ? remainingCredits(account.usage.limit, account.usage.current) : undefined
  }))
])

const visibleCredentials = computed(() => {
  const query = credentialQuery.value.toLowerCase()
  if (!query) return credentialRows.value
  return credentialRows.value.filter((row) =>
    [row.name, row.identifier, row.type, row.status.label].some((value) => value.toLowerCase().includes(query))
  )
})

const balanceSource = computed(() => !keysStore.liveKeys.length ? 'accounts'
  : !accountsStore.liveAccounts.length ? 'keys' : requestedBalanceSource.value)
const balance = computed(() => sumQuota(balanceSource.value === 'accounts'
  ? accountsStore.liveAccounts.filter(account => account.status === 'active')
    .map(account => ({ limit: account.usage.limit ?? 0, used: account.usage.current ?? 0 }))
  : keysStore.liveKeys.filter(entry => keyStatusKey(entry) !== 'error')
    .map(entry => ({ limit: entry.totalCredits ?? 0, used: entry.usedCredits ?? 0 }))))
// Original Anybody advances at width 120 / weight 670 (2000 units/em), kerning off.
// CSS normalizes its .688em ink to Bitcount's .60em digits. Fit both faces
// against the wider value so switching themes keeps the same optical size.
const anybodyAdvances: Record<string, number> = {
  '$': 1501, ' ': 647, '0': 1431, '1': 1359, '2': 1463, '3': 1484,
  '4': 1437, '5': 1448, '6': 1465, '7': 1327, '8': 1445, '9': 1460,
  ',': 695, '.': 526, '-': 1119
}
const anybodyWidth = (text: string): number => [...text].reduce((sum, char) => sum + (anybodyAdvances[char] ?? 2000), 0) / 2000
const balanceGlyphUnits = computed(() => {
  const amount = credits(balance.value.available)
  return Math.max(4.44, amount.length * .6 + 1.44,
    (anybodyWidth(amount) + anybodyWidth('$$$ ') * .768) * (.6 / .688) + .04 * .768)
})


const usagePercent = computed(() => balance.value.percentUsed.toFixed(2))

const gateway = computed<Status>(() => {
  const status = keysStore.status
  if (!status) return { label: 'Gateway status unknown', tone: 'neutral' }
  if (status.running) return { label: 'Gateway running', tone: 'healthy' }
  if (status.enabled) return { label: 'Gateway unavailable', tone: 'issue' }
  return { label: 'Gateway off', tone: 'neutral' }
})

const activeAccount = computed(() => accountsStore.activeAccount)
const activeCliAccount = computed(() => accountsStore.activeAccountCli)
const activeGatewayKey = computed(() => keysStore.status?.running ? keysStore.activeKey : undefined)

const accountDetail = computed(() => {
  const target = selection.value
  if (target?.kind !== 'account') return null
  return accountsStore.accounts.find((account) => account.id === target.id) ?? null
})
const keyDetail = computed(() => {
  const target = selection.value
  if (target?.kind !== 'key') return null
  return keysStore.liveKeys.find((entry) => entry.id === target.id) ?? null
})

function openDetails(kind: CredentialKind, id: string): void {
  selection.value = { kind, id }
}

function openAccountImport(kind: 'file' | 'text'): void {
  if (kind === 'file') importFileOpen.value = true
  else importTextOpen.value = true
}

function loginFromHome(action: AccountLoginAction, account: Account): void {
  selection.value = null
  accountsStore.requestAccountLogin(account.id, action)
  void router.push({ name: 'accounts' })
}

function goKeys(): void {
  selection.value = null
  void router.push({ name: 'keys' })
}

async function redetect(): Promise<void> {
  if (detecting.value) return
  detecting.value = true
  try {
    await Promise.all([accountsStore.syncActiveFromIde(), accountsStore.syncActiveFromCli()])
  } finally {
    detecting.value = false
  }
}
</script>

<template>
  <div class="desk-home" :class="{ 'home-light': !settingsStore.isDark }">
    <header class="desk-home-header">
      <h1 class="page-heading">Overview</h1>
      <RouterLink :to="{ name: 'keys' }" class="home-link home-gateway" :data-tone="gateway.tone">
        {{ gateway.label }}
      </RouterLink>
    </header>

    <div class="home-hero">
    <section class="desk-home-section desk-balance" aria-labelledby="home-balance-title">
      <div class="home-balance-heading">
        <h2 id="home-balance-title">Credit balance</h2>
        <div v-if="keysStore.liveKeys.length && accountsStore.liveAccounts.length" class="home-balance-sources" role="group" aria-label="Credit source">
          <button type="button" :aria-pressed="balanceSource === 'keys'" @click="requestedBalanceSource = 'keys'">API keys</button>
          <button type="button" :aria-pressed="balanceSource === 'accounts'" @click="requestedBalanceSource = 'accounts'">Accounts</button>
        </div>
      </div>
      <template v-if="balance.validCount">
        <p class="home-balance-total" :style="{ '--home-credit-units': balanceGlyphUnits }">
          <strong class="home-main-balance">
            <span class="home-credit-base"><span class="home-credit-dollars" aria-hidden="true">$$$ </span>{{ credits(balance.available) }}</span>
            <span class="home-credit-sweep" aria-hidden="true"><span class="home-credit-dollars">$$$ </span>{{ credits(balance.available) }}</span>
          </strong>
          <span class="home-credit-unit">credits remaining</span>
        </p>
        <div
          class="home-usage-meter"
          role="progressbar"
          aria-label="Credit usage"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="usagePercent"
        >
          <span :style="{ width: `${usagePercent}%` }" />
        </div>
        <p class="home-usage-caption">
          <span>{{ credits(balance.totalUsed) }} of {{ credits(balance.totalLimit) }} used</span>
          <span>{{ usagePercent }}%</span>
        </p>
      </template>
      <p v-else class="home-empty">{{ credentialRows.length ? 'Credit usage appears after a successful sync.' : 'Add a credential to see credit usage.' }}</p>
    </section>
    <section class="desk-home-section home-connections" aria-labelledby="home-current-title">
      <div class="home-section-toolbar">
        <h2 id="home-current-title">Connections</h2>
        <button type="button" class="home-control" :disabled="detecting" @click="redetect">
          {{ detecting ? 'Detecting…' : 'Detect again' }}
        </button>
      </div>
      <dl class="home-current">
        <div>
          <dt>Kiro IDE</dt>
          <dd>
            <button v-if="activeAccount" type="button" class="home-link" @click="openDetails('account', activeAccount.id)">
              {{ accountLabel(activeAccount) }}
            </button>
            <RouterLink v-else :to="{ name: 'accounts' }" class="home-link home-muted">No managed account</RouterLink>
          </dd>
        </div>
        <div>
          <dt>Kiro CLI</dt>
          <dd>
            <button v-if="activeCliAccount" type="button" class="home-link" @click="openDetails('account', activeCliAccount.id)">
              {{ accountLabel(activeCliAccount) }}
            </button>
            <RouterLink v-else :to="{ name: 'accounts' }" class="home-link home-muted">No managed account</RouterLink>
          </dd>
        </div>
        <div v-if="activeGatewayKey">
          <dt>Gateway key</dt>
          <dd>
            <button type="button" class="home-link" @click="openDetails('key', activeGatewayKey.id)">
              {{ keyLabel(activeGatewayKey) }}
            </button>
          </dd>
        </div>
      </dl>
    </section>
    </div>

    <section class="desk-home-section" aria-labelledby="home-credentials-title">
      <div class="home-section-toolbar">
        <div>
          <h2 id="home-credentials-title">Credentials</h2>
        </div>
        <div class="home-actions">
          <input
            v-if="credentialRows.length"
            v-model.trim="credentialQuery"
            class="home-search"
            type="search"
            aria-label="Search credentials"
            placeholder="Search credentials"
          />
          <button type="button" class="home-control" @click="addAccountOpen = true">Add account</button>
          <button type="button" class="home-control home-primary" @click="addKeyOpen = true">Add API key</button>
        </div>
      </div>

      <table class="home-credentials" aria-labelledby="home-credentials-title">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Type</th>
            <th scope="col">Status</th>
            <th scope="col">Remaining</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in visibleCredentials" :key="`${row.kind}:${row.id}`">
            <td>
              <button type="button" class="home-credential-name" @click="openDetails(row.kind, row.id)">
                <strong>{{ row.name }}</strong>
                <span v-if="row.identifier" class="home-identifier">{{ row.identifier }}</span>
              </button>
            </td>
            <td>{{ row.type }}</td>
            <td><span :data-tone="row.status.tone">{{ row.status.label }}</span></td>
            <td>
              <span v-if="row.remaining !== undefined">{{ credits(row.remaining) }}</span>
              <span v-else aria-label="Unavailable">—</span>
            </td>
          </tr>
          <tr v-if="!visibleCredentials.length">
            <td colspan="4" class="home-empty">
              {{
                accountsStore.loading || keysStore.loading ? 'Loading credentials…'
                : credentialQuery && credentialRows.length ? 'No credentials match your search.'
                : 'No credentials yet.'
              }}
            </td>
          </tr>
        </tbody>
      </table>
    </section>



    <AccountDetailDrawer
      v-if="accountDetail"
      :account="accountDetail"
      @close="selection = null"
      @login="loginFromHome"
    />
    <ApiKeyDetailDrawer
      v-if="keyDetail"
      :key-entry="keyDetail"
      manage-in-keys
      @close="selection = null"
      @test="(entry) => (keyTestTarget = entry)"
      @manage="goKeys"
    />
    <ApiKeyTestModal v-if="keyTestTarget" :key-entry="keyTestTarget" @close="keyTestTarget = null" />
    <AddAccountModal v-if="addAccountOpen" v-model:open="addAccountOpen" @open-import="openAccountImport" />
    <AddApiKeyModal v-if="addKeyOpen" @close="addKeyOpen = false" />
    <ImportAccountsFileModal v-if="importFileOpen" v-model:open="importFileOpen" />
    <ImportAccountsTextModal v-if="importTextOpen" v-model:open="importTextOpen" />
  </div>
</template>

<style scoped>
.desk-home {
  --home-accent: var(--desk-accent, var(--kal-primary));
  --home-border: var(--desk-line, var(--kal-border));
  --home-ink: var(--desk-ink, var(--desk-text, light-dark(#29262f, #f2eff6)));
  --home-muted: var(--desk-muted, light-dark(#625c69, #aaa3b6));
  --home-surface: var(--desk-surface, var(--kal-card-bg));
  --home-tint: color-mix(in srgb, var(--home-accent) 7%, transparent);
  width: 100%;
  max-width: none;
  min-width: 0;
  margin: 0;
  color: var(--home-ink);
}

.home-section-toolbar,
.home-actions,
.home-usage-caption {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.desk-home-header {
  min-height: 54px;
  margin-bottom: 20px;
}

.desk-home-header h1 { margin: 0; }

.desk-home-section {
  padding-block: 20px 22px;
  border-top: 1px solid var(--home-border);
}

.desk-home-section h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
  color: var(--desk-section-ink);
  text-shadow: 0 0 3px var(--desk-section-glow), 0 0 9px var(--desk-section-halo);
}

.home-balance-total {
  margin: 7px 0 12px;
  color: var(--home-muted);
}

.home-balance-total strong {
  margin-inline-end: 2px;
  color: var(--home-ink);
  font-size: clamp(32px, 4vw, 42px);
  font-weight: 630;
  line-height: 1.16;
  letter-spacing: -0.045em;
  font-variant-numeric: tabular-nums;
}

.home-balance-total .home-main-balance {
  position: relative;
  display: inline-block;
  font-family: var(--desk-credit-font);
  font-size: clamp(38px, 4.6vw, 52px);
  font-weight: 400;
  font-synthesis: none;
  font-palette: var(--desk-credit-palette);
  letter-spacing: .015em;
  line-height: 1.2;
  white-space: nowrap;
  color: var(--home-accent);
  /* Diffuse the composed dots so the moving highlight stays equally soft. */
  filter: var(--desk-credit-lamp-filter);
}
.home-credit-base { display: block; }
/* The highlight repeats the native color glyphs, preserving every dot and gap. */
.home-credit-sweep {
  position: absolute;
  inset: 0;
  pointer-events: none;
  user-select: none;
  filter: brightness(var(--desk-credit-sweep-brightness)) drop-shadow(0 0 .045em rgb(242 218 255 / .85));
  opacity: 0;
  mask-image: linear-gradient(105deg, transparent 36%, #000 48%, #000 52%, transparent 64%);
  mask-size: 300% 100%;
  mask-position: 100% 0;
  mask-repeat: no-repeat;
  animation: home-credit-shimmer 4.5s linear infinite;
}
.home-main-balance .home-credit-dollars { font-size: .7em; opacity: .9; }
.home-light .home-main-balance { font-weight: 670; font-stretch: 120%; text-shadow: none; font-kerning: none; font-variant-numeric: normal; }
/* Counter the rounded overshoot without changing the shared line box. */
.home-light .home-credit-base { transform: translateY(-.006541em); }
.home-light .home-main-balance .home-credit-dollars {
  /* Its .717em ink matches the dark prefix's .8em ink at .6em size. */
  font-size: .768em;
  position: relative;
  top: .0683em;
  margin-inline-end: .04em;
  opacity: 1;
}
.home-light .home-credit-sweep { display: none; animation: none; }
.home-credit-unit { display: inline-block; }
@keyframes home-credit-shimmer {
  0% { mask-position: 100% 0; opacity: 0; }
  5% { mask-position: 100% 0; opacity: var(--desk-credit-sweep-opacity); }
  68% { mask-position: 0% 0; opacity: var(--desk-credit-sweep-opacity); }
  75%, 100% { mask-position: 0% 0; opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .home-credit-sweep { display: none; animation: none; }
}

.home-usage-meter {
  height: 5px;
  overflow: hidden;
  border-radius: 2px;
  background: color-mix(in srgb, var(--home-accent) 16%, var(--home-surface));
}

.home-usage-meter > span {
  display: block;
  height: 100%;
  background: var(--home-accent);
}

.home-usage-caption,
.home-count {
  margin: 6px 0 0;
  color: var(--home-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.home-section-toolbar { flex-wrap: wrap; margin-bottom: 11px; }
.home-actions { justify-content: flex-start; gap: 7px; flex-wrap: wrap; }

.home-control,
.home-search {
  min-height: 32px;
  border: 1px solid var(--home-border);
  border-radius: 6px;
  padding: 5px 10px;
  background: var(--home-surface);
  color: inherit;
  font: inherit;
  font-size: 13px;
}

.home-control { cursor: pointer; white-space: nowrap; font-weight: 600; }
.home-control:hover:not(:disabled) { background: var(--home-tint); }
.home-control:disabled { cursor: progress; opacity: 0.65; }

.home-primary {
  border-color: var(--home-border);
  background: var(--home-surface);
  color: var(--home-ink);
  font-weight: 600;
}

.home-primary:hover:not(:disabled) { border-color: var(--home-accent); background: var(--home-tint); }
.home-search { min-width: 0; width: 142px; }
.home-search::placeholder { color: var(--home-muted); opacity: 1; }

.home-control:focus-visible,
.home-search:focus-visible,
.home-link:focus-visible,
.home-credential-name:focus-visible {
  outline: 2px solid var(--home-accent);
  outline-offset: 2px;
}

.home-credentials {
  width: 100%;
  border-spacing: 0;
  table-layout: fixed;
  text-align: left;
  font-size: 13px;
}

.home-credentials th,
.home-credentials td {
  padding: 7px 10px;
  border-bottom: 1px solid var(--home-border);
}

.home-credentials th {
  border-top: 1px solid var(--home-border);
  background: var(--home-surface);
  color: var(--home-muted);
  font-size: 12px;
  font-weight: 600;
}

.home-credentials th:first-child { width: 49%; }
.home-credentials th:last-child,
.home-credentials td:last-child { text-align: right; font-variant-numeric: tabular-nums; }
.home-credentials tr:focus-within,
.home-credentials tbody tr:hover { background: var(--home-tint); }

.home-credential-name,
.home-link {
  border: 0;
  border-radius: 3px;
  padding: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.home-credential-name { display: block; max-width: 100%; overflow-wrap: anywhere; text-align: left; }
.home-credential-name:hover strong,
.home-link:hover { text-decoration: underline; }
.home-credential-name strong { font-weight: 640; }
.home-identifier { display: block; margin-top: 2px; color: var(--home-muted); font-size: 12px; }
.home-empty { margin: 10px 0 0; color: var(--home-muted); }
.home-credentials td.home-empty { text-align: left; }
.home-gateway { display: inline-block; margin-top: 6px; white-space: nowrap; font-size: 13px; }
[data-tone='healthy'] { color: var(--desk-good, light-dark(#26704a, #95d5ad)); }
[data-tone='issue'] { color: var(--desk-warning, light-dark(#865922, #e0ba88)); }
[data-tone='neutral'],
.home-muted { color: var(--home-muted); }

.home-current { margin: 0; font-size: 13px; }
.home-current > div {
  display: grid;
  grid-template-columns: minmax(100px, 25%) minmax(0, 1fr);
  gap: 12px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--home-border);
}
.home-current dt { font-weight: 600; }
.home-current dd { margin: 0; overflow-wrap: anywhere; }
.home-current .home-link { text-align: left; }

/* The overview uses the available desktop canvas, with one clear focal value. */
.desk-home { padding-top: 20px; }
.desk-home-header { margin-bottom: 26px; }
.home-gateway { font-size: 15px; margin-top: 8px; }
.home-hero { display: grid; grid-template-columns: minmax(0, 2fr) minmax(280px, 1fr); column-gap: 48px; }
.home-hero .desk-home-section { padding-block: 26px 34px; }
.desk-home-section { padding-block: 26px 30px; }
.desk-home-section h2 { font-family: var(--desk-display-font); font-size: 22px; font-weight: 680; font-stretch: 110%; font-synthesis: none; line-height: 1.35; letter-spacing: 0; overflow-wrap: break-word; }
.home-balance-total { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px 14px; margin: 18px 0 22px; }
.home-balance-total .home-main-balance { margin: 0; font-size: clamp(78px, 8.5vw, 100px); line-height: 1.05; letter-spacing: 0; }
.home-main-balance .home-credit-dollars { font-size: .6em; }
.home-credit-unit { font-family: var(--desk-display-font); font-size: 16px; font-stretch: 108%; font-weight: 500; font-synthesis: none; line-height: 1.35; letter-spacing: 0; }
.home-usage-meter { height: 8px; }
.home-usage-caption { margin-top: 12px; font-size: 15px; }
.home-connections .home-section-toolbar { align-items: baseline; margin-bottom: 19px; }
.home-current { font-size: 15px; }
.home-current > div { grid-template-columns: 76px minmax(0, 1fr); padding: 12px 0; gap: 16px; }
.home-credentials { font-size: 15px; }
.home-credentials th { font-size: 13px; padding-block: 12px; }
.home-credentials td { height: 66px; padding-block: 13px; }
.home-credentials th:first-child, .home-credentials td:first-child { padding-inline-start: 16px; }
.home-credential-name { font-size: 16px; }
.home-identifier { margin-top: 4px; font-size: 13px; }
.home-control, .home-search { min-height: 36px; font-size: 14px; }
.home-section-toolbar { margin-bottom: 18px; }
/* Respond to the available workspace, including a collapsed sidebar. */
.desk-home { container-name: desk-overview; container-type: inline-size; }
.home-balance-heading { display:flex; align-items:baseline; justify-content:space-between; gap:12px; }
.home-balance-sources { display:flex; gap:12px; }
.home-balance-sources button { border:0; border-bottom:1px solid transparent; padding:2px 0; background:none; color:var(--home-muted); font-size:13px; cursor:pointer; }
.home-balance-sources button[aria-pressed='true'] { color:var(--home-accent); border-bottom-color:currentColor; }
.home-balance-total { container-type:inline-size; width:100%; }
.home-balance-total .home-main-balance { font-size:clamp(0px,min(8.5vw,calc((100cqi - 4px) / var(--home-credit-units))),var(--home-credit-ceiling,100px)); }
.home-current > div { grid-template-columns:100px minmax(0,1fr); }
.home-credential-name { width:100%; padding-block:3px; }
@container desk-overview (min-width: 1440px) {
  .home-hero { grid-template-columns:minmax(0,1fr) clamp(320px,32%,480px); column-gap:56px; }
  .home-balance-total { --home-credit-ceiling:136px; }
  .home-credentials th:first-child { width:40%; }
}
@container desk-overview (max-width: 1000px) {
  .home-hero { grid-template-columns:minmax(0,1fr); }
  .home-hero .desk-balance { padding-bottom:24px; }
  .home-connections .home-current { display:grid; grid-template-columns:repeat(auto-fit,minmax(180px,1fr)); gap:12px 24px; }
  .home-connections .home-current > div { display:flex; flex-direction:column; align-items:flex-start; gap:4px; padding:0; border:0; }
  .home-connections .home-current dt { font-size:13px; color:var(--home-muted); }
  .home-connections .home-section-toolbar { margin-bottom:12px; }
}
@container desk-overview (max-width: 760px) {
  .home-balance-total { --home-credit-ceiling:80px; }
}
@media (max-height:740px) {
  .desk-home { padding-top:4px; }
  .desk-home-header { margin-bottom:16px; }
  .desk-home-header .page-heading { font-size:44px; }
  .home-gateway { margin-top:4px; font-size:14px; }
  .home-hero .desk-home-section { padding-block:16px 18px; }
  .desk-home-section { padding-block:16px 20px; }
  .desk-home-section h2 { font-size:18px; }
  .home-balance-total { margin:8px 0 12px; }
  .home-usage-meter { height:6px; }
  .home-usage-caption { margin-top:8px; font-size:13px; }
  .home-section-toolbar { margin-bottom:12px; }
  .home-control,.home-search { min-height:32px; }
  .home-credentials td { height:56px; }
}

</style>
