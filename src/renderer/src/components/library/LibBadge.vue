<script setup lang="ts">
import { X } from '@lucide/vue'
import type { BadgeColor } from '@shared/library'

defineProps<{
  name: string
  color: BadgeColor
  kind?: 'label' | 'tag'
  active?: boolean
  removable?: boolean
}>()
const emit = defineEmits<{ remove: [] }>()
</script>

<template>
  <span
    class="badge"
    :class="[`badge--${kind ?? 'label'}`, { 'badge--active': active }]"
    :style="{ '--c': `var(--badge-${color})` }"
    :data-badge="name"
  >
    <span v-if="kind === 'tag'" class="badge__hash">#</span>{{ name }}
    <button
      v-if="removable"
      class="badge__remove"
      type="button"
      :title="`Remove ${name}`"
      @click.stop="emit('remove')"
    >
      <X :size="10" />
    </button>
  </span>
</template>

<style scoped>
.badge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  max-width: 120px;
  padding: 0 6px;
  border: 1px solid color-mix(in srgb, var(--c) 55%, transparent);
  border-radius: 9px;
  background: color-mix(in srgb, var(--c) 20%, transparent);
  color: color-mix(in srgb, var(--c) 75%, var(--text));
  font-size: 10.5px;
  font-weight: 600;
  line-height: 16px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.badge--tag {
  border-style: dashed;
  border-radius: 4px;
  font-weight: 500;
}
.badge--active {
  background: var(--c);
  color: #fff;
}
.badge__hash {
  opacity: 0.7;
}
.badge__remove {
  padding: 0 0 0 2px;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}
</style>
