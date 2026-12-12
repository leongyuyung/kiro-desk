<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { DownOutlined } from '@ant-design/icons-vue'
import type { AccountDisplayMode } from '@shared/types'
import {
  parseSortKey,
  type SortDir,
  type SortField,
  type SortFieldOption,
  type SortKey
} from '@/utils/listSort'
import { bodyPopupContainer } from '@/utils/ui'
import PrivacyToggleButton from './PrivacyToggleButton.vue'

const props = withDefaults(defineProps<{
  fields: SortFieldOption[]
  displayMode: AccountDisplayMode
  size?: 'small' | 'middle' | 'large'
  scope?: 'account' | 'key'
}>(), { scope: 'account' })
const sortKey = defineModel<SortKey>('sortKey', { required: true })
const emit = defineEmits<{ changeDisplayMode: [mode: AccountDisplayMode] }>()
const open = ref(false)
const layoutLabelId = useId()
const current = computed(() => parseSortKey(sortKey.value))
const sortOptions = computed(() => props.fields.map(({ field, label }) => ({ value: field, label })))
const orderOptions = computed(() => {
  const [field] = current.value
  return [
    { value: 'desc', label: field === 'createdAt' ? 'Newest first' : field === 'email' ? 'Z to A' : 'Descending' },
    { value: 'asc', label: field === 'createdAt' ? 'Oldest first' : field === 'email' ? 'A to Z' : 'Ascending' }
  ]
})
const layouts: { value: AccountDisplayMode; label: string }[] = [
  { value: 'card', label: 'Cards' },
  { value: 'compact', label: 'Compact' },
  { value: 'list', label: 'List' }
]

function setField(field: SortField): void {
  sortKey.value = `${field}:${current.value[1]}`
}

function setOrder(direction: SortDir): void {
  sortKey.value = `${current.value[0]}:${direction}`
}
</script>

<template>
  <a-popover
    v-model:open="open"
    trigger="click"
    placement="bottomRight"
    overlay-class-name="credential-view-popover"
    :get-popup-container="bodyPopupContainer"
  >
    <a-button
      type="text"
      :size="size"
      class="credential-text-control"
      :class="{ 'is-active': open }"
      aria-label="View options"
      :aria-expanded="open"
    >
      View <DownOutlined class="credential-chevron" />
    </a-button>
    <template #content>
      <div class="credential-view-panel" role="group" aria-label="View options">
        <h3>View options</h3>
        <div class="view-layout">
          <span :id="layoutLabelId" class="view-setting-label">Layout</span>
          <a-radio-group
            :value="displayMode"
            :aria-labelledby="layoutLabelId"
            button-style="solid"
            class="view-layout-choices"
            @change="(event: any) => emit('changeDisplayMode', event.target.value)"
          >
            <a-radio-button v-for="layout in layouts" :key="layout.value" :value="layout.value">
              {{ layout.label }}
            </a-radio-button>
          </a-radio-group>
        </div>
        <div class="view-setting-row">
          <span class="view-setting-label">Sort by</span>
          <a-select
            :value="current[0]"
            :options="sortOptions"
            :virtual="false"
            aria-label="Sort by"
            :get-popup-container="bodyPopupContainer"
            @update:value="setField"
          />
        </div>
        <div class="view-setting-row">
          <span class="view-setting-label">Order</span>
          <a-select
            :value="current[1]"
            :options="orderOptions"
            :virtual="false"
            aria-label="Sort order"
            :get-popup-container="bodyPopupContainer"
            @update:value="setOrder"
          />
        </div>
        <div class="view-privacy-section">
          <PrivacyToggleButton :scope="scope" variant="fields" />
        </div>
        <div v-if="$slots.footer" class="view-footer">
          <slot name="footer" />
        </div>
      </div>
    </template>
  </a-popover>
</template>

<style scoped>
.credential-view-panel {
  box-sizing: border-box;
  width: min(292px, calc(100vw - 52px));
  max-height: calc(100vh - 100px);
  overflow-y: auto;
  padding: 5px 3px;
  color: var(--desk-text);
  font-size: 13px;
}
.credential-view-panel h3 {
  margin: 0 0 19px;
  font-family: var(--desk-display-font);
  font-size: 16px;
  font-stretch: 108%;
  font-weight: 620;
}
.view-layout { display: grid; gap: 9px; margin-bottom: 18px; }
.view-setting-label { color: var(--desk-secondary); font-size: 13px; }
.view-layout-choices { display: flex; }
.view-layout-choices :deep(.ant-radio-button-wrapper) {
  flex: 1 1 0;
  height: 30px;
  padding-inline: 8px;
  text-align: center;
  font-size: 13px;
  line-height: 28px;
}
.view-layout-choices :deep(.ant-radio-button-wrapper-checked) { box-shadow: none; }
.view-setting-row { display: grid; grid-template-columns: 64px minmax(0, 1fr); align-items: center; gap: 12px; margin-top: 10px; }
.view-setting-row :deep(.ant-select) { min-width: 0; font-size: 13px; }
.view-setting-row :deep(.ant-select-selector) { border-color: var(--desk-line); background: var(--desk-canvas); box-shadow: none; }
.view-privacy-section { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--desk-line); }
.view-footer { margin-top: 16px; padding-top: 10px; border-top: 1px solid var(--desk-line); }
.view-footer:empty { display: none; }
.view-footer :deep(.ant-btn) { width: 100%; justify-content: flex-start; text-align: start; }
</style>
