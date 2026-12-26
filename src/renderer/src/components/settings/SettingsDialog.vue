<script setup lang="ts">
import {
  Bot,
  FolderOpen,
  Keyboard,
  Lock,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Settings2,
  Sun,
  SquareTerminal,
  X
} from '@lucide/vue'
import { computed, onMounted, ref } from 'vue'
import {
  ANSI_KEYS,
  FONT_SIZE,
  FONT_SUGGESTIONS,
  LETTER_SPACING,
  LINE_HEIGHT,
  TERMINAL_SCHEMES,
  UI_FONT_SIZE,
  findScheme,
  fontStack,
  type AppearanceSettings,
  type CursorStyle,
  type TerminalColors,
  type UiTheme
} from '../../lib/appearance'
import { updateLabel } from '@shared/updates'
import { installedFonts } from '../../terminal/fonts'
import { useSettingsStore, type SettingsSection } from '../../stores/settings'
import { useAiStore } from '../../stores/ai'
import { useSecurityStore } from '../../stores/security'
import { useUpdateStore } from '../../stores/updates'
import { useAppStore } from '../../stores/app'
import { useLoggingStore } from '../../stores/logging'

const emit = defineEmits<{ shortcuts: [] }>()

const settings = useSettingsStore()
const ai = useAiStore()
const security = useSecurityStore()
const updates = useUpdateStore()
const app = useAppStore()
const logging = useLoggingStore()

const a = computed(() => settings.appearance)
const set = <K extends keyof AppearanceSettings>(key: K, value: AppearanceSettings[K]): void =>
  settings.update({ [key]: value } as Partial<AppearanceSettings>)

const sections: { id: SettingsSection; label: string; icon: typeof Palette }[] = [
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'terminal', label: 'Terminal', icon: SquareTerminal },
  { id: 'logs', label: 'Session logs', icon: ScrollText },
  { id: 'more', label: 'More settings', icon: Settings2 }
]

const uiThemes: { id: UiTheme; label: string; hint: string; icon: typeof Sun }[] = [
  { id: 'system', label: 'System', hint: 'Follows your OS light/dark setting', icon: Monitor },
  { id: 'dark', label: 'Dark', hint: 'ShellCraft dark', icon: Moon },
  { id: 'light', label: 'Light', hint: 'ShellCraft light', icon: Sun },
  {
    id: 'terminal',
    label: 'Match terminal',
    hint: 'Paints the app with the terminal colour scheme',
    icon: Palette
  }
]

const cursors: { id: CursorStyle; label: string }[] = [
  { id: 'bar', label: 'Bar' },
  { id: 'block', label: 'Block' },
  { id: 'underline', label: 'Underline' }
]

const colorLabels: Record<keyof TerminalColors, string> = {
  background: 'Background',
  foreground: 'Text',
  cursor: 'Cursor',
  cursorAccent: 'Text under cursor',
  selectionBackground: 'Selection',
  black: 'Black',
  red: 'Red',
  green: 'Green',
  yellow: 'Yellow',
  blue: 'Blue',
  magenta: 'Magenta',
  cyan: 'Cyan',
  white: 'White',
  brightBlack: 'Bright black',
  brightRed: 'Bright red',
  brightGreen: 'Bright green',
  brightYellow: 'Bright yellow',
  brightBlue: 'Bright blue',
  brightMagenta: 'Bright magenta',
  brightCyan: 'Bright cyan',
  brightWhite: 'Bright white'
}
const baseKeys = [
  'background',
  'foreground',
  'cursor',
  'cursorAccent',
  'selectionBackground'
] as const

const fonts = ref<string[]>([])
onMounted(() => {
  void logging.init()
  fonts.value = installedFonts(FONT_SUGGESTIONS)
  dialog.value?.focus()
})
const dialog = ref<HTMLElement | null>(null)

/** Mini swatch colours for a scheme card. */
function swatch(colors: TerminalColors): string[] {
  return ANSI_KEYS.slice(1, 7).map((k) => colors[k])
}

