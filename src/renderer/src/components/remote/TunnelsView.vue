<script setup lang="ts">
import { Ellipsis } from '@lucide/vue'
import { computed, onMounted, ref, watch } from 'vue'
import {
  describeForward,
  forwardSpecSchema,
  forwardToSshFlag,
  isPublicBind,
  parseForward,
  type ForwardType,
  type SavedForward,
  type TunnelStatus
} from '@shared/remote'
import { useLibraryStore } from '../../stores/library'
import { useRemoteStore } from '../../stores/remote'
import ForwardAddress from './ForwardAddress.vue'

const props = defineProps<{ sessionId: string; serverId: string | null }>()
const remote = useRemoteStore()
const library = useLibraryStore()

const TYPE_LABEL: Record<ForwardType, string> = { local: 'L', remote: 'R', dynamic: 'D' }
const TYPE_HELP: Record<ForwardType, string> = {
  local: 'Local (-L): a port on this computer reaches a host the server can see.',
  remote: 'Remote (-R): a port on the server reaches a host this computer can see.',
  dynamic: 'Dynamic (-D): a SOCKS5 proxy on this computer that exits at the server.'
}

const statuses = computed(
  () => remote.tunnels.get(props.sessionId) ?? new Map<string, TunnelStatus>()
)
const saved = computed(() =>
  props.serverId ? (remote.savedForwards.get(props.serverId) ?? []) : []
)
const temporary = computed(() => [...statuses.value.values()].filter((s) => s.forwardId === null))

// ---- form ----
interface Draft {
  id?: string
  name: string
  type: ForwardType
  bindHost: string
  bindPort: string
  targetHost: string
  targetPort: string
  autoStart: boolean
  save: boolean
  startNow: boolean
}
const blank = (): Draft => ({
  name: '',
  type: 'local',
  bindHost: '127.0.0.1',
  bindPort: '',
  targetHost: 'localhost',
  targetPort: '',
  autoStart: false,
  save: props.serverId !== null,
  startNow: true
})
const draft = ref<Draft | null>(null)
const formError = ref<string | null>(null)
const pasted = ref('')

function edit(forward?: SavedForward): void {
  formError.value = null
  pasted.value = ''
  if (!forward) {
    draft.value = blank()
    return
  }
  const s = forward.spec
  draft.value = {
    id: forward.id,
    name: forward.name,
    type: s.type,
    bindHost: s.bindHost,
    bindPort: String(s.bindPort),
    targetHost: s.targetHost ?? '',
    targetPort: s.targetPort === null ? '' : String(s.targetPort),
    autoStart: forward.autoStart,
    save: true,
    startNow: false
  }
}

function applyPasted(): void {
  if (!draft.value || !pasted.value.trim()) return
  const spec = parseForward(pasted.value, draft.value.type)
  if (!spec) {
    formError.value = 'Use the ssh syntax: -L 5433:db:5432, -R 8080:localhost:3000 or -D 1080.'
    return
  }
  formError.value = null
  Object.assign(draft.value, {
    type: spec.type,
    bindHost: spec.bindHost,
    bindPort: String(spec.bindPort),
    targetHost: spec.targetHost ?? '',
    targetPort: spec.targetPort === null ? '' : String(spec.targetPort)
  })
}

async function submit(): Promise<void> {
  const d = draft.value
  if (!d) return
  const parsed = forwardSpecSchema.safeParse({
    type: d.type,
    bindHost: d.bindHost.trim() || '127.0.0.1',
    bindPort: Number(d.bindPort),
    targetHost: d.type === 'dynamic' ? null : d.targetHost.trim(),
    targetPort: d.type === 'dynamic' ? null : Number(d.targetPort)
  })
  if (!parsed.success || d.bindPort.trim() === '') {
    formError.value =
      d.bindPort.trim() === ''
        ? 'Enter a port to listen on (0 picks a free one).'
        : (parsed.error?.issues[0]?.message ?? 'Check the ports and hosts.')
    return
  }
  formError.value = null
  const spec = parsed.data
  if (d.save && props.serverId) {
    const forward = await remote.saveForward({
      ...(d.id ? { id: d.id } : {}),
      serverId: props.serverId,
      name: d.name,
      spec,
      autoStart: d.autoStart
    })
    if (!forward) return
    draft.value = null
    if (d.startNow) await remote.startForward(props.sessionId, forward.id)
  } else {
    draft.value = null
    await remote.startTemporary(props.sessionId, spec, d.name)
  }
}

