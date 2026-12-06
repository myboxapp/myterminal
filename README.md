# MyTerminal

A desktop terminal for Windows and Linux with workspaces, split panes, SSH, SFTP, port forwarding and a searchable library of saved commands, snippets, scripts and servers.

![MyTerminal foundation build](docs/screenshot-phase0.png)

> **Status:** Phase 0 (foundation). The app shell, secure IPC, tests and CI are in place. Terminals arrive in Phase 1.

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
