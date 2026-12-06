# MyTerminal

A desktop terminal for Windows and Linux with workspaces, split panes, SSH, SFTP, port forwarding and a searchable library of saved commands, snippets, scripts and servers.

![MyTerminal with split panes and workspaces](docs/screenshot.png)

> **Status:** Phase 1 (local terminals). Workspaces, split panes, per-pane tabs and local shells work. The saved-command library arrives in Phase 2.

## Keyboard shortcuts

| Keys                        | Action                                                                 |
| --------------------------- | ---------------------------------------------------------------------- |
| Ctrl+Shift+T / Ctrl+Shift+W | New tab / close tab                                                    |
| Ctrl+Tab / Ctrl+Shift+Tab   | Next / previous tab                                                    |
| Ctrl+Shift+D / Ctrl+Shift+E | Split right / split down                                               |
| Alt+Arrow                   | Move focus between panes                                               |
| Ctrl+Shift+O                | New workspace                                                          |
| Ctrl+1 ... Ctrl+9           | Switch workspace                                                       |
| Ctrl+Shift+N                | New window                                                             |
| Ctrl+Shift+B                | Toggle sidebar                                                         |
| Ctrl+Shift+F                | Find in terminal                                                       |
| Ctrl+Shift+C / Ctrl+Shift+V | Copy / paste (Ctrl+C with a selection and Ctrl+V also work on Windows) |
| Ctrl+= / Ctrl+- / Ctrl+0    | Zoom in / out / reset                                                  |

Plain Ctrl+letter keys always go to the shell. Right-click copies the selection or pastes. Ctrl+click opens a link. Drag tabs to reorder them or move them to another pane, and drag workspaces to reorder them. Double-click a workspace to rename it.

## Planned features

- Workspaces in a sidebar, recursive split panes, and tabs in every pane
- Local shells: cmd and PowerShell on Windows; bash, sh and zsh on Linux
- SSH with key files, ssh-agent or password; jump hosts; SFTP panel; saved port forwards
- Library of commands, snippets, scripts and servers with folders, coloured labels and optional tags
- Full-text search, `{{placeholders}}`, and bookmark-style export and import
- Master password with an encrypted SQLite database

## Roadmap

| Phase | Scope                                          |
| ----- | ---------------------------------------------- |
| 0     | Foundation: project setup, secure IPC, CI      |
| 1     | Local terminals, workspaces, split panes, tabs |
| 2     | Library, labels and tags, search               |
| 3     | Import and export                              |
| 4     | SSH                                            |
| 5     | SFTP and port forwarding                       |
| 6     | Master password, polish, Windows release       |

## Development

Requirements: Node.js 22 or newer and Git. Native modules (from Phase 1) also need the platform build tools: Visual Studio Build Tools with the C++ workload on Windows, or `build-essential` and `python3` on Linux.

```bash
npm install
npm run dev          # start the app with hot reload
npm run lint         # ESLint
npm run typecheck    # tsc + vue-tsc
npm test             # unit tests (Vitest)
npm run build        # production build into out/
npm run test:e2e     # Playwright smoke test against the built app
npm run package:win  # Windows installer and portable exe into dist/
```

On Linux without a display, run the e2e test with `xvfb-run npm run test:e2e`.

## Architecture

- `src/main`: Electron main process. Owns windows, IPC handlers and, later, shells, SSH and the database.
- `src/preload`: a small typed bridge exposed to the UI as `window.api`.
- `src/renderer`: the Vue 3 UI. It has no Node.js access.
- `src/shared`: types and the IPC contract shared by all three.

Every IPC channel is declared once in `src/shared/ipc-contract.ts` with zod schemas. Main validates each request and response. The preload only forwards channels on that list. Renderers run with `sandbox`, `contextIsolation` and no `nodeIntegration`. A strict Content-Security-Policy applies, and packaged builds turn off the Electron fuses that allow running as Node or attaching an inspector.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under the [MIT licence](LICENSE).
