<script setup lang="ts">
import { Lock } from '@lucide/vue'
import { onMounted, ref } from 'vue'
import { useSecurityStore } from '../../stores/security'

const security = useSecurityStore()
const password = ref('')
const remember = ref(false)
const error = ref<string | null>(null)
const busy = ref(false)
const input = ref<HTMLInputElement | null>(null)

async function unlock(): Promise<void> {
  if (!password.value || busy.value) return
  busy.value = true
  error.value = await security.unlock(password.value, remember.value)
  busy.value = false
  if (error.value) {
    password.value = ''
    input.value?.focus()
  } else {
    password.value = ''
  }
}

onMounted(() => input.value?.focus())
</script>

<template>
  <div class="lock" data-testid="lock-screen">
    <form class="lock__card" @submit.prevent="unlock">
      <div class="lock__icon" aria-hidden="true"><Lock :size="32" /></div>
      <h1>ShellCraft is locked</h1>
      <p class="lock__hint">Enter your master password to open your library.</p>
      <input
        ref="input"
        v-model="password"
        class="mt-input"
        type="password"
        autocomplete="current-password"
        placeholder="Master password"
        aria-label="Master password"
        data-testid="unlock-password"
        :disabled="busy"
      />
      <label v-if="security.status?.canRemember" class="lock__remember">
        <input v-model="remember" type="checkbox" data-testid="unlock-remember" />
        Remember on this device
      </label>
      <p v-if="error" class="mt-error" data-testid="unlock-error">{{ error }}</p>
      <button
        type="submit"
        class="mt-btn mt-btn--primary"
        :disabled="!password || busy"
        data-testid="unlock-submit"
      >
        {{ busy ? 'Unlocking…' : 'Unlock' }}
      </button>
      <p class="lock__note">
        Terminals keep running while locked. A forgotten master password can't be recovered; your
        exports are the backup.
      </p>
    </form>
  </div>
</template>

<style scoped>
.lock {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: grid;
  place-items: center;
  background: var(--bg-app);
}
.lock__card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(340px, calc(100vw - 48px));
  padding: 24px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-sidebar);
  text-align: center;
}
.lock__icon {
  font-size: 28px;
}
.lock__card h1 {
  margin: 0;
  font-size: 16px;
}
.lock__hint,
.lock__note {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.lock__remember {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 12px;
  color: var(--text-muted);
}
</style>
