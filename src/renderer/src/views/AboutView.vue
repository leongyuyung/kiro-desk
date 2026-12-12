<script setup lang="ts">
import { computed, ref } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import { useUpdateStore } from '@/stores/update'
import DeskBrand from '@/components/common/DeskBrand.vue'
import { APP_AUTHOR, APP_AUTHOR_URL, APP_REPOSITORY_URL } from '@shared/appIdentity'

const settingsStore = useSettingsStore()
const updateStore = useUpdateStore()
const checked = ref(false)
const checkError = ref('')
const version = computed(() => settingsStore.appInfo?.version || '—')
const statusText = computed(() => {
  if (checkError.value) return checkError.value
  if (updateStore.checking) return 'Checking for updates…'
  if (updateStore.ready) return `Version ${updateStore.result?.latest} is ready to install.`
  if (updateStore.phase === 'downloading' || updateStore.phase === 'verifying') return `Downloading version ${updateStore.result?.latest} in the background…`
  if (updateStore.hasUpdate) return `Version ${updateStore.result?.latest} is available.`
  return checked.value || updateStore.result ? 'You’re up to date.' : 'Updates are checked and downloaded automatically.'
})
const credits = [
  { name: 'Kiro Manager Lite', url: 'https://github.com/lucks-cloud/kiro-manager-lite', desc: 'The original application by lucks-cloud. Kiro Desk builds on version 1.0.52 (AGPL-3.0).' },
  { name: 'Kiro-account-manager', url: 'https://github.com/chaogei/Kiro-account-manager', desc: 'Account management API implementation (AGPL-3.0).' },
  { name: 'Kiro-Go', url: 'https://github.com/Quorinex/Kiro-Go', desc: 'OpenAI and Anthropic compatible API service.' },
  { name: 'kiro.rs', url: 'https://github.com/hank9999/kiro.rs', desc: 'Anthropic compatible proxy written in Rust.' },
  { name: 'new-api', url: 'https://github.com/QuantumNous/new-api', desc: 'AI gateway for models and applications.' },
  { name: 'sub2api', url: 'https://github.com/touwaeriol/sub2api', desc: 'AI gateway and subscription quota management.' },
  { name: 'Kiro', url: 'https://github.com/kirodotdev/Kiro', desc: 'Official Kiro repository.' },
  { name: 'Material Symbols', url: 'https://github.com/google/material-design-icons', desc: 'Sidebar controls by Google (Apache 2.0).' },
  { name: 'Google Fonts', url: 'https://fonts.google.com/', desc: 'Anybody, Bitcount Ink, Neonderthaw and Smooch (SIL OFL 1.1); Homemade Apple (Apache 2.0).' },
  { name: 'Acorn', url: 'https://github.com/acornjs/acorn', desc: 'JavaScript parser for update-compatible model routing (MIT).' }
]
function open(url: string): void { void window.api.openExternal(url) }
async function checkUpdate(): Promise<void> {
  if (updateStore.checking) return
  checkError.value = ''
  const response = await updateStore.checkNow()
  checked.value = true
  if (response.error) checkError.value = response.error
}
</script>

<template>
  <div class="about">
    <header class="about-brand"><DeskBrand variant="wordmark" style="--desk-brand-width: 186px" /></header>
    <section class="about-release" aria-label="Version and updates">
      <div><p class="about-version">Version {{ version }}</p><p class="about-update-status muted" role="status">{{ statusText }}</p></div>
      <div class="about-release-actions">
        <a-button v-if="updateStore.hasUpdate" type="primary" @click="updateStore.showModal">{{ updateStore.ready ? 'Install update' : 'View update' }}</a-button>
        <a-button :loading="updateStore.checking" @click="checkUpdate">Check for updates</a-button>
      </div>
    </section>
    <section class="about-author" aria-labelledby="about-author-title">
      <h2 id="about-author-title">Author</h2>
      <div><a :href="APP_AUTHOR_URL" class="author-name" @click.prevent="open(APP_AUTHOR_URL)">{{ APP_AUTHOR }}</a><a :href="APP_REPOSITORY_URL" class="project-link" @click.prevent="open(APP_REPOSITORY_URL)">View project on GitHub</a></div>
    </section>
    <section aria-labelledby="about-credits-title">
      <h2 id="about-credits-title">Credits and license</h2>
      <p class="muted license-note">Kiro Desk is free and open source under <a :href="APP_REPOSITORY_URL + '/blob/main/LICENSE'" @click.prevent="open(APP_REPOSITORY_URL + '/blob/main/LICENSE')">AGPL-3.0</a>. Original notices and third-party licenses are preserved.</p>
      <ul class="credits"><li v-for="item in credits" :key="item.url"><a :href="item.url" @click.prevent="open(item.url)">{{ item.name }}</a><span class="muted">{{ item.desc }}</span></li></ul>
    </section>
  </div>
</template>

<style scoped>
.about { width: 100%; max-width: 900px; padding-bottom: 30px; }
.about-brand { padding-bottom: 28px; }
.about section { padding: 26px 0; border-top: 1px solid var(--desk-line); }
.about h2 { margin: 0 0 18px; font-family: var(--desk-display-font); font-size: 21px; font-weight: 680; font-stretch: 110%; font-synthesis: none; line-height: 1.4; }
.about-release { display: flex; justify-content: space-between; align-items: center; gap: 24px; flex-wrap: wrap; }
.about-version { margin: 0; font-size: 22px; font-weight: 600; color: var(--desk-text); }
.about-update-status { margin: 8px 0 0; max-width: 500px; font-size: 13px; line-height: 1.65; }
.about-release-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.about-author { display: grid; grid-template-columns: 180px minmax(0, 1fr); gap: 24px; }
.about-author h2 { margin: 0; }
.author-name { font-size: 17px; font-weight: 600; }
.project-link { display: block; width: fit-content; margin-top: 8px; font-size: 13px; }
.license-note { margin: 0 0 20px; line-height: 1.7; font-size: 13px; }
.credits { list-style: none; padding: 0; margin: 0; }
.credits li { display: grid; grid-template-columns: 180px minmax(0, 1fr); gap: 24px; padding: 12px 0; line-height: 1.65; font-size: 13px; }
.credits li + li { border-top: 1px solid color-mix(in srgb, var(--desk-line) 55%, transparent); }
.credits a { align-self: start; width: fit-content; }
@media (max-width: 760px) { .about-author, .credits li { grid-template-columns: minmax(0, 1fr); gap: 5px; } }
</style>
