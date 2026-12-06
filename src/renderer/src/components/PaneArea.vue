<script setup lang="ts">
// Phase 0 placeholder: split panes with per-pane tabs and xterm.js arrive in Phase 1.
</script>

<template>
  <main class="panes">
    <div class="pane" data-testid="pane">
      <div class="pane__tabs" role="tablist">
        <span class="pane__tab pane__tab--active" role="tab" aria-selected="true">Welcome</span>
      </div>
      <div class="pane__body">
        <h1 class="welcome__title">MyTerminal</h1>
        <p class="welcome__text">
          Foundation build. Terminals, split panes and per-pane tabs come next.
        </p>
        <ul class="welcome__keys">
          <li><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd> new window</li>
          <li><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd> toggle sidebar</li>
        </ul>
      </div>
    </div>
  </main>
</template>

<style scoped>
.panes {
  display: flex;
  padding: 8px;
  gap: 8px;
  min-width: 0;
  background: var(--bg);
}
.pane {
  flex: 1;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow: hidden;
}
.pane__tabs {
  display: flex;
  gap: 4px;
  padding: 4px 6px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-sidebar);
}
.pane__tab {
  padding: 3px 12px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font-size: 12px;
}
.pane__tab--active {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.pane__body {
  flex: 1;
  padding: 32px;
  font-family: var(--font-mono);
}
.welcome__title {
  margin: 0 0 8px;
  font-size: 22px;
}
.welcome__text {
  color: var(--text-muted);
}
.welcome__keys {
  padding-left: 18px;
  color: var(--text-muted);
  line-height: 1.9;
}
kbd {
  padding: 1px 5px;
  border: 1px solid var(--border);
  border-radius: 3px;
  font-size: 11px;
}
</style>
