import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { codeOf } from '../errors.ts';
import type { Files } from '../workspace/files.ts';
import { walkFiles, type IgnoreRules } from '../workspace/walk.ts';

const LIMITS = { fileBytes: 20 * 1024 * 1024, totalBytes: 300 * 1024 * 1024, files: 50_000 };

/** `copy` is null when the file is too large, or cannot be read. */
interface Entry { stamp: string; mode: number; copy: string | null }
interface Kept { entries: Map<string, Entry>; open: Set<Snapshot>; last: Promise<unknown> }
export interface Snapshot { root: string; entries: Map<string, Entry>; rules: IgnoreRules; complete: boolean; byOthers: Set<string> }
export interface Difference { path: string; before: Buffer | null; mode: number | null }

/** The change time cannot be set by a program, so a file that was changed and dressed up as old is still noticed. */
const look = async (file: string) => {
  const s = await fs.lstat(file, { bigint: true }).catch(() => null);
  return s?.isFile() ? { stamp: `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`, size: Number(s.size), mode: Number(s.mode) & 0o777 } : null;
};

/**
 * Copies of the project's files from just before a command, to find out what the command changed and to undo it.
 * Only files that changed since the last command are copied again. Files that git ignores, and dependencies, are left out.
 */
export class Snapshots {
  private readonly dir: string;
  private readonly limits: typeof LIMITS;
  private readonly projects = new Map<string, Kept>();
  constructor(dir: string, limits: Partial<typeof LIMITS> = {}) { this.dir = path.join(dir, String(process.pid)); this.limits = { ...LIMITS, ...limits }; }

  /** Deletes what a program that was cut off left behind. One that is still running keeps its copies. */
  static async clean(dir: string) {
    for (const name of await fs.readdir(dir).catch(() => [])) {
      try { process.kill(Number(name), 0); } catch (error) { if (codeOf(error) !== 'EPERM') await fs.rm(path.join(dir, name), { recursive: true, force: true }); }
    }
  }
  /** Copies are only useful while the program runs: what a command changed is kept in the database. */
  async clear() { this.projects.clear(); await fs.rm(this.dir, { recursive: true, force: true }); }

  /** Null when the project has too many files to look through. Call `close` when done. */
  take(root: string): Promise<Snapshot | null> {
    const kept = this.projects.get(root) ?? { entries: new Map(), open: new Set(), last: Promise.resolve() };
    this.projects.set(root, kept);
    const next = kept.last.then(() => this.copy(root, kept)); // one at a time for each project
    kept.last = next.catch(() => {});
    return next;
  }
  private async copy(root: string, kept: Kept): Promise<Snapshot | null> {
    const entries = new Map<string, Entry>(), rules: IgnoreRules = new Map();
    let total = 0, complete = true;
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    for await (const rel of walkFiles(root, '', rules)) {
      if (entries.size >= this.limits.files) return null;
      const file = path.join(root, rel), before = kept.entries.get(rel);
      let now = await look(file), copy: string | null = null;
      if (!now) continue;
      if (now.size <= this.limits.fileBytes && total + now.size <= this.limits.totalBytes) {
        total += now.size;
        if (before?.copy && before.stamp === now.stamp) copy = before.copy;
        else for (let attempt = 0; attempt < 3 && !copy; attempt++) {
          const target = path.join(this.dir, crypto.randomUUID()), stamp = now!.stamp;
          const done = await fs.copyFile(file, target, fs.constants.COPYFILE_FICLONE).then(() => fs.chmod(target, 0o600)).then(() => true, () => false);
          now = (await look(file)) ?? now;
          if (done && now!.stamp === stamp) copy = target; else await fs.rm(target, { force: true }); // it was being written
        }
      }
      if (!copy) complete = false;
      entries.set(rel, { stamp: now!.stamp, mode: now!.mode, copy });
    }
    if (!kept.open.size) {
      const used = new Set([...entries.values()].map((e) => e.copy));
      for (const e of kept.entries.values()) if (e.copy && !used.has(e.copy)) await fs.rm(e.copy, { force: true });
      kept.entries = entries;
    } else kept.entries = new Map([...kept.entries, ...entries]); // copies still in use stay listed until the next quiet moment
    const snapshot: Snapshot = { root, entries, rules, complete, byOthers: new Set() };
    kept.open.add(snapshot);
    return snapshot;
  }
  close(snapshot: Snapshot) { this.projects.get(snapshot.root)?.open.delete(snapshot); }

  /** The person changed this file or folder in the editor. It is not something a running command did. */
  changedByPerson(root: string, rel: string) { for (const s of this.projects.get(root)?.open ?? []) s.byOthers.add(rel); }

  /** Everything that is different now, and whether something changed that there is no copy of. */
  async differences(snapshot: Snapshot, each: (d: Difference) => Promise<void>): Promise<{ missed: boolean }> {
    const { root, entries, rules, byOthers } = snapshot;
    const others = (rel: string) => [...byOthers].some((p) => rel === p || rel.startsWith(`${p}/`));
    let missed = false;
    for (const [rel, entry] of entries) {
      const now = await look(path.join(root, rel));
      if (now?.stamp === entry.stamp || others(rel)) continue;
      if (!entry.copy) { missed = true; continue; }
      const before = await fs.readFile(entry.copy);
      if (now?.size === before.length && before.equals(await fs.readFile(path.join(root, rel)))) continue;
      await each({ path: rel, before, mode: entry.mode });
    }
    // The ignore rules from before the command apply, so changing .gitignore cannot make old files look new.
    let count = 0;
    for await (const rel of walkFiles(root, '', rules)) {
      if (entries.has(rel) || others(rel)) continue;
      const now = await look(path.join(root, rel));
      if (!now) continue;
      if (now.size > this.limits.fileBytes || ++count > 5000) { missed = true; continue; }
      await each({ path: rel, before: null, mode: null });
    }
    return { missed };
  }
}
/** The content a checkpoint compares with later. Anything that is no longer a plain file inside the project counts as gone. */
export const contentNow = (files: Files, rel: string) => files.readRaw(rel).catch(() => null);
