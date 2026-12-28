import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Each entry runs once, in order. Never edit a released entry: add a new one. */
const MIGRATIONS = [
  `
  CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE, last_opened INTEGER NOT NULL);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE secrets (name TEXT PRIMARY KEY, sealed TEXT NOT NULL);
  CREATE TABLE conversations (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title TEXT NOT NULL, system TEXT NOT NULL, plan TEXT NOT NULL DEFAULT '[]', context TEXT, updated INTEGER NOT NULL);
  CREATE INDEX conversations_by_workspace ON conversations(workspace_id, updated DESC);
  CREATE TABLE messages (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (conversation_id, seq));
  CREATE TABLE checkpoints (
    id INTEGER PRIMARY KEY, run_id TEXT NOT NULL, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    path TEXT NOT NULL, before BLOB, after_hash TEXT, undone INTEGER NOT NULL DEFAULT 0, UNIQUE (run_id, path));
  CREATE TABLE usage (
    id INTEGER PRIMARY KEY, time INTEGER NOT NULL, day TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cost_usd REAL, estimated INTEGER NOT NULL);
  CREATE INDEX usage_by_day ON usage(day);
  CREATE TABLE audit (
    id INTEGER PRIMARY KEY, time INTEGER NOT NULL, workspace_id TEXT, actor TEXT NOT NULL, action TEXT NOT NULL,
    target TEXT NOT NULL, outcome TEXT NOT NULL);
  CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
  CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
  `,
  // Whether the file could be run as a program, and by whom.
  'ALTER TABLE checkpoints ADD COLUMN mode INTEGER',
];

export type Db = DatabaseSync;

export function openDb(dataDir: string): Db {
  const db = new DatabaseSync(path.join(dataDir, 'baobab.db'));
  // WAL with synchronous=NORMAL survives a sudden power cut without corrupting the database.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  if (version > MIGRATIONS.length) throw new Error('This data folder was made by a newer Baobab Studio. Update Baobab Studio to open it.');
  for (let i = version; i < MIGRATIONS.length; i++) {
    transaction(db, () => { db.exec(MIGRATIONS[i]!); db.exec(`PRAGMA user_version = ${i + 1}`); });
  }
  return db;
}

export function transaction<T>(db: Db, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try { const result = work(); db.exec('COMMIT'); return result; } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export class Settings {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }
  get<T>(key: string, fallback: T): T {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : fallback;
  }
  set(key: string, value: unknown) {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  }
}
