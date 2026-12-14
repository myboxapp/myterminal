<script setup lang="ts">
import {
  Ban,
  Bot,
  BookmarkPlus,
  Check,
  ChevronRight,
  CircleCheck,
  CircleX,
  LoaderCircle,
  LogIn,
  Pencil,
  Plus,
  RefreshCw,
  SendHorizontal,
  Settings,
  Sparkles,
  Square,
  SquareTerminal,
  Workflow,
  X
} from '@lucide/vue'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useAiStore, type ChatEntry } from '../../stores/ai'
import { useLibraryStore } from '../../stores/library'
import AiMarkdown from './AiMarkdown.vue'

const ai = useAiStore()
const library = useLibraryStore()
const promptsOpen = ref(false)
const promptFilter = ref('')
const promptFilterInput = ref<HTMLInputElement | null>(null)

/** Saved prompts and workflows, favourites and most used first. */
const prompts = computed(() => {
  const words = promptFilter.value.toLowerCase().split(/\s+/).filter(Boolean)
  return library.items
    .filter((i) => i.kind === 'prompt')
    .filter((i) => {
      const hay = `${i.title} ${i.preview}`.toLowerCase()
      return words.every((w) => hay.includes(w))
    })
    .sort(
      (a, b) =>
        Number(b.isFavorite) - Number(a.isFavorite) ||
        b.useCount - a.useCount ||
        a.title.localeCompare(b.title)
    )
})

function togglePrompts(): void {
  promptsOpen.value = !promptsOpen.value
  promptFilter.value = ''
  if (promptsOpen.value) void nextTick(() => promptFilterInput.value?.focus())
}

function runSaved(id: string): void {
  promptsOpen.value = false
  void library.runItem(id)
}

function editSaved(id: string): void {
  promptsOpen.value = false
  void library.editItem(id)
}

function onPromptKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') promptsOpen.value = false
  else if (event.key === 'Enter' && prompts.value[0]) runSaved(prompts.value[0].id)
  else return
  event.preventDefault()
  event.stopPropagation()
}

/** Opens the item editor with the message box text as a new prompt. */
function saveDraftAsPrompt(): void {
  promptsOpen.value = false
  const text = ai.draft.trim()
  const firstLine = text.split(/\r?\n/)[0] ?? ''
  library.newItem({
    kind: 'prompt',
    title: firstLine.slice(0, 60),
    body: text,
    prompt: {
      connectionId: null,
      model: '',
      effort: '',
      newChat: false,
      steps: [{ text, pause: false }]
    }
  })
}

/** Replacement for a saved prompt's missing AI connection. */
const replacement = ref('')
const saveReplacement = ref(true)
watch(
  () => ai.missingConnection,
  (pending) => {
    if (!pending) return
    replacement.value = ''
    saveReplacement.value = !!pending.run.itemId
    scrollDown()
  }
)

async function runWithReplacement(): Promise<void> {
  const pending = ai.missingConnection
  const id = replacement.value
  if (!pending || !id) return
  if (saveReplacement.value && pending.run.itemId) {
    const saved = await library.setPromptConnection(pending.run.itemId, id)
    if (!saved) {
      library.showNotice("Couldn't update the saved prompt, so it runs this time only.")
    }
  }
  await ai.resolveMissingConnection(id)
}

const WORKFLOW_STATUS = {
  running: 'Running',
  paused: 'Waiting for you',
  done: 'Finished',
  stopped: 'Stopped',
  failed: 'Stopped after an error'
}
const list = ref<HTMLElement | null>(null)
const input = ref<HTMLTextAreaElement | null>(null)
const expanded = ref(new Set<string>())

const APPROVAL_LABELS = {
  ask: 'Ask before running',
  auto: 'Run without asking',
  readOnly: 'Read only'
}

function scrollDown(): void {
  void nextTick(() => {
    const el = list.value
    if (el) el.scrollTop = el.scrollHeight
  })
}
watch(() => [ai.entries.length, ai.entries[ai.entries.length - 1]] as const, scrollDown, {
  deep: true
})

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    void ai.send()
  }
}