function pickScheme(id: string): void {
  set('terminalScheme', id)
}

const customBase = ref('')
function startCustomFrom(id: string): void {
  const source = id === 'current' ? settings.scheme : findScheme(id)?.colors
  if (source) settings.update({ customScheme: { ...source }, terminalScheme: 'custom' })
  customBase.value = ''
}
function setCustomColor(key: keyof TerminalColors, value: string): void {
  settings.update({ customScheme: { ...a.value.customScheme, [key]: value } })
}

type Segment = [string, keyof TerminalColors | null]
const prompt: [string, keyof TerminalColors][] = [
  ['user@shellcraft', 'green'],
  [':', 'foreground'],
  ['~/projects', 'blue']
]
const previewLines: Segment[][] = [
  [...prompt, ['$ ls', null]],
  [
    ['src', 'blue'],
    ['  ', null],
    ['link', 'cyan'],
    ['  ', null],
    ['build.sh', 'green'],
    ['  README.md  ', null],
    ['core.dump', 'red']
  ],
  [
    ['warning:', 'yellow'],
    [' 3 files changed, ', null],
    ['0 errors', 'magenta']
  ]
]

const previewStyle = computed(() => ({
  background: settings.scheme.background,
  color: settings.scheme.foreground,
  fontFamily: fontStack(a.value.fontFamily),
  fontSize: `${a.value.fontSize}px`,
  lineHeight: String(a.value.lineHeight),
  letterSpacing: `${a.value.letterSpacing}px`
}))
const cursorClass = computed(() => [
  `preview__cursor--${a.value.cursorStyle}`,
  { 'preview__cursor--blink': a.value.cursorBlink }
])

function openAi(): void {
  settings.open = false
  ai.settingsOpen = true
}
function openSecurity(): void {
  settings.open = false
  security.dialogOpen = true
}
function openShortcuts(): void {
  settings.open = false
  emit('shortcuts')
}

const updateText = computed(() => (updates.status ? updateLabel(updates.status) : ''))

function numberFrom(event: Event): number {
  return Number((event.target as HTMLInputElement).value)
}
</script>

