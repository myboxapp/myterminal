import ssh2 from 'ssh2'

const { utils } = ssh2

/**
 * An ed25519 key pair that ssh2 can read back. ssh2's generator writes a key
 * its own parser rejects ("Malformed OpenSSH private key") about 3 times in
 * 1000, which made SSH tests fail at random, so keep the first one that parses.
 */
export function generateEd25519(encryption?: {
  passphrase: string
  cipher: string
  rounds: number
}): { private: string; public: string } {
  for (;;) {
    const key = utils.generateKeyPairSync('ed25519', encryption ?? {})
    if (!(utils.parseKey(key.private, encryption?.passphrase) instanceof Error)) return key
  }
}
