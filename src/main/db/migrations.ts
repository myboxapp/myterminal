import type Database from 'better-sqlite3-multiple-ciphers'

interface Migration {
  version: number
  /** Rebuilds a table that others reference: foreign keys are checked after, not during. */
  foreignKeysOff?: boolean
  up: (db: Database.Database) => void
}

/** Append-only. Never edit a migration that has shipped; add a new one. */
const migrations: Migration[] = [
  {
    version: 1,
    up: (db) => {
      db.exec(`
        CREATE TABLE folders (
          id          TEXT PRIMARY KEY,
          parent_id   TEXT REFERENCES folders(id) ON DELETE CASCADE,
          name        TEXT NOT NULL,
          sort_order  INTEGER NOT NULL DEFAULT 0,
          created_at  INTEGER NOT NULL,
          updated_at  INTEGER NOT NULL
        );
        CREATE INDEX folders_parent ON folders(parent_id);

        -- Commands, snippets and scripts share one table so they share folders,
        -- labels, tags and search.
        CREATE TABLE items (
          id           TEXT PRIMARY KEY,
          kind         TEXT NOT NULL CHECK (kind IN ('command', 'snippet', 'script')),
          folder_id    TEXT REFERENCES folders(id) ON DELETE CASCADE,
          title        TEXT NOT NULL,
          body         TEXT NOT NULL DEFAULT '',
          description  TEXT NOT NULL DEFAULT '',
          language     TEXT CHECK (language IN ('powershell', 'cmd', 'bash', 'sh', 'zsh')),
          is_favorite  INTEGER NOT NULL DEFAULT 0,
          use_count    INTEGER NOT NULL DEFAULT 0,
          last_used_at INTEGER,
          sort_order   INTEGER NOT NULL DEFAULT 0,
          created_at   INTEGER NOT NULL,
          updated_at   INTEGER NOT NULL
        );
        CREATE INDEX items_folder ON items(folder_id);

        CREATE TABLE labels (
          id         TEXT PRIMARY KEY,
          name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
          color      TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE tags (
          id    TEXT PRIMARY KEY,
          name  TEXT NOT NULL UNIQUE COLLATE NOCASE,
          color TEXT NOT NULL
        );

        CREATE TABLE item_labels (
          item_id  TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
          label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
          PRIMARY KEY (item_id, label_id)
        );
        CREATE INDEX item_labels_label ON item_labels(label_id);

        CREATE TABLE item_tags (
          item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
          tag_id  TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
          PRIMARY KEY (item_id, tag_id)
        );
        CREATE INDEX item_tags_tag ON item_tags(tag_id);

        CREATE TABLE settings (
          key   TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        -- Full-text index, maintained by the repository on every write.
        CREATE VIRTUAL TABLE item_search USING fts5(
          item_id UNINDEXED,
          title,
          body,
          description,
          labels,
          tags,
          tokenize = 'unicode61 remove_diacritics 2'
        );
      `)

      const insert = db.prepare(
        'INSERT INTO labels (id, name, color, sort_order) VALUES (?, ?, ?, ?)'
      )
      const defaults: [string, string, string][] = [
        ['lbl_prod', 'prod', 'red'],
        ['lbl_staging', 'staging', 'amber'],
        ['lbl_dev', 'dev', 'green'],
        ['lbl_dangerous', 'dangerous', 'purple']
      ]
      defaults.forEach(([id, name, color], i) => insert.run(id, name, color, i))
    }
  },
  {
    // SSH servers become a fourth item kind, so they share folders, labels, tags
    // and search. Their connection settings live in `servers`.
    version: 2,
    foreignKeysOff: true,
    up: (db) => {
      db.exec(`
        CREATE TABLE items_v2 (
          id           TEXT PRIMARY KEY,
          kind         TEXT NOT NULL CHECK (kind IN ('command', 'snippet', 'script', 'server')),
          folder_id    TEXT REFERENCES folders(id) ON DELETE CASCADE,
          title        TEXT NOT NULL,
          body         TEXT NOT NULL DEFAULT '',
          description  TEXT NOT NULL DEFAULT '',
          language     TEXT CHECK (language IN ('powershell', 'cmd', 'bash', 'sh', 'zsh')),
          is_favorite  INTEGER NOT NULL DEFAULT 0,
          use_count    INTEGER NOT NULL DEFAULT 0,
          last_used_at INTEGER,
          sort_order   INTEGER NOT NULL DEFAULT 0,
          created_at   INTEGER NOT NULL,
          updated_at   INTEGER NOT NULL
        );
        INSERT INTO items_v2 SELECT id, kind, folder_id, title, body, description, language,
          is_favorite, use_count, last_used_at, sort_order, created_at, updated_at FROM items;
        DROP TABLE items;
        ALTER TABLE items_v2 RENAME TO items;
        CREATE INDEX items_folder ON items(folder_id);

        -- Passwords and key passphrases, encrypted with the OS keyring (Electron
        -- safeStorage) until the master password arrives. Never sent to a renderer.
        CREATE TABLE secrets (
          id         TEXT PRIMARY KEY,
          scheme     TEXT NOT NULL,
          data       BLOB NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE servers (
          item_id         TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
          host            TEXT NOT NULL,
          port            INTEGER NOT NULL DEFAULT 22,
          username        TEXT NOT NULL,
          auth_method     TEXT NOT NULL DEFAULT 'auto'
                          CHECK (auth_method IN ('auto', 'key', 'agent', 'password')),
          key_path        TEXT,
          jump_server_id  TEXT REFERENCES items(id) ON DELETE SET NULL,
          default_dir     TEXT NOT NULL DEFAULT '',
          startup_command TEXT NOT NULL DEFAULT '',
          secret_id       TEXT REFERENCES secrets(id) ON DELETE SET NULL
        );
        CREATE INDEX servers_jump ON servers(jump_server_id);
        CREATE TRIGGER servers_drop_secret AFTER DELETE ON servers
          WHEN OLD.secret_id IS NOT NULL
          BEGIN DELETE FROM secrets WHERE id = OLD.secret_id; END;

        -- Host keys seen and trusted (trust on first use).
        CREATE TABLE known_hosts (
          host          TEXT NOT NULL COLLATE NOCASE,
          port          INTEGER NOT NULL,
          key_type      TEXT NOT NULL,
          key_data      TEXT NOT NULL,
          fingerprint   TEXT NOT NULL,
          first_seen_at INTEGER NOT NULL,
          PRIMARY KEY (host, port, key_type)
        );
      `)
    }
  },
  {
    // Saved port forwards (ssh -L / -R / -D), per server.
    version: 3,
    up: (db) => {
      db.exec(`
        CREATE TABLE port_forwards (
          id          TEXT PRIMARY KEY,
          server_id   TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
          name        TEXT NOT NULL DEFAULT '',
          type        TEXT NOT NULL CHECK (type IN ('local', 'remote', 'dynamic')),
          bind_host   TEXT NOT NULL DEFAULT '127.0.0.1',
          bind_port   INTEGER NOT NULL,
          target_host TEXT,
          target_port INTEGER,
          auto_start  INTEGER NOT NULL DEFAULT 0,
          sort_order  INTEGER NOT NULL DEFAULT 0,
          created_at  INTEGER NOT NULL,
          updated_at  INTEGER NOT NULL
        );
        CREATE INDEX port_forwards_server ON port_forwards(server_id);
      `)
    }
  },
  {
    // Master password: the data key that encrypts `secrets`, wrapped with a key
    // derived from the master password (see src/main/vault). Empty without one.
    version: 4,
    up: (db) => {
      db.exec(`
        CREATE TABLE vault_keys (
          name       TEXT PRIMARY KEY,
          value      BLOB NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `)
    }
  },
  {
    // AI prompts and workflows become a fifth item kind. Their steps and model
    // choice live in `prompts`; the item body holds the steps' text for search.
    version: 5,
    foreignKeysOff: true,
    up: (db) => {
      db.exec(`
        CREATE TABLE items_v5 (
          id           TEXT PRIMARY KEY,
          kind         TEXT NOT NULL
                       CHECK (kind IN ('command', 'snippet', 'script', 'server', 'prompt')),
          folder_id    TEXT REFERENCES folders(id) ON DELETE CASCADE,
          title        TEXT NOT NULL,
          body         TEXT NOT NULL DEFAULT '',
          description  TEXT NOT NULL DEFAULT '',
          language     TEXT CHECK (language IN ('powershell', 'cmd', 'bash', 'sh', 'zsh')),
          is_favorite  INTEGER NOT NULL DEFAULT 0,
          use_count    INTEGER NOT NULL DEFAULT 0,
          last_used_at INTEGER,
          sort_order   INTEGER NOT NULL DEFAULT 0,
          created_at   INTEGER NOT NULL,
          updated_at   INTEGER NOT NULL
        );
        INSERT INTO items_v5 SELECT id, kind, folder_id, title, body, description, language,
          is_favorite, use_count, last_used_at, sort_order, created_at, updated_at FROM items;
        DROP TABLE items;
        ALTER TABLE items_v5 RENAME TO items;
        CREATE INDEX items_folder ON items(folder_id);

        CREATE TABLE prompts (
          item_id       TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
          connection_id TEXT,
          model         TEXT NOT NULL DEFAULT '',
          effort        TEXT NOT NULL DEFAULT '',
          new_chat      INTEGER NOT NULL DEFAULT 0,
          steps         TEXT NOT NULL
        );
      `)
    }
  }
]

export const LATEST_VERSION = migrations.at(-1)?.version ?? 0

/** Brings the schema up to `target` (the latest version unless a test asks for less). */
export function migrate(db: Database.Database, target = LATEST_VERSION): void {
  const current = db.pragma('user_version', { simple: true }) as number
  if (current > LATEST_VERSION) {
    throw new Error(
      `Library database is from a newer ShellCraft (schema ${current}, this build knows ${LATEST_VERSION}).`
    )
  }
  for (const migration of migrations) {
    if (migration.version <= current || migration.version > target) continue
    // PRAGMA foreign_keys is a no-op inside a transaction, so toggle it outside.
    const restoreForeignKeys =
      migration.foreignKeysOff && db.pragma('foreign_keys', { simple: true })
    if (restoreForeignKeys) db.pragma('foreign_keys = OFF')
    try {
      db.transaction(() => {
        migration.up(db)
        const broken = db.pragma('foreign_key_check') as unknown[]
        if (broken.length > 0) {
          throw new Error(`Migration ${migration.version} left ${broken.length} broken references`)
        }
        db.pragma(`user_version = ${migration.version}`)
      })()
    } finally {
      if (restoreForeignKeys) db.pragma('foreign_keys = ON')
    }
  }
}
