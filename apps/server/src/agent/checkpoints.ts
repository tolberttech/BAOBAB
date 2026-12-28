import type { FileChange } from '@baobab/protocol';
import type { Db } from '../db.ts';
import { UserError } from '../errors.ts';
import { hashOf, type Files } from '../workspace/files.ts';
import { contentNow, type Difference } from './snapshots.ts';

interface Row { id: number; run_id: string; path: string; before: Uint8Array | null; after_hash: string | null; undone: number; mode: number | null }

/** Keeps every file as it was before the AI first touched it in a run, so each change can be undone. */
export class Checkpoints {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }

  /** Call before a change. Only the first version in a run is kept. */
  async before(files: Files, conversationId: string, runId: string, path: string) {
    const data = await files.readRaw(path);
    this.db.prepare('INSERT OR IGNORE INTO checkpoints (run_id, conversation_id, path, before, after_hash, mode) VALUES (?, ?, ?, ?, ?, ?)').run(runId, conversationId, path, data, data && hashOf(data), data && await files.modeOf(path));
  }
  /** Records a change that already happened, made by a command. */
  async changed(files: Files, conversationId: string, runId: string, { path, before, mode }: Difference) {
    const now = await contentNow(files, path), after = now && hashOf(now);
    this.db.prepare(`INSERT INTO checkpoints (run_id, conversation_id, path, before, after_hash, mode) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (run_id, path) DO UPDATE SET after_hash = excluded.after_hash, undone = 0`).run(runId, conversationId, path, before, after, mode);
  }
  /** Call after a change, so undo can tell whether someone else has edited the file since. */
  async after(files: Files, runId: string, path: string) {
    const data = await files.readRaw(path);
    this.db.prepare('UPDATE checkpoints SET after_hash = ?, undone = 0 WHERE run_id = ? AND path = ?').run(data && hashOf(data), runId, path);
  }
  list(conversationId: string): FileChange[] {
    return (this.db.prepare('SELECT * FROM checkpoints WHERE conversation_id = ? ORDER BY id').all(conversationId) as unknown as Row[])
      .filter((r) => (r.before ? hashOf(Buffer.from(r.before)) : null) !== r.after_hash)
      .map((r) => ({ runId: r.run_id, path: r.path, undone: Boolean(r.undone), kind: r.before === null ? 'created' : r.after_hash === null ? 'deleted' : 'modified' }));
  }
  private row(conversationId: string, runId: string, path: string): Row {
    const row = this.db.prepare('SELECT * FROM checkpoints WHERE conversation_id = ? AND run_id = ? AND path = ?').get(conversationId, runId, path) as unknown as Row | undefined;
    if (!row) throw new UserError('That change is not recorded.', 404, 'not_found');
    return row;
  }
  original(conversationId: string, runId: string, path: string): string {
    const { before } = this.row(conversationId, runId, path);
    return before ? Buffer.from(before).toString('utf8') : '';
  }
  async undo(files: Files, conversationId: string, runId: string, path: string, force = false) {
    const row = this.row(conversationId, runId, path);
    if (row.undone) return;
    const now = await files.readRaw(path);
    if (!force && (now && hashOf(now)) !== row.after_hash) throw new UserError(`"${path}" was changed again after Grandpa’s edit. Undoing would also remove the newer change.`, 409, 'conflict');
    if (row.before) await files.writeRaw(path, Buffer.from(row.before), row.mode);
    else if (now) await files.trash(path);
    this.db.prepare('UPDATE checkpoints SET undone = 1 WHERE id = ?').run(row.id);
  }
}
