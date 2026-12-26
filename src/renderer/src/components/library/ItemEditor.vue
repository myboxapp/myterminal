<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { ArrowDown, ArrowUp, Plus, Trash2 } from '@lucide/vue'
import {
  defaultPromptSettings,
  defaultTagColor,
  MAX_PROMPT_STEPS,
  PROMPT_STEP_JOIN,
  promptBody,
  SCRIPT_LANGUAGES,
  TEXT_ITEM_KINDS,
  type ItemKind,
  type PromptSettings
} from '@shared/library'
import {
  BUILTIN_VARIABLES,
  findBuiltins,
  findPlaceholders,
  isValidPlaceholderName,
  PLACEHOLDER_TYPES,
  rewritePlaceholder,
  type BuiltinVariable,
  type Placeholder,
  type PlaceholderType
} from '@shared/placeholders'
import { useLibraryStore, type ItemDraft } from '../../stores/library'
import { useWorkspaceStore } from '../../stores/workspaces'
import { useAiStore } from '../../stores/ai'
import LibBadge from './LibBadge.vue'

const library = useLibraryStore()
const workspaces = useWorkspaceStore()
const ai = useAiStore()
const draft = ref<ItemDraft>(JSON.parse(JSON.stringify(library.editor)) as ItemDraft)
const tagInput = ref('')
const saving = ref(false)
const titleInput = ref<HTMLInputElement | null>(null)
const bodyInput = ref<HTMLTextAreaElement | null>(null)
const syntaxOpen = ref(false)
const stepInputs = ref<(HTMLTextAreaElement | null)[]>([])
/** The prompt step that last had focus: where variables are inserted. */
const activeStep = ref(0)

const BUILTIN_NAMES = Object.keys(BUILTIN_VARIABLES) as BuiltinVariable[]
const TYPE_LABEL: Record<PlaceholderType, string> = {
  text: 'Text',
  choice: 'List',
  secret: 'Secret'
}

const KIND_HELP: Record<ItemKind, string> = {
  command: 'Runs in the current tab',
  snippet: 'Pasted without pressing Enter',
  script: 'Runs in a new tab of its shell',
  server: 'An SSH server',
  prompt: 'Sent to the AI chat. Add steps for a workflow'
}
const KIND_LABEL: Record<ItemKind, string> = {
  command: 'Command',
  snippet: 'Snippet',
  script: 'Script',
  server: 'Server',
  prompt: 'AI prompt'
}

const isPrompt = computed(() => draft.value.kind === 'prompt')

/** The prompt's settings (created when the kind becomes "prompt"). */
function promptSettings(): PromptSettings {
  if (!draft.value.prompt) draft.value.prompt = defaultPromptSettings(draft.value.body)
  return draft.value.prompt
}

/** All the text the item sends: its body, or a prompt's steps. */
const allText = computed(() =>
  isPrompt.value && draft.value.prompt
    ? draft.value.prompt.steps.map((s) => s.text).join(PROMPT_STEP_JOIN)
    : draft.value.body
)

function addStep(): void {
  const steps = promptSettings().steps
  if (steps.length >= MAX_PROMPT_STEPS) return
  steps.push({ text: '', pause: false })
  activeStep.value = steps.length - 1
  void nextTick(() => stepInputs.value[steps.length - 1]?.focus())
}

function moveStep(index: number, by: number): void {
  const steps = promptSettings().steps
  const to = index + by
  if (to < 0 || to >= steps.length) return
  const [step] = steps.splice(index, 1)
  if (step) steps.splice(to, 0, step)
}

function removeStep(index: number): void {
  const steps = promptSettings().steps
  if (steps.length > 1) steps.splice(index, 1)
  activeStep.value = Math.min(activeStep.value, steps.length - 1)
}

/** The prompt names an AI connection that was removed. */
const promptConnectionMissing = computed(() => {
  const id = draft.value.prompt?.connectionId
  return !!id && !ai.connections.some((c) => c.id === id)
})

