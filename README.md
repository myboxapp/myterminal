# Shelltron

A desktop terminal for Windows and Linux with workspaces, split panes, SSH, SFTP, port forwarding and a searchable library of saved commands, snippets, scripts and servers.

![Shelltron with split panes and workspaces](docs/screenshot.png)

> **Status:** Phase 6 (master password). Workspaces, split panes, per-pane tabs, local shells, the saved-command library, import/export, SSH, SFTP, port forwarding and the master password work. Polish and the Windows release come next.

## Library

Save commands, snippets and scripts in folders and find them again fast.

![The library sidebar and command palette](docs/library.png)

- **Commands** run in the current tab, **snippets** are pasted without pressing Enter, and **scripts** run in a new tab of their shell (PowerShell, cmd, bash, sh or zsh).
- **Labels** (prod, staging, dev, dangerous, or your own) and optional **tags** show as coloured badges. Items labelled `dangerous` ask before they run.
- **Search** the sidebar (Ctrl+Shift+L) or the command palette (Ctrl+Shift+P). Filters: `label:prod`, `tag:docker`, `type:script`, `is:fav`. Results rank by match, favourites and how often you use an item.
- **Variables:** `ssh {{user:root}}@{{host}}` asks for `user` and `host` when you run it, and remembers the last values. `{{env|dev|prod}}` picks from a list, `{{*token}}` is a secret (masked, never saved), `{{@date}}`, `{{@time}}`, `{{@clipboard}}` and `{{@selection}}` fill themselves in, and `{{{{` is a literal `{{`. The item editor lists an item's variables so you can rename them or change their type and default.
- Select text in a terminal and press **Ctrl+Shift+S** to save it. Right-click an item for run, paste, new tab, copy, edit, duplicate, favourite and delete. Drag items and folders to move them.

### Import and export

Use the **⋯** menu at the top of the library, or right-click a folder.

- **Export** the whole library, or one folder, to a `.shelltron` file (versioned JSON). Labels and tags travel by name, so the file merges into any library.
- **Import** a `.shelltron` file (or a `.shellcraft` or `.mytermlib` file from before the app was renamed) in one of two ways. Before anything changes, you see how many items each option adds, updates and skips.
  - **Merge into my library**: matches folders by name and items by ID, or by title in the same folder. A newer copy in the file replaces an older one.
  - **Import as a new folder**: adds everything as copies.
- **Markdown cheat sheet**: exports the library or a folder as a readable `.md` file grouped by folder.
- **Shell history**: pick commands from your bash, zsh, PowerShell or Git Bash history and save them as library commands. Lines already in the library are skipped.

The library is stored in `shelltron.db` (SQLite with full-text search) in the app's data folder. Set a master password to encrypt it (see [Master password](#master-password)).

## SSH

Save servers in the library next to your commands, or connect to one right away.

