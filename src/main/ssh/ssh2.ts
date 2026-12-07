import { createRequire } from 'node:module'
import { join } from 'node:path'
import { app } from 'electron'

type Ssh2 = typeof import('ssh2')

/**
 * Loads ssh2. In the installed app it is loaded from `app.asar.unpacked`, so
 * ssh2's Pageant helper (`util/pagent.exe`, which it spawns by a path relative
 * to its own files) is a real file on disk; programs inside an asar archive
 * can't be spawned. electron-builder.yml unpacks ssh2 and its dependencies.
 */
function load(): Ssh2 {
  const require = createRequire(import.meta.url)
  if (app.isPackaged) {
    return require(join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'ssh2')) as Ssh2
  }
  return require('ssh2') as Ssh2
}

export const ssh2 = load()