function toggle(id: string): void {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}

type ToolEntry = Extract<ChatEntry, { kind: 'tool' }>
function quiet(entry: ToolEntry): boolean {
  return (
    (entry.tool === 'list_terminals' || entry.tool === 'read_terminal') && entry.status !== 'failed'
  )
}

function onConnection(event: Event): void {
  ai.selectConnection((event.target as HTMLSelectElement).value)
}

function onModel(event: Event): void {
  void ai.updateConnection({ model: (event.target as HTMLSelectElement).value })
}

function onEffort(event: Event): void {
  void ai.updateConnection({ effort: (event.target as HTMLSelectElement).value })
}

const EFFORT_NAMES: Record<string, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max'
}
function effortName(effort: string): string {
  return EFFORT_NAMES[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1)
}

const checking = computed(() => !!(ai.connection && ai.inspecting[ai.connection.id]))
const defaultModel = computed(() => {
  const model = ai.models.find((m) => m.isDefault)
  return model ? `${model.name} (default)` : 'Default model'
})
const defaultEffort = computed(() => {
  const effort = ai.selectedModel?.defaultEffort
  return effort ? `${effortName(effort)} thinking (default)` : 'Default thinking'
})
/** One line under the selectors: version and account, or what is wrong. */
const state = computed(() => {
  const info = ai.inspection
  if (!info) return null
  const parts: string[] = []
  if (info.version) parts.push(`v${info.version}`)
  if (info.signedIn && info.account) parts.push(info.account)
  else if (info.signedIn) parts.push('connected')
  return parts.join(' · ')
})

watch(
  () => ai.focusRequest,
  () => void nextTick(() => input.value?.focus())
)

onMounted(() => {
  scrollDown()
  input.value?.focus()
})
</script>

