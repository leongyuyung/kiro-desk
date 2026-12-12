<script setup lang="ts">
import type { CheckboxChangeEvent } from 'ant-design-vue/es/checkbox/interface'

defineProps<{
  allSelected: boolean
  partiallySelected: boolean
  resultCount: number
  selectedCount: number
  visibleSelectedCount: number
  size: 'small' | 'middle'
  selectionOnly?: boolean
}>()

const emit = defineEmits<{
  toggleResults: [checked: boolean]
  clear: []
}>()

function toggleResults(event: CheckboxChangeEvent): void {
  emit('toggleResults', Boolean(event.target.checked))
}
</script>

<template>
  <div class="bulk-selection-bar" role="group" aria-label="Bulk selection">
    <div class="selection-controls">
      <a-checkbox
        v-if="!selectionOnly"
        :checked="allSelected"
        :indeterminate="partiallySelected"
        :disabled="resultCount === 0"
        @change="toggleResults"
      >
        Select all results ({{ resultCount }})
      </a-checkbox>
      <span class="selection-count" aria-live="polite" aria-atomic="true">
        {{ selectedCount }} selected<span v-if="selectedCount > visibleSelectedCount" class="selection-outside">
          · {{ selectedCount - visibleSelectedCount }} outside current results</span>
      </span>
      <a-button v-if="selectedCount" type="link" :size="size" @click="emit('clear')">
        Clear selection
      </a-button>
    </div>
    <div class="selection-actions">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.bulk-selection-bar,
.selection-controls,
.selection-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.bulk-selection-bar {
  justify-content: space-between;
  padding: 8px 0 10px;
  border-bottom: 1px solid var(--desk-line, var(--kal-border));
  font-size: 13px;
}

.selection-count {
  color: var(--desk-accent);
  font-weight: 550;
  font-variant-numeric: tabular-nums;
}

.selection-outside { color: var(--desk-muted, var(--kal-muted)); font-weight: 400; }

.selection-controls :deep(.ant-btn-link) {
  padding-inline: 0;
}
</style>
