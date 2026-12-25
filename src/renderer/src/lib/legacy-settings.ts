/** Prefixes used under the app's earlier names, newest first so newer values win. */
const LEGACY_PREFIXES = ['shellcraft.', 'myterminal.']

/**
 * Renames settings saved by ShellCraft or MyTerminal (the app's earlier names) so
 * the stores find them. Runs before any store reads localStorage.
 */
export function migrateLegacySettings(storage: Storage = localStorage): void {
  const keys: string[] = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key !== null) keys.push(key)
  }
  for (const prefix of LEGACY_PREFIXES) {
    for (const key of keys.filter((k) => k.startsWith(prefix))) {
      const next = `shelltron.${key.slice(prefix.length)}`
      const value = storage.getItem(key)
      if (value !== null && storage.getItem(next) === null) storage.setItem(next, value)
      storage.removeItem(key)
    }
  }
}
