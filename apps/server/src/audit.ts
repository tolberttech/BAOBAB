import type { AuditEntry } from '@baobab/protocol';
import type { Db } from './db.ts';

export class Audit {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }
  record(entry: { workspaceId?: string | null; actor: string; action: string; target: string; outcome: string }) {
    this.db.prepare('INSERT INTO audit (time, workspace_id, actor, action, target, outcome) VALUES (?, ?, ?, ?, ?, ?)')
      .run(Date.now(), entry.workspaceId ?? null, entry.actor, entry.action, entry.target.slice(0, 2000), entry.outcome.slice(0, 500));
  }
  list(workspaceId: string, limit = 200): AuditEntry[] {
    return this.db.prepare('SELECT id, time, actor, action, target, outcome FROM audit WHERE workspace_id = ? ORDER BY id DESC LIMIT ?').all(workspaceId, limit) as unknown as AuditEntry[];
  }
}