/** Connection the prompt will use, for its model list. */
const promptConnection = computed(() => {
  const id = draft.value.prompt?.connectionId
  return (id && ai.connections.find((c) => c.id === id)) || ai.connection
})
const promptModels = computed(() => {
  const c = promptConnection.value
  return c ? (ai.inspections[c.id]?.models ?? []) : []
})
const promptEfforts = computed(() => {
  const model = promptModels.value.find((m) => m.id === draft.value.prompt?.model)
  const list = model?.efforts.length
    ? model.efforts
    : [...new Set(promptModels.value.flatMap((m) => m.efforts))]
  const current = draft.value.prompt?.effort
  return current && !list.includes(current) ? [...list, current] : list
})

const folderOptions = computed(() =>
  library.folders
    .map((f) => ({ id: f.id, path: library.folderPath(f.id) }))
    .sort((a, b) => a.path.localeCompare(b.path))
)
const placeholders = computed(() => findPlaceholders(allText.value))
const builtins = computed(() => findBuiltins(allText.value))

/** The textarea variables go into, with its text. */
function target(): { el: HTMLTextAreaElement | null; text: string; set: (v: string) => void } {
  if (isPrompt.value) {
    const steps = promptSettings().steps
    const step = steps[Math.min(activeStep.value, steps.length - 1)] ?? steps[0]
    return {
      el: stepInputs.value[activeStep.value] ?? null,
      text: step?.text ?? '',
      set: (v) => {
        if (step) step.text = v
      }
    }
  }
  return { el: bodyInput.value, text: draft.value.body, set: (v) => (draft.value.body = v) }
}

/** Replaces the body's selection (or inserts at the caret) and selects part of the result. */
async function insertIntoBody(text: string, selectFrom = text.length, selectTo = text.length) {
  const { el, text: body, set } = target()
  const start = el?.selectionStart ?? body.length
  const end = el?.selectionEnd ?? body.length
  set(body.slice(0, start) + text + body.slice(end))
  await nextTick()
  el?.focus()
  el?.setSelectionRange(start + selectFrom, start + selectTo)
}

function unusedName(): string {
  const taken = new Set(placeholders.value.map((p) => p.name))
  if (!taken.has('name')) return 'name'
  let n = 2
  while (taken.has(`name${n}`)) n++
  return `name${n}`
}

/** Adds `{{name}}` at the caret; selected text becomes its default. Selects the name to type over. */
function addVariable(): void {
  const { el, text } = target()
  const selected =
    el && el.selectionEnd > el.selectionStart
      ? text
          .slice(el.selectionStart, el.selectionEnd)
          .replace(/[{}\n]/g, '')
          .trim()
      : ''
  const name = unusedName()
  void insertIntoBody(`{{${name}${selected ? `:${selected}` : ''}}}`, 2, 2 + name.length)
}

function addBuiltin(event: Event): void {
  const select = event.target as HTMLSelectElement
  if (select.value) void insertIntoBody(`{{@${select.value}}}`)
  select.value = ''
}

function updateVariable(p: Placeholder, change: Partial<Placeholder>): void {
  const next: Placeholder = { ...p, ...change }
  if (change.type === 'choice' && p.type !== 'choice') {
    next.choices = p.defaultValue ? [p.defaultValue] : []
  }
  if (change.type && change.type !== 'choice' && p.type === 'choice') {
    next.defaultValue = p.choices[0] ?? ''
  }
  if (isPrompt.value) {
    for (const step of promptSettings().steps)
      step.text = rewritePlaceholder(step.text, p.name, next)
  } else {
    draft.value.body = rewritePlaceholder(draft.value.body, p.name, next)
  }
}

function renameVariable(p: Placeholder, event: Event): void {
  const input = event.target as HTMLInputElement
  const name = input.value.trim()
  if (name === p.name) return
  if (!isValidPlaceholderName(name)) {
    input.value = p.name
    return
  }
  updateVariable(p, { name })
}

function choicesText(p: Placeholder): string {
  return p.choices.join(' | ')
}