<template>
  <div class="mt-overlay" @mousedown.self="settings.open = false">
    <div
      ref="dialog"
      class="settings"
      role="dialog"
      aria-label="Settings"
      tabindex="-1"
      data-testid="settings-dialog"
      @keydown.esc.stop="settings.open = false"
    >
      <header class="settings__header">
        <h2>Settings</h2>
        <button
          class="mt-icon-btn"
          title="Close (Esc)"
          data-testid="settings-close"
          @click="settings.open = false"
        >
          <X :size="16" />
        </button>
      </header>

      <div class="settings__body">
        <nav class="settings__nav" aria-label="Settings sections">
          <button
            v-for="s in sections"
            :key="s.id"
            class="settings__nav-item"
            :class="{ 'settings__nav-item--on': settings.section === s.id }"
            :data-testid="`settings-section-${s.id}`"
            @click="settings.section = s.id"
          >
            <component :is="s.icon" :size="14" /> {{ s.label }}
          </button>
          <p class="settings__note">Changes apply right away and to every window.</p>
        </nav>

        <!-- ---------------------------------------------------------------- -->
        <section v-if="settings.section === 'appearance'" class="settings__content">
          <h3>App theme</h3>
          <div class="cards cards--themes" role="radiogroup" aria-label="App theme">
            <button
              v-for="t in uiThemes"
              :key="t.id"
              class="card"
              :class="{ 'card--on': a.uiTheme === t.id }"
              role="radio"
              :aria-checked="a.uiTheme === t.id"
              :title="t.hint"
              :data-testid="`ui-theme-${t.id}`"
              @click="set('uiTheme', t.id)"
            >
              <component :is="t.icon" :size="18" />
              <span class="card__label">{{ t.label }}</span>
              <span class="card__hint">{{ t.hint }}</span>
            </button>
          </div>
          <p v-if="a.uiTheme === 'terminal'" class="settings__hint">
            Using colours from <strong>{{ settings.schemeName }}</strong>. Pick a scheme under
            <a href="#" @click.prevent="settings.section = 'terminal'">Terminal</a>.
          </p>

          <h3>Interface text size</h3>
          <div class="slider">
            <input
              type="range"
              :min="UI_FONT_SIZE.min"
              :max="UI_FONT_SIZE.max"
              step="1"
              :value="a.uiFontSize"
              aria-label="Interface text size"
              data-testid="ui-font-size"
              @input="set('uiFontSize', numberFrom($event))"
            />
            <span class="slider__value">{{ a.uiFontSize }}px</span>
            <button
              v-if="a.uiFontSize !== UI_FONT_SIZE.default"
              class="mt-icon-btn"
              title="Reset"
              @click="set('uiFontSize', UI_FONT_SIZE.default)"
            >
              <RotateCcw :size="13" />
            </button>
          </div>
          <p class="settings__hint">
            Scales the sidebar, tab bars, side panels, status bar and dialogs. The terminal text
            size is under Terminal.
          </p>

          <div class="settings__footer">
            <button class="mt-btn" data-testid="settings-reset" @click="settings.reset()">
              <RotateCcw :size="13" class="inline-icon" /> Reset all appearance settings
            </button>
          </div>
        </section>

        <!-- ---------------------------------------------------------------- -->
        <section v-else-if="settings.section === 'terminal'" class="settings__content">
          <div class="preview" :style="previewStyle" data-testid="terminal-preview">
            <div v-for="(line, i) in previewLines" :key="i">
              <span
                v-for="(seg, j) in line"
                :key="j"
                :style="seg[1] ? { color: settings.scheme[seg[1]] } : undefined"
                >{{ seg[0] }}</span
              >
            </div>
            <div class="preview__palette">
              <span
                v-for="k in ANSI_KEYS"
                :key="k"
                class="preview__chip"
                :style="{ background: settings.scheme[k] }"
              />
            </div>
            <div>
              <span
                v-for="(seg, j) in prompt"
                :key="j"
                :style="{ color: settings.scheme[seg[1]] }"
                >{{ seg[0] }}</span>$
              <span :style="{ background: settings.scheme.selectionBackground }">selected</span
              >{{ ' '
              }}<span
                class="preview__cursor"
                :class="cursorClass"
                :style="{ '--cursor': settings.scheme.cursor }"
                >&#8203;</span
              >
            </div>
          </div>

          <h3>Colour scheme</h3>
          <div class="cards cards--schemes" role="radiogroup" aria-label="Terminal colour scheme">
            <button
              class="scheme"
              :class="{ 'scheme--on': a.terminalScheme === 'auto' }"
              role="radio"
              :aria-checked="a.terminalScheme === 'auto'"
              data-testid="scheme-auto"
              title="ShellCraft Dark or Light, following the app theme"
              @click="pickScheme('auto')"
            >
              <span class="scheme__split">
                <span style="background: #1b1d23" /><span style="background: #fbfbfc" />
              </span>
              <span class="scheme__name">Match app</span>
            </button>
            <button
              v-for="s in TERMINAL_SCHEMES"
              :key="s.id"
              class="scheme"
              :class="{ 'scheme--on': a.terminalScheme === s.id }"
              role="radio"
              :aria-checked="a.terminalScheme === s.id"
              :data-testid="`scheme-${s.id}`"
              @click="pickScheme(s.id)"
            >
              <span
                class="scheme__sample"
                :style="{ background: s.colors.background, color: s.colors.foreground }"
              >
                <span>$ ls</span>
                <span class="scheme__dots">
                  <span
                    v-for="(c, i) in swatch(s.colors)"
                    :key="i"
                    class="scheme__dot"
                    :style="{ background: c }"
                  />
                </span>
              </span>
              <span class="scheme__name">{{ s.name }}</span>
            </button>
            <button
              class="scheme"
              :class="{ 'scheme--on': a.terminalScheme === 'custom' }"
              role="radio"
              :aria-checked="a.terminalScheme === 'custom'"
              data-testid="scheme-custom"
              @click="pickScheme('custom')"
            >
              <span
                class="scheme__sample"
                :style="{
                  background: a.customScheme.background,
                  color: a.customScheme.foreground
                }"
              >
                <span>$ ls</span>
                <span class="scheme__dots">
                  <span
                    v-for="(c, i) in swatch(a.customScheme)"
                    :key="i"
                    class="scheme__dot"
                    :style="{ background: c }"
                  />
                </span>
              </span>
              <span class="scheme__name">Custom</span>
            </button>
          </div>

          <div v-if="a.terminalScheme === 'custom'" class="custom" data-testid="custom-scheme">
            <div class="custom__head">
              <h4>Custom colours</h4>
              <select
                v-model="customBase"
                class="mt-select custom__base"
                data-testid="custom-start-from"
                @change="startCustomFrom(customBase)"
              >
                <option value="" disabled>Start from a scheme…</option>
                <option v-for="s in TERMINAL_SCHEMES" :key="s.id" :value="s.id">
                  {{ s.name }}
                </option>
              </select>
            </div>
            <div class="custom__grid custom__grid--base">
              <label v-for="k in baseKeys" :key="k" class="color">
                <input
                  type="color"
                  :value="a.customScheme[k]"
                  :data-testid="`custom-${k}`"
                  @input="setCustomColor(k, ($event.target as HTMLInputElement).value)"
                />
                {{ colorLabels[k] }}
              </label>
            </div>
            <div class="custom__grid">
              <label v-for="k in ANSI_KEYS" :key="k" class="color">
                <input
                  type="color"
                  :value="a.customScheme[k]"
                  :data-testid="`custom-${k}`"
                  @input="setCustomColor(k, ($event.target as HTMLInputElement).value)"
                />
                {{ colorLabels[k] }}
              </label>
            </div>
          </div>

          <h3>Font</h3>
          <div class="grid">
            <label class="mt-field grid__wide">
              Font family
              <input
                class="mt-input"
                list="settings-fonts"
                :value="a.fontFamily"
                placeholder="Default (Cascadia Mono, Consolas, DejaVu Sans Mono…)"
                spellcheck="false"
                data-testid="font-family"
                @change="set('fontFamily', ($event.target as HTMLInputElement).value)"
              />
              <datalist id="settings-fonts">
                <option v-for="f in fonts" :key="f" :value="f" />
              </datalist>
              <span class="settings__hint settings__hint--tight">
                Any installed font. Suggestions list monospace fonts found on this computer.
              </span>
            </label>
            <label class="mt-field">
              Size
              <div class="slider">
                <input
                  type="range"
                  :min="FONT_SIZE.min"
                  :max="FONT_SIZE.max"
                  step="1"
                  :value="a.fontSize"
                  aria-label="Terminal font size"
                  data-testid="font-size"
                  @input="set('fontSize', numberFrom($event))"
                />
                <span class="slider__value">{{ a.fontSize }}px</span>
              </div>
            </label>
            <label class="mt-field">
              Line height
              <div class="slider">
                <input
                  type="range"
                  :min="LINE_HEIGHT.min"
                  :max="LINE_HEIGHT.max"
                  step="0.05"
                  :value="a.lineHeight"
                  aria-label="Line height"
                  data-testid="line-height"
                  @input="set('lineHeight', numberFrom($event))"
                />
                <span class="slider__value">{{ a.lineHeight.toFixed(2) }}</span>
              </div>
            </label>
            <label class="mt-field">
              Letter spacing
              <div class="slider">
                <input
                  type="range"
                  :min="LETTER_SPACING.min"
                  :max="LETTER_SPACING.max"
                  step="1"
                  :value="a.letterSpacing"
                  aria-label="Letter spacing"
                  data-testid="letter-spacing"
                  @input="set('letterSpacing', numberFrom($event))"
                />
                <span class="slider__value">{{ a.letterSpacing }}px</span>
              </div>
            </label>
          </div>

          <h3>Cursor</h3>
          <div class="cursor-row">
            <div class="segmented" role="radiogroup" aria-label="Cursor style">
              <button
                v-for="c in cursors"
                :key="c.id"
                class="segmented__item"
                :class="{ 'segmented__item--on': a.cursorStyle === c.id }"
                role="radio"
                :aria-checked="a.cursorStyle === c.id"
                :data-testid="`cursor-${c.id}`"
                @click="set('cursorStyle', c.id)"
              >
                <span class="cursor-icon" :class="`cursor-icon--${c.id}`" />
                {{ c.label }}
              </button>
            </div>
            <label class="check">
              <input
                type="checkbox"
                :checked="a.cursorBlink"
                data-testid="cursor-blink"
                @change="set('cursorBlink', ($event.target as HTMLInputElement).checked)"
              />
              Blinking cursor
            </label>
          </div>

          <div class="settings__footer">
            <button class="mt-btn" @click="settings.reset()">
              <RotateCcw :size="13" class="inline-icon" /> Reset all appearance settings
            </button>
          </div>
        </section>

        <!-- ---------------------------------------------------------------- -->
        <section v-else-if="settings.section === 'logs'" class="settings__content">
          <p class="settings__hint settings__hint--tight">
            Record what a terminal shows to a file. Start or stop it for the current tab with
            Ctrl+Shift+G or the Log button in the status bar; tabs being logged show REC.
          </p>

          <h3>When to log</h3>
          <label class="check">
            <input
              type="checkbox"
              :checked="logging.settings.autoStart"
              data-testid="log-auto-start"
              @change="
                logging.updateSettings({ autoStart: ($event.target as HTMLInputElement).checked })
              "
            />
            Log every new terminal automatically (local shells and SSH)
          </label>

          <h3>Folder</h3>
          <div class="log-folder">
            <code class="log-folder__path" data-testid="log-directory">{{
              logging.resolvedDirectory
            }}</code>
            <button class="mt-btn" data-testid="log-choose-dir" @click="logging.chooseDirectory()">
              Choose…
            </button>
            <button
              v-if="logging.settings.directory"
              class="mt-btn"
              data-testid="log-default-dir"
              @click="logging.updateSettings({ directory: '' })"
            >
              Use default
            </button>
            <button class="mt-btn" title="Open the logs folder" @click="logging.reveal()">
              <FolderOpen :size="13" class="inline-icon" /> Open
            </button>
          </div>
          <p class="settings__hint">
            Files are named after the tab and the time logging started, for example
            <code>PowerShell_2026-12-15_17-53-51.log</code>. Changes apply to logs started after.
          </p>

          <h3>Format</h3>
          <div class="segmented" role="radiogroup" aria-label="Log format">
            <button
              class="segmented__item"
              :class="{ 'segmented__item--on': logging.settings.format === 'text' }"
              role="radio"
              :aria-checked="logging.settings.format === 'text'"
              data-testid="log-format-text"
              @click="logging.updateSettings({ format: 'text' })"
            >
              Plain text
            </button>
            <button
              class="segmented__item"
              :class="{ 'segmented__item--on': logging.settings.format === 'raw' }"
              role="radio"
              :aria-checked="logging.settings.format === 'raw'"
              data-testid="log-format-raw"
              @click="logging.updateSettings({ format: 'raw' })"
            >
              Raw (with colours)
            </button>
          </div>
          <p class="settings__hint">
            {{
              logging.settings.format === 'text'
                ? 'Colours and control codes removed; reads in any editor.'
                : 'Exactly what the shell sent. Replay it in a terminal with cat (or type on Windows).'
            }}
          </p>
          <label class="check" :class="{ 'check--off': logging.settings.format === 'raw' }">
            <input
              type="checkbox"
              :checked="logging.settings.timestamps"
              :disabled="logging.settings.format === 'raw'"
              data-testid="log-timestamps"
              @change="
                logging.updateSettings({ timestamps: ($event.target as HTMLInputElement).checked })
              "
            />
            Start each line with the time (plain text only)
          </label>
          <p v-if="logging.message" class="settings__hint" role="status">{{ logging.message }}</p>
        </section>

        <!-- ---------------------------------------------------------------- -->
        <section v-else class="settings__content">
          <div class="link-row">
            <Bot :size="18" />
            <div class="link-row__text">
              <strong>AI assistant</strong>
              <span>Agents (Claude Code, Codex, Gemini, Ollama…), approvals and MCP access.</span>
            </div>
            <button class="mt-btn" data-testid="settings-open-ai" @click="openAi">Open</button>
          </div>
          <div class="link-row">
            <Lock :size="18" />
            <div class="link-row__text">
              <strong>Master password</strong>
              <span>
                {{
                  security.status?.state === 'none'
                    ? 'Not set: the library file is not encrypted.'
                    : 'Set: the library is encrypted. Auto-lock and remember options.'
                }}
              </span>
            </div>
            <button class="mt-btn" data-testid="settings-open-security" @click="openSecurity">
              Open
            </button>
          </div>
          <div class="link-row">
            <RefreshCw :size="18" />
            <div class="link-row__text">
              <strong>Updates</strong>
              <span>
                ShellCraft {{ app.info?.version
                }}<template v-if="updateText"> · {{ updateText }}</template>
              </span>
            </div>
            <button
              class="mt-btn"
              :disabled="
                updates.status?.state === 'checking' || updates.status?.state === 'disabled'
              "
              data-testid="settings-check-updates"
              @click="updates.check()"
            >
              Check now
            </button>
          </div>
          <div class="link-row">
            <Keyboard :size="18" />
            <div class="link-row__text">
              <strong>Keyboard shortcuts</strong>
              <span>Ctrl+, opens these settings.</span>
            </div>
            <button class="mt-btn" @click="openShortcuts">Show</button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings {
  zoom: var(--ui-scale);
  display: flex;
  flex-direction: column;
  width: min(880px, calc((100vw - 48px) / var(--ui-scale)));
  height: min(640px, calc((100vh - 48px) / var(--ui-scale)));
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-sidebar);
  box-shadow: 0 16px 48px rgb(0 0 0 / 35%);
  outline: none;
  user-select: text;
}
.settings__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
}
.settings__header h2 {
  margin: 0;
  font-size: 15px;
}
.settings__body {
  display: flex;
  flex: 1;
  min-height: 0;
}
.settings__nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 180px;
  padding: 10px 8px;
  border-right: 1px solid var(--border);
}
.settings__nav-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  text-align: left;
  cursor: pointer;
}
.settings__nav-item:hover {
  background: var(--hover);
  color: var(--text);
}
.settings__nav-item--on {
  background: var(--accent-soft);
  color: var(--text);
}
.settings__note {
  margin: auto 4px 4px;
  color: var(--text-muted);
  font-size: 11px;
}
.settings__content {
  flex: 1;
  padding: 4px 20px 16px;
  overflow-y: auto;
}
.settings__content h3 {
  margin: 18px 0 8px;
  font-size: 13px;
}
.settings__content h4 {
  margin: 0;
  font-size: 12px;
}
.settings__hint {
  margin: 6px 0 0;
  color: var(--text-muted);
  font-size: 12px;
}
.settings__hint--tight {
  margin: 0;
  font-size: 11px;
}
.settings__hint a {
  color: var(--accent);
}
.settings__footer {
  display: flex;
  justify-content: flex-end;
  margin-top: 24px;
}

