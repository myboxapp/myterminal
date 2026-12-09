import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  scrypt,
  timingSafeEqual
} from 'node:crypto'

/**
 * Key handling for the master password.
 *
 *   master password --scrypt(salt)--> master key (32 bytes, kept in memory while unlocked)
 *   master key --HKDF "db"-->   database key  (SQLCipher raw key; the whole file is encrypted)
 *   master key --HKDF "wrap"--> wrapping key  (AES-256-GCM over the data key)
 *   data key (random, stored wrapped inside the database) --> AES-256-GCM over each saved secret
 *
 * Changing the password re-keys the database and re-wraps the data key; secrets
 * themselves are not touched.
 */

export const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16

export interface KdfParams {
  name: 'scrypt'
  /** CPU/memory cost (power of two). */
  N: number
  r: number
  p: number
  /** Base64, 16 random bytes. */
  salt: string
}

/** OWASP-recommended scrypt cost: about 128 MiB and a few hundred ms per unlock. */
export const DEFAULT_SCRYPT = { N: 2 ** 17, r: 8, p: 1 } as const

export function newKdfParams(
  cost: { N: number; r: number; p: number } = DEFAULT_SCRYPT
): KdfParams {
  return { name: 'scrypt', ...cost, salt: randomBytes(16).toString('base64') }
}

export function deriveMasterKey(password: string, params: KdfParams): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize('NFC'),
      Buffer.from(params.salt, 'base64'),
      KEY_BYTES,
      { N: params.N, r: params.r, p: params.p, maxmem: 256 * params.N * params.r + 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key))
    )
  })
}

// The 'myterminal/...' labels below predate the rename to ShellCraft. They are part of
// how existing encrypted libraries were made: changing them would lock users out.
function subkey(masterKey: Buffer, purpose: 'db' | 'wrap'): Buffer {
  return Buffer.from(
    hkdfSync('sha256', masterKey, Buffer.alloc(0), `myterminal/${purpose}/v1`, KEY_BYTES)
  )
}

/** SQLCipher raw key literal for `PRAGMA key` / `PRAGMA rekey` (skips SQLCipher's own KDF). */
export function databaseKey(masterKey: Buffer): string {
  const key = subkey(masterKey, 'db')
  const literal = `x'${key.toString('hex')}'`
  key.fill(0)
  return literal
}

/** AES-256-GCM. Output: iv (12) | tag (16) | ciphertext. `aad` binds the blob to its purpose. */
export function encrypt(key: Buffer, plain: Buffer, aad: string): Buffer {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(aad, 'utf8'))
  const body = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body])
}

/** Throws if the key is wrong or the blob was changed. */
export function decrypt(key: Buffer, blob: Buffer, aad: string): Buffer {
  if (blob.length < IV_BYTES + TAG_BYTES) throw new Error('Encrypted value is too short')
  const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(0, IV_BYTES))
  decipher.setAAD(Buffer.from(aad, 'utf8'))
  decipher.setAuthTag(blob.subarray(IV_BYTES, IV_BYTES + TAG_BYTES))
  return Buffer.concat([decipher.update(blob.subarray(IV_BYTES + TAG_BYTES)), decipher.final()])
}

export function wrapDataKey(masterKey: Buffer, dataKey: Buffer): Buffer {
  const wrapKey = subkey(masterKey, 'wrap')
  try {
    return encrypt(wrapKey, dataKey, 'myterminal/data-key')
  } finally {
    wrapKey.fill(0)
  }
}

export function unwrapDataKey(masterKey: Buffer, wrapped: Buffer): Buffer {
  const wrapKey = subkey(masterKey, 'wrap')
  try {
    return decrypt(wrapKey, wrapped, 'myterminal/data-key')
  } finally {
    wrapKey.fill(0)
  }
}

export function newDataKey(): Buffer {
  return randomBytes(KEY_BYTES)
}

export function sameKey(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b)
}
