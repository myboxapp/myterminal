/**
 * Renames settings saved by MyTerminal (before the rename to ShellCraft) so the
 * stores find them. Runs before any store reads localStorage.
 */
export function migrateLegacySettings(storage: Storage = localStorage): void {
  const legacy: string[] = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key?.startsWith('myterminal.')) legacy.push(key)
  }
  for (const key of legacy) {
    const next = `shellcraft.${key.slice('myterminal.'.length)}`
    const value = storage.getItem(key)
    if (value !== null && storage.getItem(next) === null) storage.setItem(next, value)
    storage.removeItem(key)
  }
}
