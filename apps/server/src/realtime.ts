import type { ClientMessage, ServerMessage } from '@baobab/protocol';
import { watch, type FSWatcher } from 'chokidar';
import path from 'node:path';
import type { WebSocket } from 'ws';
import { ALWAYS_SKIP } from './workspace/walk.ts';

/** Waits for a socket's first message, which must carry the token. The address never holds it, so logs do not either. */
export function signIn(socket: WebSocket, isToken: (token: string) => boolean, onReady: () => void) {
  const timer = setTimeout(() => socket.close(4401, 'Sign in first'), 5000);
  socket.once('message', (data) => {
    clearTimeout(timer);
    let token: unknown;
    try { const m = JSON.parse(String(data)) as ClientMessage; token = m.type === 'auth' ? m.token : null; } catch { /* refused below */ }
    if (typeof token === 'string' && isToken(token)) onReady(); else socket.close(4401, 'Not signed in');
  });
  socket.on('close', () => clearTimeout(timer));
  socket.on('error', () => socket.close());
}

interface Client { socket: WebSocket; watching: string | null }

/** One WebSocket per window carries everything live: files, terminals, tasks and Grandpa. */
export class Realtime {
  private readonly clients = new Set<Client>();
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly rootOf: (workspaceId: string) => string;
  constructor(rootOf: (workspaceId: string) => string) { this.rootOf = rootOf; }

  send(message: ServerMessage) {
    const text = JSON.stringify(message);
    for (const { socket } of this.clients) if (socket.readyState === socket.OPEN) socket.send(text);
  }

  add(socket: WebSocket, onMessage: (message: ClientMessage) => void) {
    const client: Client = { socket, watching: null };
    this.clients.add(client);
    socket.send(JSON.stringify({ type: 'ready' } satisfies ServerMessage));
    socket.on('message', (data) => {
      let message: ClientMessage;
      try { message = JSON.parse(String(data)) as ClientMessage; } catch { return; }
      if (message.type === 'watch') { client.watching = message.workspaceId; this.updateWatchers(); } else onMessage(message);
    });
    socket.on('close', () => { this.clients.delete(client); this.updateWatchers(); });
  }

  private updateWatchers() {
    const wanted = new Set([...this.clients].map((c) => c.watching).filter((id) => id !== null));
    for (const [id, watcher] of this.watchers) if (!wanted.has(id)) { void watcher.close(); this.watchers.delete(id); }
    for (const id of wanted) if (!this.watchers.has(id)) {
      let root: string;
      try { root = this.rootOf(id); } catch { continue; }
      const watcher = watch(root, { ignoreInitial: true, followSymlinks: false, ignored: (p) => path.relative(root, p).split(path.sep).some((part) => ALWAYS_SKIP.has(part) || part.endsWith('.tmp')) });
      this.watchers.set(id, watcher);
      let changed = new Set<string>(), timer: NodeJS.Timeout | null = null;
      watcher.on('all', (_event, p) => {
        changed.add(path.relative(root, p).split(path.sep).join('/'));
        // Many changes arrive together (an install, a git checkout), so they are sent as one message.
        timer ??= setTimeout(() => { this.send({ type: 'fs', workspaceId: id, paths: [...changed].slice(0, 500) }); changed = new Set(); timer = null; }, 150);
      });
      watcher.on('error', (error) => console.error('[watch]', error));
    }
  }
  close() {
    for (const { socket } of this.clients) socket.terminate();
    for (const watcher of this.watchers.values()) void watcher.close();
    this.watchers.clear();
  }
}