.cards {
  display: grid;
  gap: 8px;
}
.cards--themes {
  grid-template-columns: repeat(4, 1fr);
}
.cards--schemes {
  grid-template-columns: repeat(auto-fill, minmax(118px, 1fr));
}
.card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  text-align: left;
  cursor: pointer;
}
.card:hover,
.scheme:hover {
  border-color: var(--text-muted);
}
.card--on,
.card--on:hover,
.scheme--on,
.scheme--on:hover {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}
.card__label {
  font-weight: 600;
}
.card__hint {
  color: var(--text-muted);
  font-size: 11px;
}

.scheme {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  cursor: pointer;
}
.scheme__sample,
.scheme__split {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  height: 44px;
  padding: 6px;
  border-radius: 4px;
  font-family: var(--font-mono);
  font-size: 11px;
  text-align: left;
}
.scheme__split {
  flex-direction: row;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--border);
}
.scheme__split span {
  flex: 1;
}
.scheme__dots {
  display: flex;
  gap: 3px;
}
.scheme__dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
}
.scheme__name {
  font-size: 12px;
  text-align: left;
}

.preview {
  position: sticky;
  top: 0;
  z-index: 1;
  margin: 12px 0 0;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  /* Hides the cards scrolling underneath while the preview is stuck. */
  box-shadow: 0 -12px 0 var(--bg-sidebar);
  white-space: pre;
  overflow: hidden;
  user-select: none;
}
.preview__palette {
  display: flex;
  white-space: normal;
  gap: 4px;
  margin: 4px 0;
}
.preview__chip {
  width: 16px;
  height: 10px;
  border-radius: 2px;
}
.preview__cursor {
  display: inline-block;
  width: 0.6em;
}
.preview__cursor--block {
  background: var(--cursor);
}
.preview__cursor--bar {
  box-shadow: inset 2px 0 0 var(--cursor);
}
.preview__cursor--underline {
  box-shadow: inset 0 -2px 0 var(--cursor);
}
.preview__cursor--blink {
  animation: blink 1s steps(1) infinite;
}
@keyframes blink {
  50% {
    opacity: 0;
  }
}

