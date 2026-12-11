<script setup lang="ts">
import { Copy, SquareTerminal } from '@lucide/vue'
import { computed } from 'vue'
import { parseMarkdown } from '../../lib/markdown-lite'

const props = defineProps<{ text: string }>()
const emit = defineEmits<{ insert: [code: string] }>()
const blocks = computed(() => parseMarkdown(props.text))

function copy(code: string): void {
  void window.api.clipboard.writeText(code)
}
</script>

<template>
  <div class="md">
    <template v-for="(block, i) in blocks" :key="i">
      <div v-if="block.kind === 'code'" class="code">
        <div class="code__bar">
          <span>{{ block.lang }}</span>
          <button class="mt-icon-btn" title="Copy" @click="copy(block.text)">
            <Copy :size="12" />
          </button>
          <button
            class="mt-icon-btn"
            title="Put in the active terminal (not run)"
            data-testid="ai-insert"
            @click="emit('insert', block.text)"
          >
            <SquareTerminal :size="12" />
          </button>
        </div>
        <pre>{{ block.text }}</pre>
      </div>
      <p v-else-if="block.kind === 'heading'" class="heading">
        <template v-for="(span, j) in block.spans" :key="j">
          <code v-if="span.kind === 'code'">{{ span.text }}</code>
          <template v-else>{{ span.text }}</template>
        </template>
      </p>
      <p v-else-if="block.kind === 'para'">
        <template v-for="(span, j) in block.spans" :key="j">
          <code v-if="span.kind === 'code'">{{ span.text }}</code>
          <strong v-else-if="span.kind === 'bold'">{{ span.text }}</strong>
          <template v-else>{{ span.text }}</template>
        </template>
      </p>
      <component :is="block.ordered ? 'ol' : 'ul'" v-else>
        <li v-for="(item, j) in block.items" :key="j">
          <template v-for="(span, k) in item" :key="k">
            <code v-if="span.kind === 'code'">{{ span.text }}</code>
            <strong v-else-if="span.kind === 'bold'">{{ span.text }}</strong>
            <template v-else>{{ span.text }}</template>
          </template>
        </li>
      </component>
    </template>
  </div>
</template>

<style scoped>
.md p,
.md ul,
.md ol {
  margin: 0 0 6px;
  white-space: pre-wrap;
}
.md ul,
.md ol {
  padding-left: 18px;
}
.md > :last-child {
  margin-bottom: 0;
}
.heading {
  font-weight: 600;
}
.md code {
  padding: 0 3px;
  border-radius: 3px;
  background: var(--bg-app);
  font-family: var(--font-mono);
  font-size: 12px;
}
.code {
  margin: 0 0 6px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--bg-app);
  overflow: hidden;
}
.code__bar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px 4px 2px 8px;
  border-bottom: 1px solid var(--border);
  font-size: 11px;
  color: var(--text-muted);
}
.code__bar span {
  flex: 1;
}
.code pre {
  margin: 0;
  padding: 6px 8px;
  font-family: var(--font-mono);
  font-size: 12px;
  overflow-x: auto;
}
</style>
