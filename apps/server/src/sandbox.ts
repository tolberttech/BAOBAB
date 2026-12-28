/**
 * Runs Grandpa's commands where they can change the project and nothing else.
 *
 * Inside: the project (writable), the system's programs and the person's language tools (read only), and a private home
 * folder for package caches. Outside, and invisible: the rest of the home folder, Baobab Studio's own data, files in the
 * project that may hold keys, and the internet unless the person allows it.
 *
 * The project's .git is read only. A hook or filter written there would run later, outside the sandbox, the next time
 * someone uses git. For the same reason a command cannot create .git where there is none.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SandboxStatus } from '@baobab/protocol';
import { git } from './git.ts';
import { agentEnv, runCommand, type CommandResult, type RunOptions } from './process.ts';
import { isSensitive } from './workspace/paths.ts';

type Kind = NonNullable<SandboxStatus['kind']>;
/** What one command gets: paths are real paths, without links. */
interface Room { root: string; home: string; tmp: string; readable: string[]; gitDirs: string[]; hidden: string[]; network: boolean }

const within = (dir: string, file: string) => file === dir || file.startsWith(dir.endsWith('/') ? dir : `${dir}/`);
const real = (file: string) => fs.realpath(file).catch(() => null);
const known = (files: (string | null)[]) => [...new Set(files.filter((f) => f !== null))];

/** Where language tools live in a home folder. Folders that also hold keys or settings are left out. */
const HOME_TOOLS = [
  '.nvm', '.fnm', '.local/share/fnm', '.volta', '.asdf', '.local/share/mise', '.local/share/pnpm', '.bun/bin', '.deno/bin', '.local/bin', '.local/lib', '.local/share/pipx', '.local/share/uv',
  '.pyenv', '.rbenv', '.rvm', '.rustup', '.cargo/bin', 'go/bin', '.sdkman', '.dotnet', '.pub-cache/bin', '.composer/vendor', '.config/composer/vendor', 'Library/pnpm',
];
const CERTIFICATES = ['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE', 'GIT_SSL_CAINFO', 'PIP_CERT'];
// So that package managers say at once that they need the internet, instead of trying again for minutes.
const OFFLINE = { npm_config_offline: 'true', PIP_RETRIES: '0', CARGO_NET_OFFLINE: 'true' };
const NOT_SEARCHED = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__']);

/** Files in the project that may hold keys, ignored ones too: that is where they usually are. */
async function secretsIn(root: string): Promise<string[]> {
  const found: string[] = [];
  const visit = async (dir: string): Promise<void> => {
    const entries = await fs.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { if (!NOT_SEARCHED.has(entry.name)) await visit(rel); continue; }
      if (!isSensitive(rel)) continue;
      const target = await real(path.join(root, rel)); // a link is covered by hiding what it points to
      if (target && within(root, target) && (await fs.stat(target)).isFile()) found.push(target);
    }
  };
  await visit('');
  return [...new Set(found)];
}

