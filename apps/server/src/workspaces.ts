import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { WorkspaceInfo } from '@baobab/protocol';
import type { Project } from './agent/runner.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { UserError, codeOf } from './errors.ts';
import { Git, checkCloneUrl, git } from './git.ts';
import type { Github } from './github.ts';
import { TEMPLATES } from './templates.ts';
import { Files } from './workspace/files.ts';

const COLUMNS = 'id, name, path, last_opened AS lastOpened';

export class Workspaces {
  private readonly db: Db;
  private readonly config: Config;
  private readonly github: Github;
  constructor(db: Db, config: Config, github: Github) { this.db = db; this.config = config; this.github = github; }

  async list(): Promise<(WorkspaceInfo & { missing: boolean })[]> {
    const rows = this.db.prepare(`SELECT ${COLUMNS} FROM workspaces ORDER BY last_opened DESC LIMIT 50`).all() as unknown as WorkspaceInfo[];
    return Promise.all(rows.map(async (w) => ({ ...w, missing: !(await fs.stat(w.path).then((s) => s.isDirectory(), () => false)) })));
  }
  get(id: string): Project {
    const info = this.db.prepare(`SELECT ${COLUMNS} FROM workspaces WHERE id = ?`).get(id) as unknown as WorkspaceInfo | undefined;
    if (!info) throw new UserError('That project is not open here.', 404, 'not_found');
    const files = new Files(info.path, path.join(this.config.dataDir, 'trash', info.id));
    return { info, files, git: new Git(files, this.github.gitEnv) };
  }
  async open(folder: string): Promise<WorkspaceInfo> {
    const real = await fs.realpath(path.resolve(folder.replace(/^~(?=$|[\\/])/, os.homedir()))).catch(() => { throw new UserError('That folder does not exist.', 404, 'not_found'); });
    if (!(await fs.stat(real)).isDirectory()) throw new UserError('That is a file, not a folder.');
    if (path.parse(real).root === real) throw new UserError('Choose a project folder, not the whole disk.');
    const inside = path.relative(await fs.realpath(this.config.dataDir), real);
    if (inside === '' || (!inside.startsWith('..') && !path.isAbsolute(inside))) throw new UserError('That folder holds Baobab Studio’s own data.', 403);
    this.db.prepare('INSERT INTO workspaces (id, name, path, last_opened) VALUES (?, ?, ?, ?) ON CONFLICT (path) DO UPDATE SET last_opened = excluded.last_opened').run(crypto.randomUUID(), path.basename(real), real, Date.now());
    return this.db.prepare(`SELECT ${COLUMNS} FROM workspaces WHERE path = ?`).get(real) as unknown as WorkspaceInfo;
  }
  /** Takes a project off the list, with its conversations. Its files stay where they are. */
  forget(id: string) { this.get(id); this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(id); }

  private async newFolder(name: string): Promise<string> {
    const clean = name.trim();
    if (!clean || /[\\/:*?"<>|\x00-\x1f]/.test(clean) || clean.startsWith('.') || clean.length > 100) throw new UserError('Choose a name without / \\ : * ? " < > | that does not start with a dot.');
    await fs.mkdir(this.config.projectsDir, { recursive: true });
    const folder = path.join(this.config.projectsDir, clean);
    await fs.mkdir(folder).catch((e) => { throw codeOf(e) === 'EEXIST' ? new UserError(`There is already a "${clean}" in ${this.config.projectsDir}.`, 409, 'exists') : e; });
    return folder;
  }
  async create(name: string, templateId: string): Promise<WorkspaceInfo> {
    const template = TEMPLATES.find((t) => t.id === templateId);
    if (!template) throw new UserError('That template does not exist.');
    const folder = await this.newFolder(name);
    for (const [file, content] of Object.entries(template.files(name.trim()))) {
      await fs.mkdir(path.dirname(path.join(folder, file)), { recursive: true });
      await fs.writeFile(path.join(folder, file), content);
    }
    await git(['init', '-q', '-b', 'main'], { cwd: folder }).catch(() => {}); // git is helpful here, not required
    return this.open(folder);
  }
  async clone(url: string): Promise<WorkspaceInfo> {
    const clean = checkCloneUrl(url);
    const folder = await this.newFolder(decodeURIComponent(new URL(clean).pathname).replace(/\/$/, '').split('/').pop()!.replace(/\.git$/, ''));
    try {
      await git(['clone', '--', clean, '.'], { cwd: folder, env: this.github.gitEnv(), timeoutMs: 30 * 60_000 });
    } catch (error) { await fs.rm(folder, { recursive: true, force: true }); throw error; } // made by us a moment ago
    return this.open(folder);
  }
  /** Folders inside a folder, for the “Open folder” window. */
  async browse(folder?: string) {
    const here = path.resolve(folder || os.homedir());
    const entries = await fs.readdir(here, { withFileTypes: true }).catch(() => { throw new UserError('That folder cannot be opened.', 404, 'not_found'); });
    const folders = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort((a, b) => a.localeCompare(b));
    return { path: here, parent: path.dirname(here) === here ? null : path.dirname(here), folders, separator: path.sep };
  }
}
