<script setup lang="ts">
import DeskBrand from '@/components/common/DeskBrand.vue'
import { useUpdateStore } from '@/stores/update'
import { useAppNav } from './useAppNav'
const updateStore = useUpdateStore()
const { items, selectedKeys, navigate, goHome, darkModeLabel, toggleDark } = useAppNav()
</script>
<template>
  <header class="app-topnav">
    <button type="button" class="topnav-brand" aria-label="Kiro Desk — Overview" @click="goHome"><DeskBrand variant="compact" /></button>
    <a-menu :selected-keys="selectedKeys" mode="horizontal" class="topnav-menu" @click="navigate"><a-menu-item v-for="item in items" :key="item.key" :aria-label="item.key === 'about' && updateStore.hasUpdate ? 'About — update available' : item.label">{{ item.label }}<span v-if="item.key === 'about' && updateStore.hasUpdate" class="topnav-update-dot" aria-hidden="true" /></a-menu-item></a-menu>
    <button type="button" class="topnav-action" @click="toggleDark">{{ darkModeLabel }}</button>
  </header>
</template>
<style scoped>
.app-topnav { display: flex; flex: 0 0 auto; align-items: center; gap: 16px; min-height: 76px; padding: 10px 24px; border-bottom: 1px solid var(--desk-line); background: var(--desk-sidebar); }
.topnav-brand { flex: 0 0 auto; display: block; padding: 0; border: 0; color: var(--desk-text); background: transparent; cursor: pointer; }
.topnav-menu { flex: 1 1 0%; min-width: 0; justify-content: center; border-bottom: 0; background: transparent; font-family: var(--desk-display-font, sans-serif); font-size: 14px; font-stretch: 108%; font-weight: 620; }
.topnav-action { padding: 5px 0; border: 0; color: var(--desk-secondary); background: transparent; font-size: 12px; white-space: nowrap; cursor: pointer; }
.topnav-update-dot { display: inline-block; width: 6px; height: 6px; margin-left: 7px; border-radius: 50%; background: var(--desk-accent); vertical-align: middle; }
@media (max-width: 1100px) {
  .app-topnav { gap: 10px; padding-inline: 16px; }
  .topnav-menu { justify-content: flex-start; font-stretch: 100%; }
  .topnav-menu :deep(.ant-menu-item), .topnav-menu :deep(.ant-menu-submenu) { padding-inline: 10px; }
}
</style>
