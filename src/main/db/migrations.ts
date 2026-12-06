import type Database from 'better-sqlite3-multiple-ciphers'

interface Migration {
  version: number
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
  }
]

export const LATEST_VERSION = migrations.at(-1)?.version ?? 0

export function migrate(db: Database.Database): void {
  const current = db.pragma('user_version', { simple: true }) as number
  if (current > LATEST_VERSION) {
    throw new Error(
      `Library database is from a newer MyTerminal (schema ${current}, this build knows ${LATEST_VERSION}).`
    )
  }
  for (const migration of migrations) {
    if (migration.version <= current) continue
    db.transaction(() => {
      migration.up(db)
      db.pragma(`user_version = ${migration.version}`)
    })()
  }
}
