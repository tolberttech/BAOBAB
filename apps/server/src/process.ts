import { spawn, execFile, type ChildProcess } from 'node:child_process';

const SECRET_NAME = /(^|_)(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|PAT)$|^(AWS|AZURE|GCP|GOOGLE)_.*(KEY|SECRET|TOKEN|CREDENTIALS)/i;

/** The environment for a person's own terminal: theirs, minus Baobab Studio's settings. */
export function userEnv(): Record<string, string> {
  return Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && !e[0].startsWith('BAOBAB_')));
}
/** The environment for commands the AI runs: also without anything that looks like a credential. */
export function agentEnv(): Record<string, string> {
  const { FORCE_COLOR: _, ...env } = Object.fromEntries(Object.entries(userEnv()).filter(([name]) => !SECRET_NAME.test(name)));
  return { ...env, NO_COLOR: '1', CI: '1', GIT_TERMINAL_PROMPT: '0' };
}

/**
 * Ends this program, after everything is saved and closed. On Windows an ordinary exit can wait forever for the terminal
 * component, which would leave files in use when Baobab Studio is updated or removed.
 */
export function endNow(): never {
  if (process.platform === 'win32') process.kill(process.pid, 'SIGKILL');
  process.exit(0);
}

/** Stops a process and everything it started. */
export function killTree(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') { execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {}); return; }
  const signal = (name: NodeJS.Signals) => { try { process.kill(-child.pid!, name); } catch { /* already gone */ } };
  signal('SIGTERM');
  setTimeout(() => { if (child.exitCode === null && child.signalCode === null) signal('SIGKILL'); }, 3000).unref();
}

export interface CommandResult { output: string; exitCode: number | null; timedOut: boolean; truncated: boolean }

export interface RunOptions { cwd: string; env: Record<string, string>; timeoutMs: number; signal?: AbortSignal; maxChars?: number }

/** Runs one shell command, or one program with its arguments, to its end. Keeps the start and end of long output. */
export function runCommand(command: string | string[], options: RunOptions): Promise<CommandResult> {
  const max = options.maxChars ?? 24_000;
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) { reject(options.signal.reason); return; }
    const [file, args, shell] = typeof command === 'string' ? [command, [], true] : [command[0]!, command.slice(1), false];
    const child = spawn(file, args, { shell, cwd: options.cwd, env: options.env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let head = '', tail = '', truncated = false, timedOut = false;
    const add = (chunk: string) => {
      const room = max / 2 - head.length;
      if (room > 0) { head += chunk.slice(0, room); chunk = chunk.slice(room); }
      if (!chunk) return;
      tail += chunk;
      if (tail.length > max / 2) { tail = tail.slice(-max / 2); truncated = true; }
    };
    child.stdout.setEncoding('utf8').on('data', add);
    child.stderr.setEncoding('utf8').on('data', add);
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, options.timeoutMs);
    const abort = () => killTree(child);
    options.signal?.addEventListener('abort', abort, { once: true });
    const finish = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); };
    child.on('error', (error) => { finish(); reject(error); });
    child.on('close', (exitCode) => {
      finish();
      if (options.signal?.aborted) { reject(options.signal.reason); return; }
      resolve({ output: truncated ? `${head}\n… output shortened …\n${tail}` : head + tail, exitCode, timedOut, truncated });
    });
  });
}
