<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { AUTO_LOCK_CHOICES } from '@shared/security'
import { useSecurityStore } from '../../stores/security'

const MIN_LENGTH = 8

const security = useSecurityStore()
const status = computed(() => security.status)
type Mode = 'overview' | 'change' | 'remove'
const mode = ref<Mode>('overview')

const current = ref('')
const next = ref('')
const confirm = ref('')
const remember = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const busy = ref(false)
const first = ref<HTMLInputElement | null>(null)

const mismatch = computed(() => !!confirm.value && next.value !== confirm.value)
const tooShort = computed(() => !!next.value && next.value.length < MIN_LENGTH)
const canSetNew = computed(
  () => next.value.length >= MIN_LENGTH && next.value === confirm.value && !busy.value
)

function reset(to: Mode): void {
  mode.value = to
  current.value = next.value = confirm.value = ''
  error.value = null
  requestAnimationFrame(() => first.value?.focus())
}

async function run(task: () => Promise<string | null>, done: string): Promise<void> {
  busy.value = true
  error.value = await task()
  busy.value = false
  if (!error.value) {
    notice.value = done
    reset('overview')
  }
}

const enable = () =>
  run(
    () => security.enable(next.value, remember.value),
    'Master password set. Your library is encrypted.'
  )
const change = () =>
  run(() => security.change(current.value, next.value), 'Master password changed.')

async function remove(): Promise<void> {
  busy.value = true
  const { error: failed, droppedSecrets } = await security.disable(current.value)
  busy.value = false
  error.value = failed
  if (failed) return
  notice.value =
    droppedSecrets > 0
      ? `Master password removed. ${droppedSecrets} saved password(s) were forgotten because this system has no keyring.`
      : 'Master password removed. The library is no longer encrypted.'
  reset('overview')
}

async function toggleRemember(event: Event): Promise<void> {
  error.value = await security.setRemember((event.target as HTMLInputElement).checked)
}

async function setAutoLock(event: Event): Promise<void> {
  if (!status.value) return
  error.value = await security.updateSettings({
    autoLockMinutes: Number((event.target as HTMLSelectElement).value),
    lockOnSleep: status.value.lockOnSleep
  })
}

async function setLockOnSleep(event: Event): Promise<void> {
  if (!status.value) return
  error.value = await security.updateSettings({
    autoLockMinutes: status.value.autoLockMinutes,
    lockOnSleep: (event.target as HTMLInputElement).checked
  })
}

async function lockNow(): Promise<void> {
  security.dialogOpen = false
  await security.lock()
}

const autoLockLabel = (minutes: number) =>
  minutes === 0
    ? 'Never'
    : minutes < 60
      ? `After ${minutes} minutes`
      : `After ${minutes / 60} hour${minutes > 60 ? 's' : ''}`

onMounted(() => first.value?.focus())
</script>

