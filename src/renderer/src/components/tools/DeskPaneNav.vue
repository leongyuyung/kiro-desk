<script setup lang="ts">
type Pane = { id: string; label: string }
const props = defineProps<{ modelValue: string; panes: readonly Pane[]; idBase: string; label: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
function move(event: KeyboardEvent, index: number) {
  const count = props.panes.length
  const next = { ArrowLeft: (index + count - 1) % count, ArrowRight: (index + 1) % count, Home: 0, End: count - 1 }[event.key]
  if (next === undefined) return
  event.preventDefault()
  const button = (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]
  emit('update:modelValue', props.panes[next].id)
  button?.focus()
}
</script>

<template>
  <div class="desk-pane-nav" role="tablist" aria-orientation="horizontal" :aria-label="label">
    <button v-for="(pane, index) in panes" :id="`${idBase}-tab-${pane.id}`" :key="pane.id"
      type="button" role="tab" :aria-controls="`${idBase}-pane-${pane.id}`" :aria-selected="modelValue === pane.id"
      :tabindex="modelValue === pane.id ? 0 : -1" @click="emit('update:modelValue', pane.id)" @keydown="move($event, index)">
      {{ pane.label }}
    </button>
  </div>
</template>

<style scoped>
.desk-pane-nav { display: flex; gap: clamp(20px, 3vw, 36px); border-bottom: 1px solid var(--desk-line); }
.desk-pane-nav button { position: relative; flex: 0 0 auto; margin: 0 0 -1px; padding: 8px 0 12px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--desk-secondary); font-family: var(--desk-display-font, sans-serif); font-size: 15px; font-stretch: 85%; font-weight: 600; line-height: 1.4; cursor: pointer; }
.desk-pane-nav button:hover { color: var(--desk-text); }
/* The mark recedes toward the next tab and opens from the previous side.
   Keeping it inside each button also tracks variable label widths and zoom. */
.desk-pane-nav button::after {
  content: '';
  position: absolute;
  inset-inline: 0;
  bottom: -2px;
  height: 2px;
  border-radius: 1px;
  background: var(--desk-accent);
  pointer-events: none;
  opacity: 0;
  transform: translateX(-42%) scaleX(.16);
}
.desk-pane-nav button:has(~ [aria-selected="true"])::after {
  transform: translateX(42%) scaleX(.16);
}
.desk-pane-nav button[aria-selected="true"] { color: var(--desk-accent); }
.desk-pane-nav button[aria-selected="true"]::after { opacity: 1; transform: translateX(0) scaleX(1); }
@media (forced-colors: active) {
  .desk-pane-nav button[aria-selected="true"] { border-bottom-color: Highlight; }
}
.desk-pane-nav button:focus-visible { outline: 2px solid var(--desk-accent); outline-offset: 2px; }
</style>
