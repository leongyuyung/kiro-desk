<script setup lang="ts">
import { useSettingsStore } from '@/stores/settings'
import wordmarkLight from '@/assets/brand/kiro-wordmark-light.png'
import wordmarkDark from '@/assets/brand/kiro-wordmark-dark.png'

withDefaults(defineProps<{ variant?: 'wordmark' | 'compact' | 'icon' }>(), {
  variant: 'wordmark'
})

const settingsStore = useSettingsStore()
</script>

<template>
  <span class="desk-brand" :class="`desk-brand--${variant}`" role="img" aria-label="Kiro Desk">
    <span v-if="variant !== 'wordmark'" class="desk-brand__ghost" aria-hidden="true" />
    <svg
      v-if="variant !== 'icon'"
      class="desk-brand__lettering"
      :viewBox="variant === 'wordmark' ? '0 0 144 44' : '0 0 96 48'"
      aria-hidden="true"
      focusable="false"
    >
      <image
        v-if="variant === 'wordmark'"
        :href="settingsStore.isDark ? wordmarkDark : wordmarkLight"
        x="0.5" y="2.5" width="91.5" height="29.28"
      />
      <text
        class="desk-brand__signature"
        :x="variant === 'wordmark' ? 81.25 : 26"
        :y="variant === 'wordmark' ? 39.5 : 44"
        :font-size="variant === 'wordmark' ? 23 : 25.5"
      >Desk</text>
    </svg>
  </span>
</template>

<style scoped>
.desk-brand {
  /* A parent can set --desk-brand-width for a larger or smaller rendition. */
  display: inline-block;
  position: relative;
  flex: none;
  width: var(--desk-brand-width, var(--desk-brand-natural-width));
  aspect-ratio: var(--desk-brand-ratio);
  vertical-align: middle;
  line-height: 0;
  color: var(--desk-text, inherit);
  text-shadow: none;
  user-select: none;
}

.desk-brand--wordmark {
  --desk-brand-natural-width: 144px;
  --desk-brand-ratio: 144 / 44;
}

.desk-brand--compact {
  --desk-brand-natural-width: 96px;
  --desk-brand-ratio: 96 / 48;
}

.desk-brand--icon {
  --desk-brand-natural-width: 28px;
  --desk-brand-ratio: 1;
}

.desk-brand__lettering {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.desk-brand__signature {
  font-family: 'Homemade Apple', cursive;
  font-weight: 400;
  font-style: normal;
  font-synthesis: none;
  letter-spacing: 0;
  fill: var(--desk-signature, #6843aa);
  stroke: none;
}

.desk-brand__ghost {
  position: absolute;
  inset: 0;
  background-color: currentColor;
  -webkit-mask: url('../../assets/brand/kiro-ghost.svg') center / contain no-repeat;
  mask: url('../../assets/brand/kiro-ghost.svg') center / contain no-repeat;
}

.desk-brand--compact .desk-brand__ghost {
  /* The source square includes a small transparent margin before the silhouette. */
  inset: 4.167% auto auto -3.125%;
  width: 44.792%;
  aspect-ratio: 1;
}
</style>