// ---- Linux: bubblewrap -----------------------------------------------------------------------------------------------
async function bubblewrap(room: Room, empty: { file: string; dir: string }, nested: boolean): Promise<string[]> {
  const args = ['--unshare-user', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-cgroup-try', ...(room.network ? [] : ['--unshare-net']), ...(nested ? [] : ['--disable-userns']), '--cap-drop', 'ALL', '--die-with-parent', '--new-session'];
  for (const dir of ['/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/usr', '/etc', '/opt', '/nix', '/snap', '/run/current-system', '/home/linuxbrew']) {
    const link = await fs.readlink(dir).catch(() => null);
    args.push(...(link ? ['--symlink', link, dir] : ['--ro-bind-try', dir, dir]));
  }
  args.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--dir', '/var/tmp');
  const dns = room.network ? await real('/etc/resolv.conf') : null;
  if (dns && !within('/etc', dns)) args.push('--ro-bind', dns, dns);
  for (const dir of room.readable) args.push('--ro-bind', dir, dir);
  args.push('--bind', room.home, room.home, '--bind', room.root, room.root);
  // With no .git yet, an empty folder holds its place. Git ignores an empty one, and it is removed afterwards.
  if (room.gitDirs.length) for (const dir of room.gitDirs) args.push('--ro-bind', dir, dir); else args.push('--ro-bind', empty.dir, path.join(room.root, '.git'));
  for (const file of room.hidden) args.push('--ro-bind', empty.file, file);
  return [...args, '--chdir', room.root, '--', '/bin/sh', '-c'];
}

// ---- macOS: Seatbelt -------------------------------------------------------------------------------------------------
const quote = (s: string) => `"${s.replace(/[\\"]/g, '\\$&')}"`;
export function seatbelt(room: Room): string {
  const paths = (kind: string, files: string[]) => files.map((f) => `(${kind} ${quote(f)})`).join(' ');
  // Moving a folder would move its hidden files to a path no rule names, so the folders above them stay where they are.
  const fixed = new Set([room.root]);
  for (const file of room.hidden) for (let dir = path.dirname(file); dir !== room.root; dir = path.dirname(dir)) fixed.add(dir);
  const services = ['com.apple.system.opendirectoryd.libinfo', 'com.apple.system.opendirectoryd.membership', 'com.apple.system.notification_center', 'com.apple.system.logger', 'com.apple.logd', 'com.apple.bsd.dirhelper',
    ...(room.network ? ['com.apple.SystemConfiguration.configd', 'com.apple.SystemConfiguration.DNSConfiguration', 'com.apple.dnssd.service', 'com.apple.trustd', 'com.apple.trustd.agent', 'com.apple.networkd', 'com.apple.nsurlsessiond'] : [])];
  return `(version 1)
(deny default)
(allow process-fork process-exec sysctl-read ipc-posix-sem file-read-metadata file-map-executable)
(allow signal process-info* (target same-sandbox))
(allow mach-lookup ${services.map((s) => `(global-name ${quote(s)})`).join(' ')})
(allow file-read* (literal "/") ${paths('subpath', ['/usr', '/bin', '/sbin', '/System', '/Library', '/Applications', '/opt', '/nix', '/dev', '/private/etc', '/private/var/db/timezone', '/private/var/db/dyld', '/private/var/select', '/private/var/db/xcode_select_link', ...room.readable, ...room.gitDirs])})
(allow file-write-data file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (literal "/dev/tty") (literal "/dev/stdout") (literal "/dev/stderr") (subpath "/dev/fd"))
(allow file-read* file-write* ${paths('subpath', [room.root, room.home, room.tmp])})
${room.network ? '(allow system-socket)\n(allow network-outbound (remote ip "*:*"))\n(allow network-inbound network-bind (local ip "*:*"))\n(allow network-outbound (literal "/private/var/run/mDNSResponder"))' : ''}
(deny file-write* (regex ${quote(`^${room.root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\.[gG][iI][tT](/|$)`)}))
(deny file-write-unlink ${paths('literal', [...fixed])})
${room.hidden.length ? `(deny file-read-data file-write* file-link ${paths('literal', room.hidden)})` : ''}
`;
}

export interface SandboxOptions { dataDir: string; folders: string[]; off?: boolean }
export type Access = 'sandbox' | 'network' | 'computer';

export class Sandbox {
  status: SandboxStatus = { on: false, kind: null, problem: 'unsupported' };
  private readonly options: SandboxOptions;
  private readonly base: string;
  private nested = false; // an old bubblewrap that cannot forbid a sandbox inside the sandbox
  private readonly placeholders = new Map<string, number>();
  private constructor(options: SandboxOptions) { this.options = options; this.base = path.join(options.dataDir, 'sandbox'); }

  /** Finds out what this computer offers by running something in it, not by looking for a program. */
  static async start(options: SandboxOptions): Promise<Sandbox> {
    const box = new Sandbox(options), kind: Kind | null = process.platform === 'linux' ? 'bubblewrap' : process.platform === 'darwin' ? 'seatbelt' : null;
    if (!kind) return box;
    if (options.off) { box.status = { on: false, kind, problem: 'off' }; return box; }
    const program = kind === 'bubblewrap' ? 'bwrap' : '/usr/bin/sandbox-exec';
    if (!(await new Promise((resolve) => { execFile(program, ['--version'], { timeout: 5000 }, (e) => resolve((e as NodeJS.ErrnoException | null)?.code !== 'ENOENT')); }))) { box.status = { on: false, kind, problem: 'missing' }; return box; }
    const trial = path.join(box.base, 'trial');
    await fs.mkdir(trial, { recursive: true, mode: 0o700 });
    for (const nested of kind === 'bubblewrap' ? [false, true] : [false]) {
      box.nested = nested; box.status = { on: true, kind, problem: null };
      const result = await box.run('echo ready', { cwd: trial, timeoutMs: 10_000 }, false).catch((e: Error) => ({ output: e.message, exitCode: 1 }));
      if (result.exitCode === 0 && result.output.trim() === 'ready') return box;
      box.status = { on: false, kind, problem: 'blocked', detail: result.output.trim().slice(0, 500) };
    }
    return box;
  }

  /** Whether commands for this project can be boxed in. Not when the project holds the home folder or our own data. */
  async covers(root: string): Promise<boolean> {
    if (!this.status.on || /[\x00-\x1f]/.test(root)) return false;
    const project = await fs.realpath(root);
    for (const dir of [os.homedir(), this.options.dataDir]) if (within(project, (await real(dir)) ?? dir)) return false;
    return !(await fs.lstat(path.join(project, '.git')).then((s) => s.isSymbolicLink(), () => false));
  }

  private homeOf(root: string) { return path.join(this.base, 'homes', crypto.createHash('sha256').update(root).digest('hex').slice(0, 24)); }
  /** Deletes the package caches kept for a project. */
  async forget(root: string) { await fs.rm(this.homeOf(root), { recursive: true, force: true }); }

  private async room(cwd: string, network: boolean): Promise<Room> {
    const root = await fs.realpath(cwd), home = this.homeOf(root), userHome = (await real(os.homedir())) ?? os.homedir();
    await fs.mkdir(home, { recursive: true, mode: 0o700 });
    const node = path.dirname(await fs.realpath(process.execPath)), prefix = path.dirname(node);
    const readable = known(await Promise.all([
      ...HOME_TOOLS.map((d) => path.join(userHome, d)), ...this.options.folders, ...CERTIFICATES.map((n) => process.env[n]).filter((f) => f !== undefined),
      within(prefix, userHome) ? node : prefix, // node in ~/bin must not open up the whole home folder
    ].map(real)));
    const dotGit = path.join(root, '.git'), stat = await fs.lstat(dotGit).catch(() => null);
    // In a linked worktree .git is a file that names folders elsewhere.
    const linked = stat?.isFile() ? (await git(['rev-parse', '--absolute-git-dir', '--git-common-dir'], { cwd: root })).trim().split('\n').map((d) => path.resolve(root, d)) : [];
    return { root, home: await fs.realpath(home), tmp: '/tmp', readable, network, hidden: await secretsIn(root), gitDirs: stat ? known([...(await Promise.all(linked.map(real))), dotGit]) : [] };
  }

  private env(room: Room): Record<string, string> {
    const home = os.homedir(), seen = [...room.readable, room.root];
    // Settings that point into the hidden home folder (caches, configuration) would only make programs fail.
    const env = Object.entries(agentEnv()).filter(([name, value]) => name === 'PATH' || !within(home, value) || seen.some((d) => within(d, value)));
    return { ...Object.fromEntries(env), ...(room.network ? {} : OFFLINE), HOME: room.home, TMPDIR: room.tmp, ...(room.readable.includes(path.join(home, '.rustup')) ? { RUSTUP_HOME: path.join(home, '.rustup') } : {}) };
  }

  /** Runs a command in the sandbox. `hidden` lists the project files it could not read. */
  async run(command: string, options: Omit<RunOptions, 'env'>, network: boolean): Promise<CommandResult & { hidden: string[] }> {
    if (!(await this.covers(options.cwd))) throw new Error('The sandbox cannot be used for this project.'); // never fall back silently
    const room = await this.room(options.cwd, network), hidden = room.hidden.map((f) => path.relative(room.root, f));
    if (this.status.kind === 'seatbelt') {
      room.tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'baobab-')));
      try { return { ...(await runCommand(['/usr/bin/sandbox-exec', '-p', seatbelt(room), '/bin/sh', '-c', command], { ...options, env: this.env(room) })), hidden }; } finally { await fs.rm(room.tmp, { recursive: true, force: true }); }
    }
    const empty = { file: path.join(this.base, 'empty-file'), dir: path.join(this.base, 'empty') };
    await fs.mkdir(empty.dir, { recursive: true });
    await fs.writeFile(empty.file, '');
    const place = room.gitDirs.length ? null : path.join(room.root, '.git');
    if (place) this.placeholders.set(place, (this.placeholders.get(place) ?? 0) + 1);
    try { return { ...(await runCommand(['bwrap', ...(await bubblewrap(room, empty, this.nested)), command], { ...options, env: this.env(room) })), hidden }; } finally {
      if (place) {
        const left = this.placeholders.get(place)! - 1;
        // rmdir only removes an empty folder, so a repository made meanwhile is safe.
        if (left) this.placeholders.set(place, left); else { this.placeholders.delete(place); await fs.rmdir(place).catch(() => {}); }
      }
    }
  }
}