<template>
  <aside class="ai" aria-label="AI assistant" data-testid="ai-panel">
    <header class="head">
      <Bot :size="16" class="logo" />
      <select
        class="mt-select conn"
        :value="ai.connection?.id"
        title="Model connection"
        data-testid="ai-connection"
        @change="onConnection"
      >
        <option v-for="c in ai.connections" :key="c.id" :value="c.id">
          {{ c.name }}{{ ai.isInstalled(c) === false ? ' (not installed)' : '' }}
        </option>
      </select>
      <button
        class="mt-icon-btn"
        :class="{ 'mt-icon-btn--on': promptsOpen }"
        title="Saved prompts and workflows"
        data-testid="ai-prompts"
        @click="togglePrompts"
      >
        <Sparkles :size="14" />
      </button>
      <button class="mt-icon-btn" title="New chat" data-testid="ai-new-chat" @click="ai.newChat()">
        <Plus :size="15" />
      </button>
      <button
        class="mt-icon-btn"
        title="AI settings"
        data-testid="ai-settings"
        @click="ai.settingsOpen = true"
      >
        <Settings :size="14" />
      </button>
      <button class="mt-icon-btn" title="Close (Ctrl+Shift+A)" @click="ai.togglePanel()">
        <X :size="14" />
      </button>
    </header>
    <div v-if="promptsOpen" class="prompts" data-testid="ai-prompt-list">
      <input
        ref="promptFilterInput"
        v-model="promptFilter"
        class="mt-input prompts__filter"
        placeholder="Find a saved prompt..."
        spellcheck="false"
        @keydown="onPromptKey"
      />
      <ul class="prompts__list">
        <li v-for="p in prompts" :key="p.id" class="prompts__item">
          <button
            class="prompts__run"
            :title="p.preview"
            data-testid="ai-prompt-item"
            @click="runSaved(p.id)"
          >
            <Workflow v-if="p.steps > 1" :size="13" class="prompts__icon" />
            <Sparkles v-else :size="13" class="prompts__icon" />
            <span class="ellipsis">{{ p.title }}</span>
            <span v-if="p.steps > 1" class="prompts__steps">{{ p.steps }} steps</span>
          </button>
          <button class="mt-icon-btn" title="Edit" @click="editSaved(p.id)">
            <Pencil :size="12" />
          </button>
        </li>
        <li v-if="!prompts.length" class="prompts__empty">
          {{
            promptFilter
              ? 'No saved prompt matches.'
              : 'No saved prompts yet. Type a message below and press the bookmark button, or add one in the library.'
          }}
        </li>
      </ul>
      <button class="mt-btn prompts__new" @click="saveDraftAsPrompt">
        <Plus :size="12" /> New prompt or workflow
      </button>
    </div>
    <div v-if="ai.connection" class="opts">
      <select
        class="mt-select opt"
        :value="ai.connection.model"
        title="Model"
        data-testid="ai-model"
        @change="onModel"
      >
        <option value="">{{ defaultModel }}</option>
        <option v-for="m in ai.models" :key="m.id" :value="m.id" :title="m.description ?? m.id">
          {{ m.name }}
        </option>
      </select>
      <select
        class="mt-select opt"
        :value="ai.connection.effort"
        :disabled="!ai.efforts.length"
        :title="
          ai.efforts.length ? 'Thinking level' : 'This model has no thinking levels to choose'
        "
        data-testid="ai-effort"
        @change="onEffort"
      >
        <option value="">{{ defaultEffort }}</option>
        <option v-for="e in ai.efforts" :key="e" :value="e">{{ effortName(e) }}</option>
      </select>
      <button
        class="mt-icon-btn"
        title="Check connection and reload models"
        data-testid="ai-recheck"
        :disabled="checking"
        @click="ai.inspect(ai.connection.id, true)"
      >
        <RefreshCw :size="13" :class="{ spin: checking }" />
      </button>
    </div>
    <div
      v-if="ai.inspection?.error"
      class="state state--error"
      role="status"
      data-testid="ai-state"
    >
      <span>{{ ai.inspection.error }}</span>
      <button
        v-if="ai.inspection.signedIn === false && ai.inspection.loginCommand"
        class="mt-btn signin"
        data-testid="ai-sign-in"
        @click="ai.signIn()"
      >
        <LogIn :size="12" /> Sign in
      </button>
    </div>
    <div v-else-if="checking && !ai.inspection" class="state">
      Checking {{ ai.connection?.name }}…
    </div>
    <div v-else-if="state" class="state" data-testid="ai-state">{{ state }}</div>

    <div ref="list" class="log" data-testid="ai-log">
      <div v-if="!ai.entries.length" class="empty">
        <p>
          Ask about or work in your terminals. {{ ai.connection?.name ?? 'The AI' }} can read them
          and run commands in local and SSH tabs.
        </p>
        <p class="muted">
          {{ APPROVAL_LABELS[ai.approval] }}.
          <a href="#" @click.prevent="ai.settingsOpen = true">Change</a>
        </p>
        <p v-if="ai.connection && ai.isInstalled(ai.connection) === false" class="warn">
          {{ ai.connection.name }} was not found on this computer. Install it or set its path in
          <a href="#" @click.prevent="ai.settingsOpen = true">AI settings</a>.
        </p>
      </div>

      <template v-for="entry in ai.entries" :key="entry.id">
        <div v-if="entry.kind === 'user'" class="msg msg--user">{{ entry.text }}</div>
        <div v-else-if="entry.kind === 'assistant'" class="msg msg--ai">
          <AiMarkdown :text="entry.text" @insert="ai.insertIntoTerminal" />
        </div>
        <div v-else-if="entry.kind === 'error'" class="msg msg--error" role="alert">
          {{ entry.text }}
        </div>
        <div
          v-else-if="entry.kind === 'workflow'"
          class="flow"
          :data-status="entry.status"
          data-testid="ai-workflow"
        >
          <div class="flow__row">
            <Workflow :size="13" />
            <span class="flow__title ellipsis">{{ entry.title }}</span>
            <span class="flow__state">
              {{ WORKFLOW_STATUS[entry.status] }} · {{ entry.index }}/{{ entry.total }}
            </span>
          </div>
          <template v-if="entry.status === 'paused'">
            <p class="flow__next">Next: {{ entry.next }}</p>
            <div class="approve">
              <button
                class="mt-btn mt-btn--primary"
                data-testid="ai-workflow-continue"
                @click="ai.continueWorkflow(true)"
              >
                Continue
              </button>
              <button
                class="mt-btn"
                data-testid="ai-workflow-stop"
                @click="ai.continueWorkflow(false)"
              >
                Stop workflow
              </button>
            </div>
          </template>
        </div>
        <div v-else-if="entry.kind === 'activity'" class="activity" :data-status="entry.status">
          <LoaderCircle v-if="entry.status === 'running'" :size="12" class="spin" />
          <CircleX v-else-if="entry.status === 'failed'" :size="12" />
          <CircleCheck v-else :size="12" />
          <span class="ellipsis">{{ entry.title }}</span>
        </div>
        <div
          v-else
          class="tool"
          :class="{ 'tool--quiet': quiet(entry), 'tool--ask': entry.status === 'approval' }"
          :data-status="entry.status"
          data-testid="ai-tool"
        >
          <button class="tool__row" @click="toggle(entry.id)">
            <ChevronRight
              :size="12"
              class="chev"
              :class="{ 'chev--open': expanded.has(entry.id) }"
            />
            <SquareTerminal :size="13" />
            <span class="tool__name">{{ ai.actionLabels[entry.tool] }}</span>
            <span v-if="entry.terminal" class="tool__where ellipsis">{{ entry.terminal }}</span>
            <span class="tool__state">
              <LoaderCircle v-if="entry.status === 'running'" :size="12" class="spin" />
              <Check v-else-if="entry.status === 'done'" :size="12" />
              <Ban v-else-if="entry.status === 'denied'" :size="12" />
              <CircleX v-else-if="entry.status === 'failed'" :size="12" />
            </span>
          </button>
          <code
            v-if="
              entry.detail &&
              (entry.tool === 'run_command' ||
                entry.tool === 'send_input' ||
                entry.status === 'approval')
            "
            class="tool__detail"
            >{{ entry.detail }}</code
          >
          <p v-if="entry.external" class="tool__client">Requested by {{ entry.client }}</p>
          <div v-if="entry.status === 'approval'" class="approve">
            <button
              class="mt-btn mt-btn--primary"
              data-testid="ai-approve"
              @click="ai.decide(entry.requestId, true)"
            >
              Run
            </button>
            <button
              class="mt-btn"
              :title="entry.external ? 'Until ShellCraft restarts' : 'For the rest of this chat'"
              data-testid="ai-approve-all"
              @click="ai.decide(entry.requestId, true, true)"
            >
              Always allow
            </button>
            <button class="mt-btn" data-testid="ai-deny" @click="ai.decide(entry.requestId, false)">
              Deny
            </button>
          </div>
          <pre v-if="expanded.has(entry.id) && entry.output" class="tool__output">{{
            entry.output
          }}</pre>
        </div>
      </template>
      <div v-if="ai.busy && ai.entries[ai.entries.length - 1]?.kind === 'user'" class="thinking">
        <LoaderCircle :size="13" class="spin" /> Thinking...
      </div>
    </div>

    <div
      v-if="ai.missingConnection"
      class="missing"
      role="alertdialog"
      aria-labelledby="ai-missing-title"
      data-testid="ai-missing-connection"
    >
      <p id="ai-missing-title" class="missing__title">
        "{{ ai.missingConnection.run.title }}" was saved for an AI connection that no longer exists.
      </p>
      <p class="missing__hint">
        Nothing was sent. Choose which connection may receive it, including any terminal text or
        clipboard content it contains.
      </p>
      <select
        v-model="replacement"
        class="mt-select"
        aria-label="Connection to use"
        data-testid="ai-missing-select"
      >
        <option value="" disabled>Choose a connection…</option>
        <option v-for="c in ai.connections" :key="c.id" :value="c.id">{{ c.name }}</option>
      </select>
      <label v-if="ai.missingConnection.run.itemId" class="missing__save">
        <input v-model="saveReplacement" type="checkbox" data-testid="ai-missing-save" />
        Use this connection for the saved prompt from now on
      </label>
      <div class="approve">
        <button
          class="mt-btn mt-btn--primary"
          :disabled="!replacement"
          data-testid="ai-missing-run"
          @click="runWithReplacement"
        >
          Run
        </button>
        <button
          class="mt-btn"
          data-testid="ai-missing-cancel"
          @click="ai.resolveMissingConnection(null)"
        >
          Cancel
        </button>
      </div>
    </div>
    <p v-if="ai.notice" class="notice" role="status">{{ ai.notice }}</p>
    <form class="composer" @submit.prevent="ai.send()">
      <textarea
        ref="input"
        v-model="ai.draft"
        class="mt-textarea box"
        rows="3"
        :placeholder="`Message ${ai.connection?.name ?? 'the AI'} (Enter to send, Shift+Enter for a new line)`"
        data-testid="ai-input"
        @keydown="onKeydown"
      />
      <button
        type="button"
        class="mt-icon-btn save"
        title="Save this message as a prompt"
        :disabled="!ai.draft.trim()"
        data-testid="ai-save-prompt"
        @click="saveDraftAsPrompt"
      >
        <BookmarkPlus :size="14" />
      </button>
      <button
        v-if="ai.busy"
        type="button"
        class="mt-icon-btn send"
        title="Stop"
        data-testid="ai-stop"
        @click="ai.stop()"
      >
        <Square :size="14" />
      </button>
      <button
        v-else
        type="submit"
        class="mt-icon-btn send"
        title="Send"
        :disabled="!ai.draft.trim() || !ai.connection"
        data-testid="ai-send"
      >
        <SendHorizontal :size="15" />
      </button>
    </form>
  </aside>