// ---- rows ----
function statusText(s: TunnelStatus | undefined): string {
  if (!s || s.state === 'stopped') return 'Stopped'
  if (s.state === 'starting') return 'Starting...'
  if (s.state === 'failed') return s.error ?? 'Failed'
  const n = s.connections
  return `Active${n ? ` · ${n} ${n === 1 ? 'connection' : 'connections'}` : ''}`
}

const running = (s: TunnelStatus | undefined) => s?.state === 'active' || s?.state === 'starting'

function savedMenu(forward: SavedForward, event: MouseEvent): void {
  library.openMenu(event.clientX, event.clientY, [
    { label: 'Edit...', action: () => edit(forward) },
    {
      label: forward.autoStart ? 'Don’t start on connect' : 'Start on connect',
      action: () => void remote.saveForward({ ...forward, autoStart: !forward.autoStart })
    },
    {
      label: 'Copy as ssh option',
      action: () => void window.api.clipboard.writeText(forwardToSshFlag(forward.spec))
    },
    { separator: true, label: '' },
    {
      label: 'Delete',
      danger: true,
      action: async () => {
        const status = statuses.value.get(forward.id)
        if (running(status)) await remote.stopTunnel(props.sessionId, forward.id)
        await remote.deleteForward(forward)
      }
    }
  ])
}

onMounted(() => void remote.loadTunnels(props.sessionId))
watch(
  () => props.sessionId,
  (id) => void remote.loadTunnels(id)
)
</script>

