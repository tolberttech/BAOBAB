/**
 * Starts Baobab Studio from an icon: no terminal, one copy at a time, in the person's own browser.
 * `--quit` stops the copy that is running. The installers use it before an update.
 */
import { execFile, spawn } from 'node:child_process';
import { Console } from 'node:console';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.ts';
import { loadConfig, type Config } from './config.ts';
import { codeOf, messageOf } from './errors.ts';
import { endNow } from './process.ts';
import { proofOf } from './sign-in.ts';

process.chdir(os.homedir());
const settings = path.join(process.env.BAOBAB_DATA_DIR ? path.resolve(process.env.BAOBAB_DATA_DIR) : path.join(os.homedir(), '.baobab-studio'), '.env');
if (fs.existsSync(settings)) process.loadEnvFile(settings);
const config = loadConfig(), log = path.join(config.dataDir, 'baobab.log'), running = path.join(config.dataDir, 'running.json');
const at = (port: number) => `http://${config.host === '127.0.0.1' || config.host === '0.0.0.0' ? 'localhost' : config.host}:${port}`;

/** Opens a page or a file with whatever the person uses for it. */
function show(target: string) {
  if (process.env.BAOBAB_NO_BROWSER) return;
  const [program, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', target]] : process.platform === 'darwin' ? ['open', [target]] : ['xdg-open', [target]];
  spawn(program, args, { detached: true, stdio: 'ignore' }).on('error', (e) => console.error('Could not open', target.replace(/#.*/, ''), e.message)).unref();
}

/** Calls a copy that is already running. It must prove that it knows the token before it is given the token. */
async function other(port: number): Promise<{ port: number; call: (route: string) => Promise<Record<string, string>> } | null> {
  const nonce = crypto.randomUUID(), ask = (route: string, init: RequestInit = {}) => fetch(at(port) + route, { ...init, signal: AbortSignal.timeout(4000) });
  const answer = await ask(`/api/hello?nonce=${nonce}`).then((r) => r.json() as Promise<{ proof?: string }>).catch(() => null);
  if (answer?.proof !== proofOf(config.token, nonce)) return null;
  return { port, call: async (route) => (await ask(route, { method: 'POST', headers: { Authorization: `Bearer ${config.token}` } })).json() as Promise<Record<string, string>> };
}
async function findOther() {
  let port = NaN;
  try { port = (JSON.parse(fs.readFileSync(running, 'utf8')) as { port: number }).port; } catch { /* none was started */ }
  return (port ? await other(port) : null) ?? other(config.port);
}

const open = async ({ port, call }: NonNullable<Awaited<ReturnType<typeof other>>>) => show(`${at(port)}/#code=${(await call('/api/sign-in-code')).code}`);

/** Programs started from an icon do not get the PATH a terminal has, so version managers and Homebrew would be missing. */
async function completePath() {
  const shell = process.env.SHELL, parts = (process.env.PATH ?? '').split(path.delimiter);
  if (process.platform !== 'win32' && shell) {
    const mark = '__BAOBAB_PATH__';
    const out = await new Promise<string>((resolve) => { execFile(shell, ['-ilc', `printf '%s' "${mark}$PATH${mark}"`], { timeout: 5000 }, (_e, stdout) => resolve(stdout ?? '')).stdin?.end(); });
    parts.unshift(...(out.split(mark)[1] ?? '').split(path.delimiter));
  }
  // Last, so that a Node the person installed comes first.
  process.env.PATH = [...new Set([...parts, path.dirname(process.execPath)])].filter(Boolean).join(path.delimiter);
}

/** The usual port, or another when a different program has it. Always the same few, because a browser keeps settings by port. */
async function listen(app: Awaited<ReturnType<typeof createApp>>, { host, port }: Config): Promise<number> {
  for (const candidate of [port, port + 10, port + 20, port + 30]) {
    try { await app.listen({ host, port: candidate }); return candidate; } catch (error) { if (codeOf(error) !== 'EADDRINUSE') throw error; }
  }
  throw new Error(`Other programs are using the ports ${port} to ${port + 30}.`);
}

async function main() {
  const first = await findOther();
  if (process.argv.includes('--quit')) {
    if (!first) return;
    const { pid } = JSON.parse(fs.readFileSync(running, 'utf8')) as { pid: number };
    await first.call('/api/quit');
    // An update can replace the files only when the program is really gone.
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    for (let i = 0; i < 120 && alive(); i++) await new Promise((r) => { setTimeout(r, 100); });
    if (alive()) process.kill(pid, 'SIGKILL');
    return;
  }
  if (first) { await open(first); return; }

  // Two quick clicks start two copies. The one that makes this file goes on, the other leaves it to that one.
  const lock = path.join(config.dataDir, 'starting');
  try { fs.writeFileSync(lock, '', { flag: 'wx' }); } catch (error) {
    if (codeOf(error) !== 'EEXIST') throw error;
    if (Date.now() - fs.statSync(lock).mtimeMs < 20_000) return;
    fs.utimesSync(lock, new Date(), new Date()); // left by a start that was cut off
  }
  try {
    const justStarted = await findOther();
    if (justStarted) { await open(justStarted); return; }
    globalThis.console = new Console(fs.createWriteStream(log, { flags: 'w', mode: 0o600 }));
    await completePath();
    let app: Awaited<ReturnType<typeof createApp>> | null = null, closing = false;
    const quit = () => {
      if (closing) return;
      closing = true;
      const end = () => { fs.rmSync(running, { force: true }); endNow(); };
      setTimeout(end, 8000).unref();
      void app!.close().then(end, end);
    };
    app = await createApp({ ...config, quit });
    const port = await listen(app, config);
    fs.writeFileSync(running, JSON.stringify({ port, pid: process.pid }));
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, quit);
    console.log(new Date().toISOString(), `Baobab Studio is running at ${at(port)}`);
    const self = await other(port);
    if (self) await open(self);
  } finally { fs.rmSync(lock, { force: true }); }
}

/** There is no window to show an error in, so it is written down and opened. */
function failed(error: unknown) {
  const file = path.join(config.dataDir, 'problem.txt');
  fs.writeFileSync(file, `Baobab Studio could not go on.\n\n${messageOf(error)}\n\nDetails for a report:\n${error instanceof Error ? error.stack : ''}\n\nLog: ${log}\n`);
  show(file);
  setTimeout(() => process.exit(1), 500);
}
process.on('uncaughtException', failed);
process.on('unhandledRejection', failed);
void main().catch(failed);
