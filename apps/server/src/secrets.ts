import crypto from 'node:crypto';
import path from 'node:path';
import { privateFile } from './config.ts';
import type { Db } from './db.ts';

/**
 * API keys and tokens, encrypted at rest with AES-256-GCM.
 * The master key is BAOBAB_MASTER_KEY (64 hex digits) or a file only this user can read. The file protects a copied or
 * leaked database; it does not protect against another program running as the same user.
 */
export class Secrets {
  private readonly db: Db;
  private readonly key: Buffer;
  constructor(db: Db, dataDir: string, envKey = process.env.BAOBAB_MASTER_KEY) {
    this.db = db;
    const hex = envKey || privateFile(path.join(dataDir, 'master.key'), () => crypto.randomBytes(32).toString('hex'));
    if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('BAOBAB_MASTER_KEY must be 64 hexadecimal digits (32 bytes).');
    this.key = Buffer.from(hex, 'hex');
  }
  set(name: string, value: string) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(name)); // a sealed value cannot be moved to another name
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const sealed = Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    this.db.prepare('INSERT INTO secrets (name, sealed) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET sealed = excluded.sealed').run(name, sealed);
  }
  get(name: string): string | null {
    const row = this.db.prepare('SELECT sealed FROM secrets WHERE name = ?').get(name) as { sealed: string } | undefined;
    if (!row) return null;
    const raw = Buffer.from(row.sealed, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(name));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  }
  has(name: string) { return Boolean(this.db.prepare('SELECT 1 FROM secrets WHERE name = ?').get(name)); }
  delete(name: string) { this.db.prepare('DELETE FROM secrets WHERE name = ?').run(name); }
}
