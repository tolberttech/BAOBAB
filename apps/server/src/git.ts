import { execFile } from 'node:child_process';
import type { GitChange, GitCommit, GitState, GitStatus } from '@baobab/protocol';
import { UserError } from './errors.ts';
import { userEnv } from './process.ts';
import type { Files } from './workspace/files.ts';
import { cleanRelative } from './workspace/paths.ts';

interface RunOptions { cwd: string; env?: Record<string, string>; timeoutMs?: number; okCodes?: number[] }

// A project's own .git/config could name a program for git to run. These switch off the ones used by read operations.
const SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false',
  // Without this, a project folder that looks like a bare repository would have its own config obeyed.
  '-c', 'safe.bareRepository=explicit'];

export function git(args: string[], { cwd, env = {}, timeoutMs = 30_000, okCodes = [0] }: RunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...SAFE, ...args], {
      cwd, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8',
      env: { ...userEnv(), GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', ...env },
    }, (error, stdout, stderr) => {
      if (!error) { resolve(stdout); return; }
      const failure = error as Error & { code?: string | number; killed?: boolean };
      if (typeof failure.code === 'number' && okCodes.includes(failure.code)) { resolve(stdout); return; }
      if (failure.code === 'ENOENT') { reject(new UserError('Git is not installed on this computer. Install it from https://git-scm.com and try again.', 503, 'git_missing')); return; }
      if (failure.killed) { reject(new UserError('Git took too long. Check your connection and try again.', 504, 'git_timeout')); return; }
      reject(new UserError(explain(stderr || stdout || failure.message), 422, 'git_failed'));
    });
  });
}

function explain(text: string): string {
  if (/could not read Username|Authentication failed|terminal prompts disabled|HTTP 40[13]/i.test(text)) return 'GitHub refused the sign-in. Add a GitHub token in Settings, with access to this repository, and try again.';
  if (/Please tell me who you are|unable to auto-detect email|empty ident/i.test(text)) return 'Git does not know your name and email yet. Set them below, then commit again.';
  if (/Could not resolve host|unable to access.*(resolve|connect)/i.test(text)) return 'No connection to the remote. Your commits are safe on this computer: push again when you are online.';
  if (/non-fast-forward|fetch first|\[rejected\]/i.test(text)) return 'The remote has newer commits. Pull first, then push.';
  return text.replace(/^(fatal|error|hint): /gm, '').trim().slice(0, 1000);
}

/** Reads `git status --porcelain=v1 -z --branch`. Paths outside `prefix` (when the project is a subfolder) are left out. */
export function parseStatus(raw: string, prefix = ''): Omit<GitStatus, 'remotes' | 'repo'> {
  const status: Omit<GitStatus, 'remotes' | 'repo'> = { ahead: 0, behind: 0, hasCommits: true, staged: [], unstaged: [], conflicts: [] };
  const parts = raw.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (!part) continue;
    if (part.startsWith('## ')) {
      const head = part.slice(3);
      if (head.startsWith('No commits yet on ')) { status.hasCommits = false; status.branch = head.slice(18).split('...')[0]; continue; }
      const m = /^(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/.exec(head);
      status.branch = m?.[1] === 'HEAD (no branch)' ? undefined : m?.[1];
      status.upstream = m?.[2];
      status.ahead = Number(/ahead (\d+)/.exec(m?.[3] ?? '')?.[1] ?? 0);
      status.behind = Number(/behind (\d+)/.exec(m?.[3] ?? '')?.[1] ?? 0);
      continue;
    }
    const x = part[0]!, y = part[1]!, full = part.slice(3);
    const from = x === 'R' || x === 'C' ? parts[++i] : undefined;
    if (!full.startsWith(prefix)) continue;
    const path = full.slice(prefix.length);
    const change = (state: string): GitChange => ({ path, state: state as GitState, ...(from ? { from: from.slice(prefix.length) } : {}) });
    if (x === '?') status.unstaged.push(change('?'));
    else if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) status.conflicts.push(change('U'));
    else {
      if (x !== ' ') status.staged.push(change(x));
      if (y !== ' ') status.unstaged.push({ path, state: y as GitState });
    }
  }
  return status;
}

