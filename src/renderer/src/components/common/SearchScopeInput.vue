<script setup lang="ts">
/**
 * 带范围选择的搜索框：左边选搜什么字段，右边输关键字。
 *
 * 默认是「智能搜索」—— 几个字段一起找，和改造前的搜索框行为一致；
 * 选了具体字段就只在那个字段里找，便于精确定位（比如只按备注筛）。
 * 账户管理与 API Key 管理共用这一份，字段选项由调用方给。
 */
import { computed } from 'vue'
import { SearchOutlined } from '@ant-design/icons-vue'
import { useSettingsStore } from '@/stores/settings'

export interface SearchScopeOption {
  value: string
  label: string
  /** 选中该范围时输入框的占位文案 */
  placeholder: string
}

const props = defineProps<{
  value: string
  scope: string
  /** 可选范围，第一项作为默认（智能搜索） */
  options: SearchScopeOption[]
}>()

const emit = defineEmits<{ 'update:value': [string]; 'update:scope': [string] }>()

const settingsStore = useSettingsStore()

const placeholder = computed(
  () => props.options.find((item) => item.value === props.scope)?.placeholder ?? 'Search'
)

const fieldOptions = computed(() =>
  props.options.map((option) => ({
    ...option,
    label: option.value === 'all' ? 'All fields' : option.label
  }))
)
</script>

<template>
  <div class="search-group">
    <a-input
      :value="props.value"
      :size="settingsStore.compactSize"
      allow-clear
      :placeholder="placeholder"
      :aria-label="placeholder"
      class="search-input"
      @update:value="(v: string) => emit('update:value', v ?? '')"
    >
      <template #prefix><SearchOutlined /></template>
    </a-input>
    <a-select
      :value="props.scope"
      :size="settingsStore.compactSize"
      :options="fieldOptions"
      :virtual="false"
      aria-label="Search field"
      class="scope-select"
      @update:value="(v: string) => emit('update:scope', v)"
    />
  </div>
</template>

<style scoped>
.search-group {
  display: flex;
  align-items: center;
  flex: 1 1 300px;
  width: 100%;
  min-width: 0;
  min-height: 36px;
  border: 1px solid var(--desk-line);
  border-radius: 6px;
  background: var(--desk-canvas);
  transition: border-color .15s ease;
}

.search-group:hover { border-color: var(--desk-secondary); }
.search-group:focus-within { border-color: var(--desk-accent); }

.search-group .search-input {
  flex: 1 1 0;
  min-width: 0;
  border: 0;
  padding-inline: 10px 6px;
  background: transparent;
  box-shadow: none;
}

.search-input :deep(.ant-input) { background: transparent; }
.search-input :deep(.ant-input-prefix) { color: var(--desk-muted); }

.search-group .scope-select {
  flex: 0 0 104px;
  width: 104px;
  border-inline-start: 1px solid var(--desk-line);
}

.scope-select :deep(.ant-select-selector) {
  min-height: 24px;
  height: 24px;
  padding-inline: 10px 20px;
  border: 0 !important;
  border-radius: 0;
  background: transparent !important;
  box-shadow: none !important;
  color: var(--desk-secondary);
  font-size: 12px;
}

.scope-select :deep(.ant-select-selection-item) { line-height: 22px; }
.scope-select :deep(.ant-select-arrow) { inset-inline-end: 9px; font-size: 9px; }

@container credential-browser (max-width: 720px) {
  .search-group .scope-select { flex-basis: 92px; width: 92px; }
}

@media (prefers-reduced-motion: reduce) {
  .search-group { transition: none; }
}
</style>