<template>
  <div class="mt-overlay" @mousedown.self="security.dialogOpen = false">
    <div
      class="mt-dialog security"
      role="dialog"
      aria-label="Master password"
      data-testid="security-dialog"
      @keydown.esc.stop="security.dialogOpen = false"
    >
      <h2>Master password</h2>
      <p v-if="notice" class="security__notice" data-testid="security-notice">{{ notice }}</p>

      <!-- No password yet: set one. -->
      <form v-if="status?.state === 'none'" class="security__form" @submit.prevent="enable">
        <p class="security__text">
          A master password encrypts the whole library (commands, scripts, servers and saved
          passwords) on disk. You'll enter it when ShellCraft starts, or let this device remember
          it. <strong>If you forget it, the library can't be recovered</strong>, so keep an export.
        </p>
        <label class="mt-field">
          New master password
          <input
            ref="first"
            v-model="next"
            class="mt-input"
            type="password"
            autocomplete="new-password"
            data-testid="security-new"
          />
        </label>
        <label class="mt-field">
          Repeat it
          <input
            v-model="confirm"
            class="mt-input"
            type="password"
            autocomplete="new-password"
            data-testid="security-confirm"
          />
        </label>
        <p v-if="tooShort" class="security__hint">Use at least {{ MIN_LENGTH }} characters.</p>
        <p v-else-if="mismatch" class="security__hint">The passwords don't match.</p>
        <label v-if="status.canRemember" class="security__check">
          <input v-model="remember" type="checkbox" data-testid="security-remember-new" />
          Remember on this device (unlocks automatically with your OS account)
        </label>
        <p v-if="error" class="mt-error" data-testid="security-error">{{ error }}</p>
        <div class="mt-actions">
          <button type="button" class="mt-btn" @click="security.dialogOpen = false">Cancel</button>
          <button
            type="submit"
            class="mt-btn mt-btn--primary"
            :disabled="!canSetNew"
            data-testid="security-enable"
          >
            {{ busy ? 'Encrypting…' : 'Set password and encrypt' }}
          </button>
        </div>
      </form>

      <!-- Password set: settings. -->
      <template v-else-if="status?.state === 'unlocked' && mode === 'overview'">
        <p class="security__text">Your library is encrypted with your master password.</p>
        <label class="mt-field">
          Lock automatically when the computer is idle
          <select
            class="mt-select"
            :value="status.autoLockMinutes"
            data-testid="security-autolock"
            @change="setAutoLock"
          >
            <option v-for="m in AUTO_LOCK_CHOICES" :key="m" :value="m">
              {{ autoLockLabel(m) }}
            </option>
          </select>
        </label>
        <label class="security__check">
          <input
            type="checkbox"
            :checked="status.lockOnSleep"
            data-testid="security-lock-on-sleep"
            @change="setLockOnSleep"
          />
          Lock when the computer sleeps or the screen locks
        </label>
        <label class="security__check" :class="{ 'security__check--off': !status.canRemember }">
          <input
            type="checkbox"
            :checked="status.remembered"
            :disabled="!status.canRemember"
            data-testid="security-remember"
            @change="toggleRemember"
          />
          Remember on this device
          <span v-if="!status.canRemember">(no OS keyring available)</span>
        </label>
        <p v-if="error" class="mt-error" data-testid="security-error">{{ error }}</p>
        <div class="security__buttons">
          <button
            type="button"
            class="mt-btn"
            data-testid="security-change-open"
            @click="reset('change')"
          >
            Change password…
          </button>
          <button
            type="button"
            class="mt-btn"
            data-testid="security-remove-open"
            @click="reset('remove')"
          >
            Remove password…
          </button>
          <span class="security__spacer" />
          <button
            type="button"
            class="mt-btn mt-btn--primary"
            data-testid="security-lock-now"
            @click="lockNow"
          >
            Lock now
          </button>
        </div>
      </template>

      <form
        v-else-if="status?.state === 'unlocked' && mode === 'change'"
        class="security__form"
        @submit.prevent="change"
      >
        <label class="mt-field">
          Current master password
          <input
            ref="first"
            v-model="current"
            class="mt-input"
            type="password"
            autocomplete="current-password"
            data-testid="security-current"
          />
        </label>
        <label class="mt-field">
          New master password
          <input
            v-model="next"
            class="mt-input"
            type="password"
            autocomplete="new-password"
            data-testid="security-new"
          />
        </label>
        <label class="mt-field">
          Repeat the new password
          <input
            v-model="confirm"
            class="mt-input"
            type="password"
            autocomplete="new-password"
            data-testid="security-confirm"
          />
        </label>
        <p v-if="tooShort" class="security__hint">Use at least {{ MIN_LENGTH }} characters.</p>
        <p v-else-if="mismatch" class="security__hint">The passwords don't match.</p>
        <p v-if="error" class="mt-error" data-testid="security-error">{{ error }}</p>
        <div class="mt-actions">
          <button type="button" class="mt-btn" @click="reset('overview')">Back</button>
          <button
            type="submit"
            class="mt-btn mt-btn--primary"
            :disabled="!current || !canSetNew"
            data-testid="security-change"
          >
            Change password
          </button>
        </div>
      </form>

      <form
        v-else-if="status?.state === 'unlocked' && mode === 'remove'"
        class="security__form"
        @submit.prevent="remove"
      >
        <p class="security__text">
          Removing the master password decrypts the library file, so anyone with access to your OS
          account can read it. Saved server passwords move back to the OS keyring
          {{
            status.canRemember ? '' : '(there is none on this system, so they will be forgotten)'
          }}.
        </p>
        <label class="mt-field">
          Current master password
          <input
            ref="first"
            v-model="current"
            class="mt-input"
            type="password"
            autocomplete="current-password"
            data-testid="security-current"
          />
        </label>
        <p v-if="error" class="mt-error" data-testid="security-error">{{ error }}</p>
        <div class="mt-actions">
          <button type="button" class="mt-btn" @click="reset('overview')">Back</button>
          <button
            type="submit"
            class="mt-btn mt-btn--danger"
            :disabled="!current || busy"
            data-testid="security-remove"
          >
            Remove password
          </button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.security {
  width: min(460px, calc((100vw - 48px) / var(--ui-scale)));
}
.security__form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.security__text,
.security__hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-muted);
}
.security__hint {
  color: var(--warn);
}
.security__notice {
  margin: 0;
  padding: 6px 10px;
  border-radius: 5px;
  background: var(--accent-soft);
  font-size: 12px;
}
.security__check {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 12px;
  color: var(--text-muted);
}
.security__check--off {
  opacity: 0.6;
}
.security__buttons {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.security__spacer {
  flex: 1;
}
</style>