- **Connect:** double-click a server, or press **Ctrl+Shift+R** and type `user@host:port` (or part of a saved server's name). From that box, **Ctrl+Enter** saves the address to the library. SSH tabs show an `SSH` badge in the colour of the server's first label.
- **Sign in** the way OpenSSH does: ssh-agent (the Windows OpenSSH agent, Pageant, or `SSH_AUTH_SOCK`), a key file, keyboard-interactive (2FA codes), then password. Passwords, passphrases and codes are asked right in the terminal.
- **Keys stay on disk:** a server only stores the path to its private key file. Passwords and passphrases can be saved and never leave the main process. With a master password they are encrypted with it; without one, with your system keyring (Windows DPAPI, or the Secret Service keyring on Linux). With neither, Shelltron asks each time.
- **Host keys** are trusted on first use, like OpenSSH, and a changed key shows a loud warning and disconnects unless you type `replace`. Keys already in `~/.ssh/known_hosts` are trusted. Each server's editor can forget its key.
- **Jump hosts:** pick another saved server to connect through (chains of up to 5).
- **Per server:** a folder to start in and a command to run after login.
- **Keep-alive** every 15 seconds. When a connection drops, press Enter in the tab to reconnect. Splitting an SSH tab opens another session to the same server.
- **Import** servers from `~/.ssh/config` (⋯ menu): `HostName`, `User`, `Port`, `IdentityFile` and `ProxyJump` are read.
- **Run on servers:** right-click a command or a bash/sh/zsh script and choose **Run on servers...**. Each server runs it in its own tab of a new workspace and shows the exit code; press Enter afterwards for a shell there.
- Servers travel in `.shelltron` exports with their settings and saved port forwards, never with passwords.

## Files and tunnels

Press **Ctrl+Shift+U** (or **Files & tunnels** in the status bar) to open the side panel for the active SSH tab. It uses that tab's connection, so there is no second sign-in, and it stops when the tab disconnects.

- **Files (SFTP):** browse the server starting in your home folder, type a path, or right-click a folder and choose **cd here in the terminal**. Upload files or whole folders with the buttons or by dropping them from your file manager onto the list or onto a folder. Download files and folders (double-click a file, or select several), create folders, rename (F2), change permissions, copy a path, and delete (Del). Transfers show progress and can be cancelled; a cancelled transfer removes its partial file, and downloads never overwrite a local file (they get a ` (1)` suffix).
- **Tunnels:** local (`-L`), remote (`-R`) and dynamic SOCKS5 (`-D`) forwards. Fill in the form or paste an ssh option such as `-L 5433:db.internal:5432`. Forwards are saved with the server and can start whenever it connects; quick-connect sessions get temporary forwards. Each forward shows its state, the port it bound and how many connections are open. Click a running local forward's address to open it in your default browser. Binding to anything but localhost shows a warning.

## AI assistant

Press **Ctrl+Shift+A** (or **AI** in the status bar) for a chat sidebar that can read your terminals and run commands in them, local and SSH alike.

- **Use the AI CLI you already have.** Shelltron finds and drives the CLI you are signed in to: **Claude Code** (`claude -p`), **Codex** (`codex app-server`, the interface the Codex IDE extensions use), **Antigravity** (`agy acp`) or **Gemini CLI** (`gemini --acp`). They are found on your PATH and in the usual install folders (`~/.local/bin`, npm's global folder, `%APPDATA%\npm`, Bun, Volta, Scoop); set a path in AI settings if yours lives elsewhere.
- **Models and thinking levels:** when you pick a connection, Shelltron asks the CLI for its version, whether it is signed in, and the models and thinking levels it offers (Codex and Gemini/Antigravity list them; Claude Code offers its model aliases and `--effort` levels; endpoints list `/models`). Choose them right in the panel. If the CLI is not signed in, **Sign in** opens a terminal running its login command; the refresh button checks again.
- **Or a model endpoint:** any OpenAI-compatible URL, such as **Ollama** (`http://127.0.0.1:11434/v1`, set up by default), LM Studio, OpenAI, OpenRouter or DeepSeek. API keys are sealed like SSH passwords: with your master password, or with the system keyring.
- **Terminal tools:** the model gets `list_terminals`, `read_terminal`, `run_command`, `send_input` (text and keys like Ctrl+C) and `open_terminal`, served to the CLIs by a local MCP server on 127.0.0.1 with a per-chat token. The CLIs' own shell and file tools are off (Codex gets them as dynamic tools, with its own shell turned off and a read-only sandbox), so everything the model does happens in a terminal you can see.
- **Permissions:** **Ask first** (default; reading is free, each command shows Run / Always allow / Deny), **Run without asking**, or **Read only**.
- **Answers:** code blocks have Copy and "put in the active terminal" (pasted, not run). **New chat** starts over; otherwise each message continues the CLI's own session.
- **External AI clients (MCP):** optionally let Claude Code, Codex or any MCP client running elsewhere on this computer use your Shelltron terminals. AI settings shows the endpoint (`http://127.0.0.1:47821/mcp`) and a ready-made config with its token. The same permission setting applies.

## Master password

Click **Not protected** in the status bar (or the hint at the top of the library) to set a master password. Shelltron then encrypts the whole library file, and asks for the password when it starts.

- **What is encrypted:** the entire `shelltron.db` (SQLCipher format, AES-256), including commands, scripts, servers, port forwards and trusted host keys. Saved server passwords get a second layer: AES-256-GCM with a separate data key.
- **Keys:** the password goes through scrypt (N=2^17, r=8, p=1, random salt) to a 32-byte master key. The database key and the key that wraps the data key are derived from it. The salt and lock settings live in `vault.json` next to the database; it holds nothing secret.
- **Remember on this device:** stores the master key with your system keyring, so Shelltron opens without asking under your OS account. Not offered on Linux without a keyring.
- **Locking:** **Ctrl+Shift+K** or **Lock now** closes the database and wipes the keys from memory. It also locks after the computer has been idle for a chosen time (15 minutes by default) and when the computer sleeps or the screen locks. Terminals and SSH tabs keep running behind the lock screen.
- **Change or remove** the password from the same dialog. Removing it decrypts the file and moves saved passwords back to the system keyring (or forgets them if there is none).
- **No recovery:** a forgotten master password can't be reset. Keep a `.shelltron` export as a backup.

## Coming from ShellCraft or MyTerminal

Shelltron was called ShellCraft before, and MyTerminal before that. The first time Shelltron starts, it moves the old data folder (`%APPDATA%\ShellCraft` or `%APPDATA%\MyTerminal` on Windows, `~/.config/ShellCraft` or `~/.config/MyTerminal` on Linux) to `Shelltron`, so your library, master password settings, saved passwords and layout come along. If both old folders exist, the ShellCraft one is used. Close the old app first. On Linux, server passwords saved in the system keyring without a master password are filed under the old app name and may be asked for once more. Old `.shellcraft` and `.mytermlib` exports still import. The old install is a separate app; uninstall it from Windows Settings once Shelltron works. If you connected an outside AI client over MCP, its existing entry keeps working under the name it was added with. The `SHELLCRAFT_DISABLE_UPDATES` variable is now `SHELLTRON_DISABLE_UPDATES`.

## Updates

The installed Windows app keeps itself up to date from [GitHub Releases](https://github.com/myboxapp/myterminal/releases). It checks 15 seconds after it starts and every 6 hours, downloads a new version in the background, and shows **Restart to update to x.y.z** in the status bar. Click it to install now (open terminals close), or keep working: the update installs the next time you quit. Click the version number in the status bar to check right away.

The portable exe, development builds and Linux don't update themselves. Set `SHELLTRON_DISABLE_UPDATES=1` to turn checks off.

## Themes and fonts

Press **Ctrl+,** (or **Settings** in the status bar) to open Settings. Every change applies right away, to all open terminals and every window.

- **App theme:** System (follows your OS light/dark setting), Dark, Light, or **Match terminal**, which paints the whole app in the terminal colour scheme. The status bar's Dark/Light button switches quickly.
- **Terminal colour scheme:** Match app (Shelltron Dark or Light), One Dark, Dracula, Nord, Tokyo Night, Gruvbox Dark and Light, Solarized Dark and Light, Monokai, or **Custom**: start from any scheme and pick each of the 21 colours.
- **Font:** any installed font (installed monospace fonts are suggested), size, line height and letter spacing. **Ctrl+= / Ctrl+- / Ctrl+0** change the size too.
- **Cursor:** bar, block or underline, blinking or not.
- **Interface text size** scales the sidebar, tab bars, side panels, status bar and dialogs without touching the terminal text.
- **More settings** links to AI assistant settings, the master password, update checks and keyboard shortcuts.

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
| Ctrl+= / Ctrl+- / Ctrl+0    | Terminal text size up / down / reset                                   |
| Ctrl+Shift+P                | Command palette (search and run saved items)                           |
| Ctrl+Shift+L                | Search the library in the sidebar                                      |
| Ctrl+Shift+S                | Save the terminal selection (or a new item) to the library             |
| Ctrl+Shift+R                | Connect to a server (SSH quick connect)                                |
| Ctrl+Shift+U                | Files and tunnels panel for the SSH tab                                |
| Ctrl+Shift+K                | Lock the library (with a master password set)                          |
| Ctrl+Shift+A                | AI assistant                                                           |
| Ctrl+,                      | Settings (themes, fonts, cursor)                                       |

Plain Ctrl+letter keys always go to the shell. Right-click copies the selection or pastes. Ctrl+click opens a link. Drag tabs to reorder them or move them to another pane, and drag workspaces to reorder them. Double-click a workspace to rename it.

## Planned features

- Workspaces in a sidebar, recursive split panes, and tabs in every pane
- Local shells: cmd and PowerShell on Windows; bash, sh and zsh on Linux
- SSH with key files, ssh-agent or password; jump hosts; SFTP panel; saved port forwards
- Library of commands, snippets, scripts and servers with folders, coloured labels and optional tags
- Full-text search, `{{variables}}`, and bookmark-style export and import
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

- `src/main`: Electron main process. Owns windows, IPC handlers, shells (node-pty), SSH sessions, SFTP and tunnels (ssh2, in `src/main/ssh`) and the library database (better-sqlite3-multiple-ciphers with FTS5).
- `src/preload`: a small typed bridge exposed to the UI as `window.api`.
- `src/renderer`: the Vue 3 UI. It has no Node.js access.
- `src/shared`: types and the IPC contract shared by all three.

Every IPC channel is declared once in `src/shared/ipc-contract.ts` with zod schemas. Main validates each request and response. The preload only forwards channels on that list. Renderers run with `sandbox`, `contextIsolation` and no `nodeIntegration`. A strict Content-Security-Policy applies, and packaged builds turn off the Electron fuses that allow running as Node or attaching an inspector.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under the [MIT licence](LICENSE).