function setChoices(p: Placeholder, event: Event): void {
  const choices = (event.target as HTMLInputElement).value
    .split('|')
    .map((c) => c.trim())
    .filter(Boolean)
  updateVariable(p, { choices, defaultValue: choices[0] ?? '' })
}
const tagSuggestions = computed(() =>
  library.tags.filter(
    (t) => !draft.value.tagNames.some((n) => n.toLowerCase() === t.name.toLowerCase())
  )
)
const valid = computed(() => draft.value.title.trim() !== '' && allText.value.trim() !== '')

function defaultLanguage() {
  const preferred = workspaces.profiles.find((p) => p.isDefault)?.id
  return SCRIPT_LANGUAGES.find((l) => l === preferred) ?? SCRIPT_LANGUAGES[0]
}

function setKind(kind: ItemKind): void {
  const wasPrompt = isPrompt.value
  if (wasPrompt && kind !== 'prompt' && draft.value.prompt) {
    draft.value.body = promptBody(draft.value.prompt.steps)
  }
  draft.value.kind = kind
  if (kind === 'script' && !draft.value.language) draft.value.language = defaultLanguage()
  if (kind === 'prompt' && !wasPrompt) {
    const settings = promptSettings()
    // Coming back from another kind: the body (maybe edited there) becomes the steps.
    if (promptBody(settings.steps) !== draft.value.body.trim()) {
      settings.steps = [{ text: draft.value.body, pause: false }]
    }
  }
}

function toggleLabel(id: string): void {
  const ids = draft.value.labelIds
  draft.value.labelIds = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]
}

function tagColor(name: string) {
  return (
    library.tags.find((t) => t.name.toLowerCase() === name.toLowerCase())?.color ??
    defaultTagColor(name)
  )
}

