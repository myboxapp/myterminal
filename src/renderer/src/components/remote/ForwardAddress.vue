<script setup lang="ts">
import { computed } from 'vue'
import { describeForward, forwardUrl, type ForwardSpec, type TunnelStatus } from '@shared/remote'
import { useRemoteStore } from '../../stores/remote'

/** A forward's "from → to" text; a link to its local address while it is running. */
const props = defineProps<{ spec: ForwardSpec; status?: TunnelStatus }>()
const remote = useRemoteStore()

const url = computed(() => forwardUrl(props.spec, props.status?.boundPort))
const active = computed(() => props.status?.state === 'active')
const text = computed(() => describeForward(props.spec, props.status?.boundPort))
</script>

<template>
  <button
    v-if="url && active"
    type="button"
    class="link"
    :title="`Open ${url} in your browser`"
    data-testid="tunnel-link"
    @click="remote.openForward(url)"
  >
    {{ text }}
  </button>
  <span v-else :title="url ? 'Start this port forward to open it in your browser' : undefined">{{
    text
  }}</span>
</template>

<style scoped>
.link {
  max-width: 100%;
  padding: 0;
  overflow: hidden;
  border: 0;
  background: none;
  color: var(--accent);
  font: inherit;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
  cursor: pointer;
}
.link:hover,
.link:focus-visible {
  text-decoration: underline;
}
</style>
