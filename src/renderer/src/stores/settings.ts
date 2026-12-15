import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import {
  APPEARANCE_KEY,
  FONT_SIZE,
  UI_FONT_SIZE,
  UI_VAR_NAMES,
  defaultAppearance,
  findScheme,
  loadAppearance,
  normalizeAppearance,
  resolveScheme,
  resolveUiMode,
  saveAppearance,
  terminalOptions,
  uiVarsFromScheme,
  type AppearanceSettings
} from '../lib/appearance'
import { toXtermTheme } from '../terminal/themes'
import { useWorkspaceStore } from './workspaces'

export type SettingsSection = 'appearance' | 'terminal' | 'logs' | 'more'

/**
 * Appearance settings: saved in localStorage (shared by every window, which
 * follow each other's changes through the storage event) and applied live to
 * the page and to every xterm instance.
 */
export const useSettingsStore = defineStore('settings', () => {
  const workspaces = useWorkspaceStore()
  const appearance = ref<AppearanceSettings>(loadAppearance(localStorage))
  const open = ref(false)
  const section = ref<SettingsSection>('appearance')

  const media = window.matchMedia('(prefers-color-scheme: dark)')
  const systemDark = ref(media.matches)
  media.addEventListener('change', (e) => (systemDark.value = e.matches))

  const uiMode = computed(() => resolveUiMode(appearance.value, systemDark.value))
  const scheme = computed(() => resolveScheme(appearance.value, uiMode.value))
  const schemeName = computed(() => {
    const id = appearance.value.terminalScheme
    if (id === 'custom') return 'Custom'
    if (id === 'auto') return `Match app (${uiMode.value === 'light' ? 'light' : 'dark'})`
    return findScheme(id)?.name ?? id
  })

  function update(patch: Partial<AppearanceSettings>): void {
    appearance.value = normalizeAppearance({ ...appearance.value, ...patch })
  }

  function reset(): void {
    appearance.value = defaultAppearance()
  }

  /** Ctrl+= / Ctrl+- / Ctrl+0. */
  function zoom(delta: 1 | -1 | 0): void {
    update({ fontSize: delta === 0 ? FONT_SIZE.default : appearance.value.fontSize + delta })
  }

  function openSettings(where: SettingsSection = 'appearance'): void {
    section.value = where
    open.value = true
  }

  watch(appearance, (value) => saveAppearance(localStorage, value), { deep: true })

  // Another window changed the settings.
  window.addEventListener('storage', (event) => {
    if (event.key === APPEARANCE_KEY) appearance.value = loadAppearance(localStorage)
  })

  // ---- apply ------------------------------------------------------------------

  const root = document.documentElement
  watch(
    [uiMode, scheme, () => appearance.value.uiTheme, () => appearance.value.uiFontSize],
    ([mode, colors, uiTheme, uiFontSize]) => {
      root.dataset['theme'] = mode
      if (uiTheme === 'terminal') {
        for (const [name, value] of Object.entries(uiVarsFromScheme(colors))) {
          root.style.setProperty(name, value)
        }
      } else {
        for (const name of UI_VAR_NAMES) root.style.removeProperty(name)
      }
      root.style.setProperty('--ui-scale', String(uiFontSize / UI_FONT_SIZE.default))
      workspaces.registry.setTheme(toXtermTheme(colors))
    },
    { immediate: true }
  )

  const options = computed(() => terminalOptions(appearance.value))
  watch(options, (next) => workspaces.registry.setOptions(next), { immediate: true })

  return {
    appearance,
    open,
    section,
    systemDark,
    uiMode,
    scheme,
    schemeName,
    update,
    reset,
    zoom,
    openSettings
  }
})
