import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useSettingsStore } from '@/stores/settings'

export function useAppNav() {
  const route = useRoute()
  const router = useRouter()
  const settingsStore = useSettingsStore()
  const selectedKeys = computed(() => [route.name as string])
  const items = computed(() => [
    { key: 'home', label: 'Overview', shortLabel: 'Home' },
    { key: 'accounts', label: 'Accounts', shortLabel: 'Accts' },
    { key: 'keys', label: 'API keys', shortLabel: 'Keys' },
    { key: 'proxy', label: 'Local proxy', shortLabel: 'Proxy' },
    { key: 'tools', label: 'Tools', shortLabel: 'Tools' },
    { key: 'logs', label: 'Logs', shortLabel: 'Logs' },
    { key: 'settings', label: 'Settings', shortLabel: 'Prefs' },
    { key: 'about', label: 'About', shortLabel: 'About' }
  ])
  function navigate(info: { key: string | number }): void { void router.push({ name: String(info.key) }) }
  function goHome(): void { if (route.name !== 'home') void router.push({ name: 'home' }) }
  const darkModeLabel = computed(() => settingsStore.isDark ? 'Light appearance' : 'Dark appearance')
  function toggleDark(): void { void settingsStore.update({ themeMode: settingsStore.isDark ? 'light' : 'dark' }) }
  return { items, selectedKeys, navigate, goHome, darkModeLabel, toggleDark }
}
