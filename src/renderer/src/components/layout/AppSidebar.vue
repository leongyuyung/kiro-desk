<script setup lang="ts">
import { computed } from 'vue'
import DeskBrand from '@/components/common/DeskBrand.vue'
import SidebarActionIcon from './SidebarActionIcon.vue'
import { useSettingsStore } from '@/stores/settings'
import { useUpdateStore } from '@/stores/update'
import { useAppNav } from './useAppNav'
const settingsStore = useSettingsStore()
const updateStore = useUpdateStore()
const { items, selectedKeys, navigate, goHome, darkModeLabel, toggleDark } = useAppNav()
const collapsed = computed(() => settingsStore.settings.sidebarCollapsed)
const appearanceAction = computed(() => 'Switch to ' + darkModeLabel.value.toLowerCase())
const sidebarAction = computed(() => collapsed.value ? 'Expand sidebar' : 'Collapse sidebar')
</script>
<template>
  <aside class="app-sidebar desk-sidebar" :class="{ collapsed }" :style="{ width: collapsed ? '76px' : '196px' }">
    <div class="desk-brand-area">
      <button type="button" class="desk-brand-home" aria-label="Kiro Desk — Overview" @click="goHome"><DeskBrand :variant="collapsed ? 'compact' : 'wordmark'" /></button>
    </div>
    <nav id="desk-sidebar-navigation" class="desk-navigation" aria-label="Main navigation">
      <button v-for="item in items" :key="item.key" type="button" class="desk-nav-item"
        :class="{ 'desk-nav-lower': item.key === 'settings' }" :aria-current="selectedKeys.includes(item.key) ? 'page' : undefined"
        :aria-label="item.key === 'about' && updateStore.hasUpdate ? 'About — update available' : item.label" :title="collapsed ? item.label : undefined" @click="navigate({ key: item.key })">
        {{ collapsed ? item.shortLabel : item.label }}
        <span v-if="item.key === 'about' && updateStore.hasUpdate" class="desk-update-dot" aria-hidden="true" />
      </button>
    </nav>
    <div class="desk-sidebar-footer">
      <button type="button" :aria-label="appearanceAction" :title="appearanceAction" @click="toggleDark">
        <SidebarActionIcon :name="settingsStore.isDark ? 'light_mode' : 'dark_mode'" />
      </button>
      <button type="button" :aria-label="sidebarAction" :title="sidebarAction" :aria-expanded="!collapsed"
        aria-controls="desk-sidebar-navigation" @click="settingsStore.update({ sidebarCollapsed: !collapsed })">
        <SidebarActionIcon :name="collapsed ? 'left_panel_open' : 'left_panel_close'" />
      </button>
    </div>
  </aside>
</template>
<style scoped>
.desk-sidebar { padding: 0 12px; overflow: auto; }
.desk-brand-area { flex: 0 0 auto; min-height: 114px; padding: 24px 10px 14px; }
.desk-brand-home { display: block; border: 0; padding: 0; background: transparent; color: var(--desk-text); cursor: pointer; }
.desk-update-dot { display: inline-block; width: 6px; height: 6px; margin-left: 9px; margin-bottom: 2px; border-radius: 50%; background: var(--desk-accent); box-shadow: 0 0 7px color-mix(in srgb, var(--desk-accent) 50%, transparent); vertical-align: middle; }
.desk-navigation { display: flex; flex-direction: column; flex: 1; min-height: 340px; gap: 4px; }
.desk-nav-item { position: relative; padding: 8px 11px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--desk-secondary); text-align: left; font-family: var(--desk-display-font, sans-serif); font-size: 16px; font-stretch: 82%; font-weight: 600; line-height: 1.25; cursor: pointer; }
.desk-nav-item:hover { color: var(--desk-text); background: var(--desk-hover); }
.desk-nav-item[aria-current="page"] { color: var(--desk-accent); background: var(--desk-selected); }
.desk-nav-item::before {
  content: '';
  position: absolute;
  top: calc(50% - 7px);
  left: -1px;
  width: 2px;
  height: 14px;
  border-radius: 1px;
  background: var(--desk-accent);
  opacity: 0;
  transform: scaleY(.35);
  pointer-events: none;
}
.desk-nav-item[aria-current="page"]::before { opacity: 1; transform: scaleY(1); }
.desk-nav-lower { margin-top: auto; }
.desk-sidebar-footer { display: flex; align-items: center; justify-content: space-between; gap: 4px; padding: 12px 0; }
.desk-sidebar-footer button { display: grid; place-items: center; flex: 0 0 auto; width: 36px; height: 36px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--desk-secondary); cursor: pointer; }
.desk-sidebar-footer button:hover { background: var(--desk-hover); color: var(--desk-accent); }
.desk-sidebar-footer button:focus-visible { outline: 2px solid var(--desk-accent); outline-offset: 1px; color: var(--desk-accent); }
@media (forced-colors: active) {
  .desk-nav-item[aria-current="page"] { border-color: Highlight; }
  .desk-sidebar-footer button:focus-visible { outline-color: Highlight; }
}
.collapsed { padding-inline: 7px; }
.collapsed .desk-brand-area { padding: 28px 0 14px; display: grid; justify-content: center; }
.collapsed .desk-brand-home { --desk-brand-width: 60px; }
.collapsed .desk-nav-item { text-align: center; padding: 8px 2px; font-size: 12px; font-stretch: 95%; line-height: 1.5; }
.collapsed .desk-update-dot { position: absolute; top: 5px; right: 5px; width: 5px; height: 5px; margin: 0; }
.collapsed .desk-sidebar-footer { flex-direction: column; justify-content: center; }
</style>
