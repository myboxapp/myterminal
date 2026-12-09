# Stubs

Local stand-ins for optional native dependencies that ShellCraft does not need.

- `cpu-features`: optional dependency of `ssh2`, used only to pick a preferred
  cipher order. It is a native (nan) addon that would have to be rebuilt for
  Electron on every platform. ssh2 works without it, so `package.json` overrides
  it with this stub, which throws on load.
