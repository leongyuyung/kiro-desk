import { ref, watch } from 'vue'

/** A reused detail drawer must hide secrets when its identity or privacy mode changes. */
export function useSecretReveal(resetKey: () => unknown) {
  const showSecrets = ref(false)
  const showPassword = ref(false)
  watch(resetKey, () => {
    showSecrets.value = false
    showPassword.value = false
  }, { flush: 'sync' })
  return { showSecrets, showPassword }
}
