import type { ClientMessage, ServerMessage } from '@baobab/protocol';
import { token } from './api.ts';

type Of<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;
const listeners = new Map<string, Set<(m: never) => void>>();
let socket: WebSocket | null = null, delay = 500, ready = false;

export function on<T extends ServerMessage['type'] | 'offline'>(type: T, listener: (message: T extends ServerMessage['type'] ? Of<T> : null) => void): () => void {
  const set = listeners.get(type) ?? new Set();
  set.add(listener as (m: never) => void);
  listeners.set(type, set);
  return () => { set.delete(listener as (m: never) => void); };
}
const fire = (type: string, message: unknown) => { for (const l of listeners.get(type) ?? []) (l as (m: unknown) => void)(message); };

export function send(message: ClientMessage) { if (ready && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); }
export const socketUrl = (path: string) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api${path}`;

/** Connects, and keeps reconnecting with longer waits. Everyone who listens to 'ready' reloads what they may have missed. */
export function connect() {
  socket = new WebSocket(socketUrl('/live'));
  socket.onopen = () => socket!.send(JSON.stringify({ type: 'auth', token: token() } satisfies ClientMessage));
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data as string) as ServerMessage;
    if (message.type === 'ready') { ready = true; delay = 500; }
    fire(message.type, message);
  };
  socket.onclose = (event) => {
    ready = false;
    fire('offline', null);
    if (event.code === 4401) return;
    setTimeout(connect, delay);
    delay = Math.min(delay * 2, 15_000);
  };
}