.custom {
  margin-top: 10px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
}
.custom__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}
.custom__base {
  width: auto;
}
.custom__grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px 12px;
}
.custom__grid--base {
  grid-template-columns: repeat(3, 1fr);
  margin-bottom: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}
.color {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.color input {
  width: 26px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: none;
  cursor: pointer;
}

.grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px 16px;
}
.grid__wide {
  grid-column: 1 / -1;
}
.slider {
  display: flex;
  align-items: center;
  gap: 8px;
}
.slider input[type='range'] {
  flex: 1;
  min-width: 0;
  accent-color: var(--accent);
}
.slider__value {
  min-width: 40px;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

.cursor-row {
  display: flex;
  align-items: center;
  gap: 20px;
}
.segmented {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow: hidden;
}
.segmented__item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: none;
  border-right: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  cursor: pointer;
}
.segmented__item:last-child {
  border-right: none;
}
.segmented__item--on {
  background: var(--accent-soft);
  color: var(--accent);
}
.cursor-icon {
  display: inline-block;
  width: 8px;
  height: 14px;
}
.cursor-icon--block {
  background: currentColor;
}
.cursor-icon--bar {
  box-shadow: inset 2px 0 0 currentColor;
}
.cursor-icon--underline {
  box-shadow: inset 0 -2px 0 currentColor;
}
.check {
  display: flex;
  align-items: center;
  gap: 6px;
}
.check input {
  accent-color: var(--accent);
}

.check--off {
  opacity: 0.6;
}
.log-folder {
  display: flex;
  align-items: center;
  gap: 6px;
}
.log-folder__path {
  flex: 1;
  min-width: 0;
  padding: 5px 8px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.link-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
}
.link-row__text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}
.link-row__text span {
  color: var(--text-muted);
  font-size: 12px;
}
</style>