</template>

<style scoped>
.ai {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-left: 1px solid var(--border);
  background: var(--bg-sidebar);
  overflow: hidden;
}
.head {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
}
.logo {
  flex: none;
  color: var(--accent);
}
.conn {
  flex: 1;
  min-width: 0;
  padding: 3px 6px;
  font-size: 12px;
}
.opts {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px;
}
.opt {
  flex: 1;
  min-width: 0;
  padding: 2px 6px;
  font-size: 12px;
}
.state {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px 6px;
  border-bottom: 1px solid var(--border);
  font-size: 11px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
.state--error {
  color: var(--warn);
}
.signin {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  font-size: 11px;
}
.log {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  padding: 10px 12px;
  overflow-y: auto;
  user-select: text;
}
.empty {
  font-size: 12px;
  color: var(--text-muted);
}
.empty p {
  margin: 0 0 8px;
}
.empty a {
  color: var(--accent);
}
.warn {
  color: var(--warn);
}
.muted {
  opacity: 0.85;
}
.msg {
  font-size: 13px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.msg--user {
  align-self: flex-end;
  max-width: 90%;
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--accent-soft);
  white-space: pre-wrap;
}
.msg--error {
  padding: 6px 10px;
  border: 1px solid var(--danger);
  border-radius: 6px;
  color: var(--danger);
  font-size: 12px;
  white-space: pre-wrap;
}
.activity {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}
.activity[data-status='failed'] {
  color: var(--danger);
}
.ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tool {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px 6px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  font-size: 12px;
}
.tool--quiet {
  padding: 0 6px;
  border-color: transparent;
  background: transparent;
  color: var(--text-muted);
}
.tool--ask {
  border-color: var(--warn);
}
.tool[data-status='denied'],
.tool[data-status='failed'] {
  color: var(--text-muted);
}
.tool__row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 2px 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.chev {
  flex: none;
  transition: transform 0.1s;
}
.chev--open {
  transform: rotate(90deg);
}
.tool__name {
  flex: none;
  font-weight: 600;
}
.tool--quiet .tool__name {
  font-weight: 400;
}
.tool__where {
  flex: 1;
  min-width: 0;
  color: var(--text-muted);
}
.tool__state {
  display: inline-flex;
  flex: none;
  margin-left: auto;
}
.tool[data-status='done'] .tool__state {
  color: var(--ok);
}
.tool[data-status='failed'] .tool__state,
.tool[data-status='denied'] .tool__state {
  color: var(--danger);
}
.tool__detail {
  display: block;
  padding: 4px 6px;
  border-radius: 4px;
  background: var(--bg-app);
  font-family: var(--font-mono);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-all;
}
.tool__client {
  margin: 0;
  font-size: 11px;
  color: var(--warn);
}
.tool__output {
  max-height: 220px;
  margin: 0;
  padding: 6px;
  border-radius: 4px;
  background: var(--bg-app);
  font-family: var(--font-mono);
  font-size: 11px;
  overflow: auto;
  white-space: pre-wrap;
}
.approve {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 2px 0;
}
.approve .mt-btn {
  padding: 3px 10px;
  font-size: 12px;
}
.thinking {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-muted);
}
.spin {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.missing {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 10px 8px;
  padding: 8px 10px;
  border: 1px solid var(--warn);
  border-radius: 6px;
  font-size: 12px;
}
.missing p {
  margin: 0;
}
.missing__title {
  font-weight: 600;
}
.missing__hint {
  color: var(--text-muted);
}
.missing__save {
  display: flex;
  gap: 6px;
  align-items: center;
}
.notice {
  margin: 0;
  padding: 0 12px 4px;
  font-size: 11px;
  color: var(--text-muted);
}
.composer {
  position: relative;
  padding: 8px 10px 10px;
  border-top: 1px solid var(--border);
}
.box {
  min-height: 64px;
  max-height: 200px;
  padding-right: 32px;
  resize: vertical;
}
.send {
  position: absolute;
  right: 16px;
  bottom: 16px;
  color: var(--accent);
}
.send:disabled {
  color: var(--text-muted);
  cursor: default;
}
.save {
  position: absolute;
  right: 16px;
  bottom: 44px;
}
.save:disabled {
  opacity: 0.4;
  cursor: default;
}
.prompts {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 50%;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
}
.prompts__filter {
  padding: 4px 8px;
  font-size: 12px;
}
.prompts__list {
  flex: 1;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}
.prompts__item {
  display: flex;
  align-items: center;
  gap: 2px;
}
.prompts__run {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 4px 6px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.prompts__run:hover {
  background: var(--accent-soft);
}
.prompts__icon {
  flex: 0 0 auto;
  color: var(--badge-amber);
}
.prompts__steps {
  margin-left: auto;
  color: var(--text-muted);
  font-size: 11px;
  white-space: nowrap;
}
.prompts__empty {
  padding: 4px 6px;
  color: var(--text-muted);
  font-size: 12px;
}
.prompts__new {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  gap: 4px;
  padding: 3px 10px;
  font-size: 12px;
}
.flow {
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-left: 3px solid var(--badge-amber);
  border-radius: 6px;
  font-size: 12px;
}
.flow[data-status='paused'] {
  border-color: var(--accent);
}
.flow[data-status='failed'],
.flow[data-status='stopped'] {
  opacity: 0.75;
}
.flow__row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.flow__title {
  font-weight: 600;
}
.flow__state {
  margin-left: auto;
  color: var(--text-muted);
  white-space: nowrap;
}
.flow__next {
  margin: 6px 0 0;
  color: var(--text-muted);
  white-space: pre-wrap;
  max-height: 80px;
  overflow: hidden;
}
</style>
