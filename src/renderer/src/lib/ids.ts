/** Short random id, safe for IPC session ids (`[A-Za-z0-9_-]`). */
export function newId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9))
  const body = Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('')
  return `${prefix}_${body}`
}
