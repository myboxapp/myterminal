<script setup lang="ts">
// Phase 0 placeholder: workspaces arrive in Phase 1, the library in Phase 2.
const workspaces = [{ id: 'local', name: 'Local', detail: 'No panes yet', status: 'idle' }]
</script>

<template>
  <aside class="sidebar" aria-label="Sidebar">
    <section>
      <h2 class="sidebar__heading">Workspaces</h2>
      <ul class="sidebar__list">
        <li v-for="ws in workspaces" :key="ws.id" class="ws ws--active" data-testid="workspace">
          <span class="ws__name">{{ ws.name }}</span>
          <span class="ws__detail">{{ ws.detail }}</span>
          <span class="ws__dot" :data-status="ws.status" aria-hidden="true" />
        </li>
      </ul>
    </section>
    <section>
      <h2 class="sidebar__heading">Library</h2>
      <input class="sidebar__search" type="search" placeholder="Search (Ctrl+K)" disabled />
      <p class="sidebar__empty">Saved commands, scripts and servers arrive in Phase 2.</p>
    </section>
  </aside>
</template>

<style scoped>
.sidebar {
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 16px 12px;
  background: var(--bg-sidebar);
  border-right: 1px solid var(--border);
  overflow-y: auto;
}
.sidebar__heading {
  margin: 0 0 8px 4px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.sidebar__list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.ws {
  position: relative;
  display: flex;
  flex-direction: column;
  padding: 8px 28px 8px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
}
.ws--active {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.ws__name {
  font-weight: 600;
}
.ws__detail {
  font-size: 12px;
  color: var(--text-muted);
}
.ws__dot {
  position: absolute;
  top: 12px;
  right: 12px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-muted);
}
.ws__dot[data-status='running'] {
  background: var(--ok);
}
.sidebar__search {
  width: 100%;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--text);
}
.sidebar__empty {
  margin: 8px 4px 0;
  font-size: 12px;
  color: var(--text-muted);
}
</style>
