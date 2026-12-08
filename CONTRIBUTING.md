# Contributing

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Getting started

1. Fork the repo and create a branch from `main`.
2. Run `npm install`, then `npm run dev`.
3. Before opening a pull request, run `npm run lint`, `npm run typecheck`, `npm test` and `npm run build`.

## Guidelines

- Keep pull requests focused on one change.
- Anything the UI needs from the OS goes through a channel in `src/shared/ipc-contract.ts`. Never expose Node.js or `ipcRenderer` directly to the renderer.
- Never log or send secrets (passwords, passphrases, key contents) to the renderer.
- Add or update tests for behaviour you change.
- Code is formatted with Prettier (`npm run format`).

## Releasing

1. Bump `version` in `package.json` (and `package-lock.json`, e.g. `npm version 0.2.0 --no-git-tag-version`) and merge it to `main`.
2. Tag that commit and push the tag: `git tag v0.2.0 && git push origin v0.2.0`.
3. The **Release** workflow checks the tag matches `package.json`, builds the Windows installer and portable exe, and publishes them with `latest.yml` to a GitHub Release. Installed apps pick it up within 6 hours or on their next start.

Releases are published, not drafts, because the updater ignores drafts. Edit the release notes on GitHub afterwards if you like.

## Reporting security issues

Please don't open a public issue for security problems. Use GitHub's private vulnerability reporting on this repository instead.