<template>
  <div class="tunnels" data-testid="tunnels-panel">
    <p class="intro">
      Port forwards run over this tab's connection and stop when it disconnects.
      <template v-if="!serverId">
        This is a quick-connect session, so forwards are temporary. Save the server to keep them.
      </template>
    </p>
    <p v-if="remote.error" class="mt-error" role="alert">{{ remote.error }}</p>

    <ul class="list">
      <li
        v-for="forward in saved"
        :key="forward.id"
        class="row"
        :data-state="statuses.get(forward.id)?.state ?? 'stopped'"
        data-testid="tunnel"
        :data-tunnel-name="forward.name || describeForward(forward.spec)"
        @contextmenu.prevent="savedMenu(forward, $event)"
      >
        <span class="badge" :data-type="forward.spec.type" :title="TYPE_HELP[forward.spec.type]">
          {{ TYPE_LABEL[forward.spec.type] }}
        </span>
        <span class="main">
          <span class="name">
            <template v-if="forward.name">{{ forward.name }}</template>
            <ForwardAddress v-else :spec="forward.spec" :status="statuses.get(forward.id)" />
            <span v-if="forward.autoStart" class="auto" title="Starts when this server connects"
              >auto</span
            >
          </span>
          <span v-if="forward.name" class="spec mt-mono">
            <ForwardAddress :spec="forward.spec" :status="statuses.get(forward.id)" />
          </span>
          <span class="status" data-testid="tunnel-status">
            <span class="dot" />{{ statusText(statuses.get(forward.id)) }}
          </span>
        </span>
        <button
          v-if="running(statuses.get(forward.id))"
          class="mt-btn small"
          data-testid="tunnel-stop"
          @click="remote.stopTunnel(sessionId, forward.id)"
        >
          Stop
        </button>
        <button
          v-else
          class="mt-btn small"
          data-testid="tunnel-start"
          @click="remote.startForward(sessionId, forward.id)"
        >
          Start
        </button>
        <button class="mt-icon-btn" title="More" @click="savedMenu(forward, $event)">
          <Ellipsis :size="15" />
        </button>
      </li>
      <li
        v-for="t in temporary"
        :key="t.key"
        class="row"
        :data-state="t.state"
        data-testid="tunnel"
        :data-tunnel-name="t.name || describeForward(t.spec)"
      >
        <span class="badge" :data-type="t.spec.type">{{ TYPE_LABEL[t.spec.type] }}</span>
        <span class="main">
          <span class="name"
            ><template v-if="t.name">{{ t.name }}</template>
            <ForwardAddress v-else :spec="t.spec" :status="t" />
            <span class="auto">temporary</span></span
          >
          <span v-if="t.name" class="spec mt-mono"
            ><ForwardAddress :spec="t.spec" :status="t"
          /></span>
          <span class="status" data-testid="tunnel-status"
            ><span class="dot" />{{ statusText(t) }}</span
          >
        </span>
        <button v-if="running(t)" class="mt-btn small" @click="remote.stopTunnel(sessionId, t.key)">
          Stop
        </button>
      </li>
      <li v-if="!saved.length && !temporary.length && !draft" class="empty">
        No port forwards yet.
      </li>
    </ul>

    <button v-if="!draft" class="mt-btn" data-testid="tunnel-add" @click="edit()">
      Add port forward
    </button>

    <form
      v-else
      class="form"
      data-testid="tunnel-form"
      @submit.prevent="submit"
      @keydown.esc.stop="draft = null"
    >
      <div class="types" role="radiogroup" aria-label="Type">
        <label v-for="t in ['local', 'remote', 'dynamic'] as const" :key="t" class="type">
          <input v-model="draft.type" type="radio" :value="t" />
          {{ t === 'local' ? 'Local' : t === 'remote' ? 'Remote' : 'SOCKS' }}
        </label>
      </div>
      <p class="help">{{ TYPE_HELP[draft.type] }}</p>
      <label class="mt-field">
        Or paste an ssh option
        <input
          v-model="pasted"
          class="mt-input mt-mono"
          placeholder="-L 5433:db.internal:5432"
          @change="applyPasted"
          @keydown.enter.prevent="applyPasted"
        />
      </label>
      <div class="grid">
        <label class="mt-field">
          {{ draft.type === 'remote' ? 'Server listens on' : 'Listen on' }}
          <input v-model="draft.bindHost" class="mt-input mt-mono" data-testid="tunnel-bind-host" />
        </label>
        <label class="mt-field port">
          Port
          <input
            v-model="draft.bindPort"
            class="mt-input mt-mono"
            inputmode="numeric"
            data-testid="tunnel-bind-port"
          />
        </label>
        <template v-if="draft.type !== 'dynamic'">
          <label class="mt-field">
            {{ draft.type === 'remote' ? 'To (from this computer)' : 'To (from the server)' }}
            <input
              v-model="draft.targetHost"
              class="mt-input mt-mono"
              data-testid="tunnel-target-host"
            />
          </label>
          <label class="mt-field port">
            Port
            <input
              v-model="draft.targetPort"
              class="mt-input mt-mono"
              inputmode="numeric"
              data-testid="tunnel-target-port"
            />
          </label>
        </template>
      </div>
      <p v-if="isPublicBind(draft.bindHost)" class="warn">
        {{ draft.bindHost }} accepts connections from other machines, not just
        {{ draft.type === 'remote' ? 'the server' : 'this computer' }}.
      </p>
      <label class="mt-field">
        Name (optional)
        <input
          v-model="draft.name"
          class="mt-input"
          maxlength="100"
          placeholder="Postgres"
          data-testid="tunnel-name"
        />
      </label>
      <label class="check">
        <input v-model="draft.save" type="checkbox" :disabled="!serverId || !!draft.id" />
        Save with this server
      </label>
      <label v-if="draft.save && serverId" class="check">
        <input v-model="draft.autoStart" type="checkbox" /> Start whenever this server connects
      </label>
      <label v-if="!draft.id" class="check">
        <input v-model="draft.startNow" type="checkbox" :disabled="!draft.save" /> Start now
      </label>
      <p v-if="formError" class="mt-error">{{ formError }}</p>
      <div class="mt-actions">
        <button type="button" class="mt-btn" @click="draft = null">Cancel</button>
        <button type="submit" class="mt-btn mt-btn--primary" data-testid="tunnel-save">
          {{ draft.save && serverId ? 'Save' : 'Start' }}
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.tunnels {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  overflow-y: auto;
}
.intro,
.help {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
}
.badge {
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--badge-blue) 25%, transparent);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
}
.badge[data-type='remote'] {
  background: color-mix(in srgb, var(--badge-purple) 25%, transparent);
}
.badge[data-type='dynamic'] {
  background: color-mix(in srgb, var(--badge-teal) 25%, transparent);
}
.main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  font-size: 12px;
}
.name,
.spec {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.spec {
  font-size: 11px;
  color: var(--text-muted);
}
.auto {
  margin-left: 4px;
  padding: 0 4px;
  border-radius: 3px;
  background: var(--hover);
  color: var(--text-muted);
  font-size: 10px;
}
.status {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-muted);
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-muted);
}
.row[data-state='active'] .dot {
  background: var(--ok);
}
.row[data-state='starting'] .dot {
  background: var(--warn);
}
.row[data-state='failed'] .dot {
  background: var(--danger);
}
.row[data-state='failed'] .status {
  color: var(--danger);
}
.small {
  padding: 3px 10px;
  font-size: 12px;
}
.empty {
  font-size: 12px;
  color: var(--text-muted);
}
.form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
}
.types {
  display: flex;
  gap: 12px;
}
.type,
.check {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
}
.grid {
  display: grid;
  grid-template-columns: 1fr 72px;
  gap: 6px;
}
.warn {
  margin: 0;
  font-size: 12px;
  color: var(--warn);
}
</style>