function addTags(): void {
  const names = tagInput.value
    .split(',')
    .map((s) => s.trim().replace(/^#/, ''))
    .filter(Boolean)
  for (const name of names) {
    if (!draft.value.tagNames.some((n) => n.toLowerCase() === name.toLowerCase())) {
      draft.value.tagNames.push(name.slice(0, 64))
    }
  }
  tagInput.value = ''
}

function onTagKey(event: KeyboardEvent): void {
  if (event.key === 'Enter' || event.key === ',') {
    event.preventDefault()
    addTags()
  } else if (event.key === 'Backspace' && tagInput.value === '') {
    draft.value.tagNames.pop()
  }
}

async function save(): Promise<void> {
  addTags()
  if (!valid.value || saving.value) return
  saving.value = true
  try {
    if (await library.saveItem(draft.value)) library.editor = null
  } finally {
    saving.value = false
  }
}

function cancel(): void {
  library.editor = null
}

onMounted(() => {
  if (draft.value.kind === 'script' && !draft.value.language) {
    draft.value.language = defaultLanguage()
  }
  if (isPrompt.value) {
    promptSettings()
    const c = promptConnection.value
    if (c && !ai.inspections[c.id]) void ai.inspect(c.id)
  }
  titleInput.value?.focus()
})
</script>

<template>
  <div class="mt-overlay" @mousedown.self="cancel">
    <form
      class="mt-dialog editor"
      role="dialog"
      :aria-label="draft.id ? 'Edit item' : 'New item'"
      data-testid="item-editor"
      @submit.prevent="save"
      @keydown.esc.stop="cancel"
      @keydown.ctrl.enter.prevent="save"
    >
      <h2>{{ draft.id ? 'Edit item' : 'Save to library' }}</h2>

      <div class="kinds" role="radiogroup" aria-label="Type">
        <button
          v-for="kind in TEXT_ITEM_KINDS"
          :key="kind"
          type="button"
          role="radio"
          class="kinds__btn"
          :class="{ 'kinds__btn--on': draft.kind === kind }"
          :aria-checked="draft.kind === kind"
          :data-kind="kind"
          @click="setKind(kind)"
        >
          {{ KIND_LABEL[kind] }}
        </button>
        <span class="kinds__help">{{ KIND_HELP[draft.kind] }}</span>
      </div>

      <div class="mt-row">
        <label class="mt-field">
          Title
          <input
            ref="titleInput"
            v-model="draft.title"
            class="mt-input"
            maxlength="200"
            data-testid="item-title"
          />
        </label>
        <label class="mt-field">
          Folder
          <select v-model="draft.folderId" class="mt-select" data-testid="item-folder">
            <option :value="null">(Library root)</option>
            <option v-for="f in folderOptions" :key="f.id" :value="f.id">{{ f.path }}</option>
          </select>
        </label>
        <label v-if="draft.kind === 'script'" class="mt-field lang">
          Shell
          <select v-model="draft.language" class="mt-select" data-testid="item-language">
            <option v-for="lang in SCRIPT_LANGUAGES" :key="lang" :value="lang">{{ lang }}</option>
          </select>
        </label>
      </div>

      <div v-if="isPrompt && draft.prompt" class="prompt" data-testid="prompt-editor">
        <div class="mt-row">
          <label class="mt-field">
            AI
            <select
              v-model="draft.prompt.connectionId"
              class="mt-select"
              data-testid="prompt-connection"
            >
              <option :value="null">Selected in the AI panel</option>
              <option v-if="promptConnectionMissing" :value="draft.prompt.connectionId" disabled>
                Missing connection, choose another
              </option>
              <option v-for="c in ai.connections" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </label>
          <label class="mt-field">
            Model
            <input
              v-model.trim="draft.prompt.model"
              class="mt-input"
              list="mt-prompt-models"
              placeholder="Connection's model"
              spellcheck="false"
              maxlength="200"
              data-testid="prompt-model"
            />
            <datalist id="mt-prompt-models">
              <option v-for="m in promptModels" :key="m.id" :value="m.id">{{ m.name }}</option>
            </datalist>
          </label>
          <label class="mt-field">
            Thinking
            <input
              v-model.trim="draft.prompt.effort"
              class="mt-input"
              list="mt-prompt-efforts"
              placeholder="Default"
              spellcheck="false"
              maxlength="40"
              data-testid="prompt-effort"
            />
            <datalist id="mt-prompt-efforts">
              <option v-for="e in promptEfforts" :key="e" :value="e" />
            </datalist>
          </label>
        </div>
        <label class="fav">
          <input v-model="draft.prompt.newChat" type="checkbox" data-testid="prompt-new-chat" />
          Start a new chat each time
        </label>
        <ol class="steps">
          <li
            v-for="(step, i) in draft.prompt.steps"
            :key="i"
            class="step"
            data-testid="prompt-step"
          >
            <div class="step__bar">
              <span class="step__name">{{
                draft.prompt.steps.length > 1 ? `Step ${i + 1}` : 'Prompt'
              }}</span>
              <label v-if="i > 0" class="step__pause" title="Waits until you press Continue">
                <input v-model="step.pause" type="checkbox" data-field="pause" /> Wait for Continue
              </label>
              <span class="step__tools">
                <button
                  v-if="draft.prompt.steps.length > 1"
                  type="button"
                  class="mt-icon-btn"
                  title="Move up"
                  :disabled="i === 0"
                  @click="moveStep(i, -1)"
                >
                  <ArrowUp :size="12" />
                </button>
                <button
                  v-if="draft.prompt.steps.length > 1"
                  type="button"
                  class="mt-icon-btn"
                  title="Move down"
                  :disabled="i === draft.prompt.steps.length - 1"
                  @click="moveStep(i, 1)"
                >
                  <ArrowDown :size="12" />
                </button>
                <button
                  v-if="draft.prompt.steps.length > 1"
                  type="button"
                  class="mt-icon-btn"
                  title="Remove step"
                  @click="removeStep(i)"
                >
                  <Trash2 :size="12" />
                </button>
              </span>
            </div>
            <textarea
              :ref="(el) => (stepInputs[i] = el as HTMLTextAreaElement | null)"
              v-model="step.text"
              class="mt-textarea body body--prompt"
              :rows="draft.prompt.steps.length > 1 ? 3 : 5"
              :placeholder="
                i === 0
                  ? 'What to ask, e.g. Check disk usage on {{server}} and explain anything over 80%'
                  : 'Next message, sent after the answer to the last one'
              "
              data-testid="item-body"
              @focus="activeStep = i"
            />
          </li>
        </ol>
        <button
          type="button"
          class="mt-btn vars__btn add-step"
          :disabled="draft.prompt.steps.length >= MAX_PROMPT_STEPS"
          data-testid="prompt-add-step"
          @click="addStep"
        >
          <Plus :size="12" /> Add step
        </button>
      </div>
      <label v-else class="mt-field">
        {{ KIND_LABEL[draft.kind] }}
        <textarea
          ref="bodyInput"
          v-model="draft.body"
          class="mt-textarea mt-mono body"
          spellcheck="false"
          :rows="draft.kind === 'script' ? 10 : 3"
          data-testid="item-body"
        />
      </label>

      <div class="vars" data-testid="item-variables">
        <div class="vars__bar">
          <button
            type="button"
            class="mt-btn vars__btn"
            title="Add a value you fill in when running. Selected text becomes its default."
            data-testid="item-add-variable"
            @click="addVariable"
          >
            + Variable
          </button>
          <select
            class="mt-select vars__builtin"
            aria-label="Insert a built-in value"
            data-testid="item-add-builtin"
            @change="addBuiltin"
          >
            <option value="">+ Built-in...</option>
            <option v-for="b in BUILTIN_NAMES" :key="b" :value="b">
              @{{ b }}: {{ BUILTIN_VARIABLES[b] }}
            </option>
          </select>
          <button type="button" class="link" @click="syntaxOpen = !syntaxOpen">
            {{ syntaxOpen ? 'Hide syntax' : 'Syntax' }}
          </button>
        </div>
        <ul v-if="syntaxOpen" class="vars__syntax">
          <li><code v-text="'{{host}}'" /> asks for a value when you run the item</li>
          <li v-if="isPrompt">
            <code v-text="'{{@selection}}'" /> sends the text selected in the terminal
          </li>
          <li><code v-text="'{{user:root}}'" /> ... with a default</li>
          <li><code v-text="'{{env|dev|staging|prod}}'" /> pick from a list</li>
          <li><code v-text="'{{*password}}'" /> secret: hidden and never remembered</li>
          <li><code v-text="'{{@date}}'" /> filled in for you (see Built-in)</li>
          <li><code v-text="'{{{{'" /> a literal <code v-text="'{{'" /></li>
        </ul>
        <table v-if="placeholders.length" class="vars__table">
          <thead>
            <tr>
              <th>Variable</th>
              <th>Type</th>
              <th>Default or list</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in placeholders" :key="p.name" :data-variable="p.name">
              <td>
                <input
                  class="mt-input mt-mono"
                  :value="p.name"
                  spellcheck="false"
                  aria-label="Variable name"
                  data-field="name"
                  @change="renameVariable(p, $event)"
                  @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
                />
              </td>
              <td>
                <select
                  class="mt-select"
                  :value="p.type"
                  aria-label="Variable type"
                  data-field="type"
                  @change="
                    updateVariable(p, {
                      type: ($event.target as HTMLSelectElement).value as PlaceholderType
                    })
                  "
                >
                  <option v-for="t in PLACEHOLDER_TYPES" :key="t" :value="t">
                    {{ TYPE_LABEL[t] }}
                  </option>
                </select>
              </td>
              <td>
                <input
                  v-if="p.type === 'choice'"
                  class="mt-input mt-mono"
                  :value="choicesText(p)"
                  placeholder="dev | staging | prod"
                  spellcheck="false"
                  aria-label="Choices, separated by |"
                  data-field="choices"
                  @change="setChoices(p, $event)"
                  @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
                />
                <input
                  v-else
                  class="mt-input mt-mono"
                  :value="p.defaultValue"
                  :placeholder="p.type === 'secret' ? 'No default' : '(none)'"
                  spellcheck="false"
                  aria-label="Default value"
                  data-field="default"
                  @change="
                    updateVariable(p, { defaultValue: ($event.target as HTMLInputElement).value })
                  "
                  @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
                />
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="builtins.length" class="hint">
          Filled in automatically: {{ builtins.map((b) => '@' + b).join(', ') }}
        </p>
      </div>

      <label class="mt-field">
        Description (optional)
        <textarea v-model="draft.description" class="mt-textarea" rows="2" />
      </label>

      <div class="mt-field">
        Labels
        <div class="chips">
          <button
            v-for="label in library.labels"
            :key="label.id"
            type="button"
            class="chip"
            :aria-pressed="draft.labelIds.includes(label.id)"
            @click="toggleLabel(label.id)"
          >
            <LibBadge
              :name="label.name"
              :color="label.color"
              :active="draft.labelIds.includes(label.id)"
            />
          </button>
          <button type="button" class="link" @click="library.labelManagerOpen = true">
            Manage...
          </button>
        </div>
      </div>

      <div class="mt-field">
        Tags (optional)
        <div class="tags mt-input">
          <LibBadge
            v-for="(name, i) in draft.tagNames"
            :key="name"
            kind="tag"
            :name="name"
            :color="tagColor(name)"
            removable
            @remove="draft.tagNames.splice(i, 1)"
          />
          <input
            v-model="tagInput"
            class="tags__input"
            list="mt-tag-suggestions"
            placeholder="Add tag, press Enter"
            data-testid="item-tags"
            @keydown="onTagKey"
            @blur="addTags"
          />
          <datalist id="mt-tag-suggestions">
            <option v-for="t in tagSuggestions" :key="t.id" :value="t.name" />
          </datalist>
        </div>
      </div>

      <label class="fav">
        <input v-model="draft.isFavorite" type="checkbox" /> Favourite (shown first)
      </label>

      <p v-if="library.error" class="mt-error">{{ library.error }}</p>

      <div class="mt-actions">
        <button type="button" class="mt-btn" @click="cancel">Cancel</button>
        <button
          type="submit"
          class="mt-btn mt-btn--primary"
          :disabled="!valid || saving"
          data-testid="item-save"
          title="Ctrl+Enter"
        >
          Save
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.editor {
  width: min(680px, calc(100vw - 48px));
}
.kinds {
  display: flex;
  align-items: center;
  gap: 4px;
}
.kinds__btn {
  padding: 4px 12px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  text-transform: capitalize;
  cursor: pointer;
}
.kinds__btn--on {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--text);
}
.kinds__help {
  margin-left: 8px;
  font-size: 12px;
  color: var(--text-muted);
}
.lang {
  flex: 0 0 120px;
}
.body {
  min-height: 60px;
  white-space: pre;
}
.hint {
  margin: 0;
  font-size: 11px;
  color: var(--text-muted);
}
.vars {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: -6px;
}
.vars__bar {
  display: flex;
  align-items: center;
  gap: 6px;
}
.vars__btn {
  padding: 3px 10px;
  font-size: 12px;
}
.vars__builtin {
  width: auto;
  max-width: 260px;
  padding: 3px 6px;
  font-size: 12px;
}
.vars__syntax {
  margin: 0;
  padding: 6px 8px 6px 24px;
  border-radius: 5px;
  background: var(--bg);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}
.vars__syntax code {
  color: var(--text);
  font-family: var(--font-mono);
}
.vars__table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.vars__table th {
  padding: 0 4px 2px;
  color: var(--text-muted);
  font-weight: normal;
  text-align: left;
}
.vars__table td {
  padding: 2px 4px;
}
.vars__table td:nth-child(2) {
  width: 100px;
}
.vars__table .mt-input,
.vars__table .mt-select {
  padding: 3px 6px;
  font-size: 12px;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.chip {
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
}
.link {
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.tags__input {
  flex: 1;
  min-width: 120px;
  border: none;
  background: transparent;
  color: var(--text);
  font: inherit;
  outline: none;
}
.prompt {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.steps {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.step__bar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 3px;
  font-size: 12px;
}
.step__name {
  color: var(--text-muted);
}
.step__pause {
  display: flex;
  align-items: center;
  gap: 4px;
}
.step__tools {
  display: flex;
  gap: 2px;
  margin-left: auto;
}
.body--prompt {
  width: 100%;
  white-space: pre-wrap;
}
.add-step {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  gap: 4px;
}
.fav {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
</style>