export const checkBranchName = (name: string) => {
  if (!/^[^\s~^:?*[\\\x00-\x1f\x7f]+$/.test(name) || name.startsWith('-') || name.includes('..') || name.endsWith('.lock') || name.endsWith('/') || name.includes('@{')) throw new UserError('That is not a valid branch name.');
  return name;
};

export class Git {
  private readonly cwd: string;
  private readonly files: Files;
  /** Environment that lets git reach github.com with the saved token. */
  private readonly authEnv: () => Record<string, string>;
  constructor(files: Files, authEnv: () => Record<string, string>) { this.cwd = files.root; this.files = files; this.authEnv = authEnv; }

  private run(args: string[], extra: Partial<RunOptions> = {}) { return git(args, { cwd: this.cwd, ...extra }); }
  private remote(args: string[]) { return this.run(args, { env: this.authEnv(), timeoutMs: 10 * 60_000 }); }
  private paths(paths: string[]) {
    const clean = paths.map(cleanRelative);
    if (!clean.length) throw new UserError('Choose at least one file.');
    return clean.map((p) => p || '.');
  }

  async status(): Promise<GitStatus> {
    const none: GitStatus = { repo: false, ahead: 0, behind: 0, hasCommits: false, remotes: [], staged: [], unstaged: [], conflicts: [] };
    let prefix: string;
    try { prefix = (await this.run(['rev-parse', '--show-prefix'])).trim(); } catch (error) {
      if (error instanceof UserError && error.code === 'git_failed' && /not a git repository/i.test(error.message)) return none;
      throw error;
    }
    const [raw, remotes] = await Promise.all([
      this.run(['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all', '--', '.'], { env: { GIT_LITERAL_PATHSPECS: '0' } }),
      this.run(['remote']),
    ]);
    return { repo: true, ...parseStatus(raw, prefix), remotes: remotes.split('\n').filter(Boolean) };
  }

  async init() { await this.run(['init', '-b', 'main']); }
  /** The file as git last recorded it: in the last commit, or in the staging area. Empty when it was not there. */
  async original(path: string, from: 'head' | 'index'): Promise<string> {
    const p = cleanRelative(path);
    return this.run(['show', '--no-textconv', `${from === 'head' ? 'HEAD' : ''}:./${p}`], { okCodes: [0, 128] });
  }
  async diff(): Promise<string> {
    const { hasCommits } = await this.status();
    return this.run(['diff', '--no-ext-diff', '--no-textconv', ...(hasCommits ? ['HEAD'] : []), '--', '.']);
  }
  async stage(paths: string[]) { await this.run(['add', '-A', '--', ...this.paths(paths)]); }
  async unstage(paths: string[]) {
    const { hasCommits } = await this.status();
    await this.run(hasCommits ? ['reset', '-q', 'HEAD', '--', ...this.paths(paths)] : ['rm', '-r', '-q', '--cached', '--', ...this.paths(paths)]);
  }
  /** Puts files back to the staged version. What is thrown away goes to the trash folder first. */
  async discard(paths: string[]) {
    const { unstaged } = await this.status();
    for (const path of this.paths(paths)) {
      const change = unstaged.find((c) => c.path === path);
      if (!change) continue;
      if (change.state !== 'D') await this.files.trash(path);
      if (change.state !== '?') await this.run(['checkout', '--', path]);
    }
  }
  async commit(message: string) {
    if (!message.trim()) throw new UserError('Write a short message that says what changed.');
    const { staged } = await this.status();
    if (!staged.length) throw new UserError('Nothing is staged. Choose the files to commit first.');
    await this.run(['commit', '-m', message], { timeoutMs: 120_000 });
  }
  async setIdentity(name: string, email: string) {
    if (!name.trim() || !/^\S+@\S+$/.test(email)) throw new UserError('Enter your name and a valid email.');
    await this.run(['config', 'user.name', name.trim()]);
    await this.run(['config', 'user.email', email]);
  }
  async log(limit = 50): Promise<GitCommit[]> {
    if (!(await this.status()).hasCommits) return [];
    const raw = await this.run(['log', `-${limit}`, '--format=%H%x1f%an%x1f%at%x1f%s%x1e', '--', '.'], { env: { GIT_LITERAL_PATHSPECS: '0' } });
    return raw.split('\x1e').map((r) => r.trim()).filter(Boolean).map((r) => {
      const [hash = '', author = '', date = '0', subject = ''] = r.split('\x1f');
      return { hash, author, date: Number(date) * 1000, subject };
    });
  }
  async branches(): Promise<string[]> { return (await this.run(['branch', '--format=%(refname:short)'])).split('\n').filter((b) => b && !b.startsWith('(')); }
  async checkout(name: string, create: boolean) { await this.run(['switch', ...(create ? ['-c'] : []), checkBranchName(name)]); }
  async push() {
    const { branch, upstream, remotes } = await this.status();
    if (!branch) throw new UserError('Switch to a branch before you push.');
    if (!remotes.length) throw new UserError('This project has no remote yet. Add its GitHub address first.', 409, 'no_remote');
    await this.remote(upstream ? ['push'] : ['push', '-u', remotes.includes('origin') ? 'origin' : remotes[0]!, branch]);
  }
  async pull() { await this.remote(['pull', '--ff-only']); }
  async addRemote(url: string) { await this.run(['remote', 'add', 'origin', checkCloneUrl(url)]); }
}

/** Only https addresses without a password in them: other git transports can run programs. */
export function checkCloneUrl(input: string): string {
  const text = /^[\w.-]+\/[\w.-]+$/.test(input.trim()) ? `https://github.com/${input.trim()}` : input.trim();
  let url: URL;
  try { url = new URL(text); } catch { throw new UserError('Enter an https:// address or owner/repository.'); }
  if (url.protocol !== 'https:') throw new UserError('Only https:// addresses can be used.');
  if (url.username || url.password) throw new UserError('Leave the password out of the address. Save a GitHub token in Settings instead.');
  return url.href;
}
