<script setup lang="ts">
defineProps<{ title: string }>()
</script>

<template>
  <section class="desk-tool-group">
    <header class="tool-group-heading">
      <div class="tool-group-summary">
        <div class="tool-group-title"><h2>{{ title }}</h2><span v-if="$slots.status" class="group-status"><slot name="status" /></span></div>
        <p v-if="$slots.description" class="group-description"><slot name="description" /></p>
      </div>
      <div v-if="$slots.actions" class="tool-group-actions"><slot name="actions" /></div>
    </header>
    <slot />
  </section>
</template>

<style scoped>
.desk-tool-group { min-width: 0; padding: 28px 0; border-bottom: 1px solid var(--desk-line); }
.desk-tool-group:last-child { border-bottom: 0; }
.tool-group-heading { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px 24px; }
.tool-group-summary { flex: 1 1 300px; min-width: 0; }
.tool-group-title { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 14px; }
.tool-group-title h2 { margin: 0; color: var(--desk-section-ink); font-family: var(--desk-display-font); font-size: clamp(19px,1.55vw,22px); font-weight: 680; font-stretch: 110%; font-synthesis: none; line-height: 1.35; letter-spacing: 0; overflow-wrap: break-word; text-shadow: 0 0 7px var(--desk-section-glow); }
.group-status { color: var(--desk-secondary); font-size: 12px; }
.group-description { margin: 6px 0 0; max-width: 80ch; color: var(--desk-secondary); font-size: 14px; line-height: 1.55; }
.tool-group-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; min-height: 26px; }
.desk-tool-group :deep(.setting-line) { display: grid; grid-template-columns: minmax(130px, 190px) minmax(0, 1fr); align-items: baseline; gap: 6px 20px; padding: 13px 0; border-top: 1px solid var(--desk-line); }
.desk-tool-group :deep(.setting-line:first-of-type) { margin-top: 15px; }
.desk-tool-group :deep(.setting-name) { color: var(--desk-text); font-size: 13px; font-weight: 550; }
.desk-tool-group :deep(.setting-controls) { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; min-width: 0; }
.desk-tool-group :deep(.setting-note) { max-width: 90ch; margin: 10px 0; color: var(--desk-secondary); font-size: 12.5px; line-height: 1.6; overflow-wrap: anywhere; }
.desk-tool-group :deep(.quiet-state) { font-size: 12px; font-weight: 500; color: var(--desk-secondary); }
.desk-tool-group :deep(.plain-table-wrap) { width: 100%; overflow-x: auto; margin-top: 15px; }
.desk-tool-group :deep(.plain-table) { width: 100%; border-spacing: 0; border-collapse: collapse; text-align: left; }
.desk-tool-group :deep(.plain-table th), .desk-tool-group :deep(.plain-table td) { padding: 10px 14px 10px 0; vertical-align: middle; border-bottom: 1px solid var(--desk-line); }
.desk-tool-group :deep(.plain-table th) { color: var(--desk-muted); font-size: 12px; font-weight: 500; }
.desk-tool-group :deep(.plain-table td) { color: var(--desk-text); font-size: 13px; line-height: 1.5; }
.desk-tool-group :deep(.plain-table tr:last-child td) { border: 0; }
.desk-tool-group :deep(.row-action) { padding: 2px 0; color: var(--desk-accent); background: transparent; border: 0; font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
.desk-tool-group :deep(.row-action:hover) { text-decoration: underline; }
.desk-tool-group :deep(.row-action:focus-visible) { outline: 2px solid var(--desk-accent); outline-offset: 2px; }
.desk-tool-group :deep(.row-action:disabled) { color: var(--desk-muted); cursor: default; text-decoration: none; }
@container tools-page (max-width: 600px) {
  .desk-tool-group :deep(.setting-line) { grid-template-columns: 1fr; }
}
</style>
