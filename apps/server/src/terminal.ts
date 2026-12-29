import crypto from 'node:crypto';
import pty from '@lydell/node-pty';
import { UserError } from './errors.ts';
import { userEnv } from './process.ts';

const BUFFER = 200_000, MAX_TERMINALS = 12;

interface Session { id: string; workspaceId: string; title: string; process: pty.IPty; buffer: string; end: number }

/** Terminals live on the server, so a dropped connection or a page reload does not end what is running in them. */
export class Terminals {
  private readonly sessions = new Map<string, Session>();
  private readonly onData: (id: string, data: string, end: number) => void;
  private readonly onExit: (id: string, code: number) => void;
  constructor(onData: (id: string, data: string, end: number) => void, onExit: (id: string, code: number) => void) { this.onData = onData; this.onExit = onExit; }

  create(workspaceId: string, cwd: string, cols = 80, rows = 24) {
    if (this.sessions.size >= MAX_TERMINALS) throw new UserError(`At most ${MAX_TERMINALS} terminals can be open. Close one first.`);
    const shell = process.platform === 'win32' ? 'powershell.exe' : process.env.SHELL || '/bin/bash';
    const id = crypto.randomUUID();
    const child = pty.spawn(shell, [], { name: 'xterm-256color', cols, rows, cwd, env: { ...userEnv(), COLORTERM: 'truecolor', TERM_PROGRAM: 'baobab-studio' } });
    const session: Session = { id, workspaceId, title: shell.split(/[\\/]/).pop()!, process: child, buffer: '', end: 0 };
    this.sessions.set(id, session);
    child.onData((data) => { session.buffer = (session.buffer + data).slice(-BUFFER); session.end += data.length; this.onData(id, data, session.end); });
    child.onExit(({ exitCode }) => { this.sessions.delete(id); this.onExit(id, exitCode); });
    return { id, title: session.title };
  }
  list(workspaceId: string) { return [...this.sessions.values()].filter((s) => s.workspaceId === workspaceId).map(({ id, title, buffer, end }) => ({ id, title, buffer, end })); }
  input(id: string, data: string) { this.sessions.get(id)?.process.write(data); }
  resize(id: string, cols: number, rows: number) {
    if (Number.isInteger(cols) && Number.isInteger(rows) && cols > 0 && rows > 0 && cols < 1000 && rows < 1000) this.sessions.get(id)?.process.resize(cols, rows);
  }
  close(id: string) { this.sessions.get(id)?.process.kill(); }
  /** Ends every terminal and waits, for a moment, until they have ended. */
  async closeAll() {
    const all = [...this.sessions.values()];
    const ended = Promise.all(all.map((s) => new Promise<void>((resolve) => { s.process.onExit(() => resolve()); })));
    for (const s of all) s.process.kill();
    if (all.length) await Promise.race([ended, new Promise((resolve) => { setTimeout(resolve, 3000).unref(); })]);
  }
}
