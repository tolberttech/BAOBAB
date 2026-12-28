import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FileContent, FileEntry, UnreadableFile } from '@baobab/protocol';
import { UserError, codeOf } from '../errors.ts';
import { cleanRelative, isGitInternal, resolveInside } from './paths.ts';
import { ALWAYS_SKIP, walkFiles } from './walk.ts';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const hashOf = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex').slice(0, 32);

const gitInternal = () => new UserError('Git’s own files cannot be changed here.', 403, 'git_internal');
const missing = (rel: string) => new UserError(`"${rel}" does not exist.`, 404, 'not_found');

/** File operations for one project. Every path is checked before the disk is touched. */
export class Files {
  readonly root: string;
  private readonly trashDir: string;
  constructor(root: string, trashDir: string) { this.root = root; this.trashDir = trashDir; }

  private async writable(rel: string) {
    const clean = cleanRelative(rel);
    if (!clean) throw new UserError('Give a file name.');
    if (isGitInternal(clean)) throw gitInternal();
    return { clean, abs: await resolveInside(this.root, clean) };
  }

  async list(rel: string): Promise<FileEntry[]> {
    const clean = cleanRelative(rel);
    const entries = await fs.readdir(await resolveInside(this.root, clean), { withFileTypes: true }).catch((e) => { throw codeOf(e) === 'ENOENT' ? missing(clean) : e; });
    const out: FileEntry[] = [];
    for (const e of entries) {
      if (e.name === '.git') continue;
      const p = clean ? `${clean}/${e.name}` : e.name;
      let dir = e.isDirectory();
      if (e.isSymbolicLink()) {
        const target = await resolveInside(this.root, p).then((t) => fs.stat(t)).catch(() => null);
        if (!target) continue; // links that leave the project, or lead nowhere
        dir = target.isDirectory();
      }
      out.push({ name: e.name, path: p, type: dir ? 'dir' : 'file', ...(dir && ALWAYS_SKIP.has(e.name) ? { ignored: true } : {}) });
    }
    return out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.type === 'dir' ? -1 : 1));
  }

  /** Every project file, for quick open and AI context. */
  async all(limit = 20_000): Promise<{ files: string[]; truncated: boolean }> {
    const files: string[] = [];
    for await (const file of walkFiles(this.root)) {
      if (files.length >= limit) return { files, truncated: true };
      files.push(file);
    }
    return { files, truncated: false };
  }

  async read(rel: string): Promise<FileContent | UnreadableFile> {
    const clean = cleanRelative(rel);
    const abs = await resolveInside(this.root, clean);
    const stat = await fs.stat(abs).catch(() => { throw missing(clean); });
    if (!stat.isFile()) throw new UserError(`"${clean}" is not a file.`);
    if (stat.size > MAX_FILE_BYTES) return { path: clean, binary: true, reason: 'too-large', size: stat.size };
    const data = await fs.readFile(abs);
    const text = data.toString('utf8');
    // Content that does not survive a UTF-8 round trip would be damaged by saving, so it is not opened as text.
    if (data.subarray(0, 8000).includes(0) || !Buffer.from(text, 'utf8').equals(data)) return { path: clean, binary: true, reason: 'binary', size: stat.size };
    return { path: clean, content: text, hash: hashOf(data), binary: false };
  }

  async exists(rel: string) { return fs.stat(await resolveInside(this.root, rel)).then(() => true, () => false); }

  /**
   * Saves a file. `expectedHash` is the version the editor started from (null: a new file); if the disk has moved on,
   * nothing is written. The new text goes to a temporary file first, so a power cut leaves the old file whole.
   */
  async write(rel: string, content: string, expectedHash?: string | null): Promise<string> {
    const { clean, abs } = await this.writable(rel);
    const current = await fs.readFile(abs).catch((e) => { if (codeOf(e) === 'ENOENT') return null; throw e; });
    if (expectedHash !== undefined && (current ? hashOf(current) : null) !== expectedHash) {
      throw new UserError(current ? `"${clean}" was changed by another program since you opened it.` : `"${clean}" was deleted by another program.`, 409, 'conflict');
    }
    await this.replace(abs, Buffer.from(content, 'utf8'));
    return hashOf(content);
  }

  private async replace(abs: string, data: Buffer, wanted?: number | null) {
    await fs.mkdir(path.dirname(abs), { recursive: true });
    const temp = path.join(path.dirname(abs), `.${path.basename(abs)}.${crypto.randomBytes(4).toString('hex')}.tmp`);
    const mode = wanted ?? await fs.stat(abs).then((s) => s.mode & 0o777, () => 0o644);
    try {
      const handle = await fs.open(temp, 'wx', mode);
      try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
      await fs.rename(temp, abs);
    } catch (error) { await fs.rm(temp, { force: true }); throw error; }
  }

  async readRaw(rel: string): Promise<Buffer | null> {
    return fs.readFile(await resolveInside(this.root, rel)).catch((e) => { if (codeOf(e) === 'ENOENT') return null; throw e; });
  }
  async writeRaw(rel: string, data: Buffer, mode?: number | null) { await this.replace((await this.writable(rel)).abs, data, mode); }
  async modeOf(rel: string): Promise<number | null> { return fs.stat(await resolveInside(this.root, rel)).then((s) => s.mode & 0o777, () => null); }

  async create(rel: string, type: 'file' | 'dir') {
    const { clean, abs } = await this.writable(rel);
    if (await this.exists(clean)) throw new UserError(`"${clean}" already exists.`, 409, 'exists');
    if (type === 'dir') { await fs.mkdir(abs, { recursive: true }); return; }
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, '', { flag: 'wx' });
  }

  async rename(from: string, to: string) {
    const a = await this.writable(from), b = await this.writable(to);
    if (!(await this.exists(a.clean))) throw missing(a.clean);
    if ((await this.exists(b.clean)) && a.clean.toLowerCase() !== b.clean.toLowerCase()) throw new UserError(`"${b.clean}" already exists.`, 409, 'exists');
    if (b.clean.startsWith(`${a.clean}/`)) throw new UserError('A folder cannot be moved into itself.');
    await fs.mkdir(path.dirname(b.abs), { recursive: true });
    await fs.rename(a.abs, b.abs);
  }

  /** Moves to Baobab Studio's trash folder, so a mistake can be recovered. Returns where it went. */
  async trash(rel: string): Promise<string> {
    const clean = cleanRelative(rel);
    if (!clean) throw new UserError('Give a file name.');
    if (isGitInternal(clean)) throw gitInternal();
    // Only the parent is resolved: a link itself is removed, never what it points to.
    const abs = path.join(await resolveInside(this.root, path.posix.dirname(clean)), path.posix.basename(clean));
    await fs.lstat(abs).catch(() => { throw missing(clean); });
    const target = path.join(this.trashDir, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, clean);
    await fs.mkdir(path.dirname(target), { recursive: true });
    try { await fs.rename(abs, target); } catch (error) {
      if (codeOf(error) !== 'EXDEV') throw error;
      await fs.cp(abs, target, { recursive: true, verbatimSymlinks: true });
      await fs.rm(abs, { recursive: true });
    }
    return target;
  }
}
