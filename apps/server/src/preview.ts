import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { resolveInside } from './workspace/paths.ts';

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json', webmanifest: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wasm: 'application/wasm', txt: 'text/plain; charset=utf-8', xml: 'application/xml', pdf: 'application/pdf',
};

/**
 * Serves a project folder as a static website, on its own port. The separate origin is a security boundary: code in
 * the previewed page cannot read the IDE's sign-in token or call its API.
 */
export class Preview {
  /** One server for each open project, so two windows can preview two projects. */
  private readonly servers = new Map<string, Promise<http.Server>>();
  private readonly host: string;
  private readonly port: number;
  private readonly allowedHosts: string[];
  constructor(host: string, port: number, allowedHosts: string[]) { this.host = host; this.port = port; this.allowedHosts = allowedHosts; }

  async start(root: string): Promise<{ port: number }> {
    let server = this.servers.get(root);
    if (!server) {
      // The first project gets the port from the settings. If it is taken, the system picks a free one.
      server = this.listen(root, this.port).catch(() => this.listen(root, 0));
      this.servers.set(root, server);
      server.catch(() => this.servers.delete(root));
    }
    return { port: ((await server).address() as { port: number }).port };
  }
  private listen(root: string, port: number) {
    const server = http.createServer((req, res) => { void this.serve(root, req, res); });
    return new Promise<http.Server>((resolve, reject) => { server.once('error', reject); server.listen(port, this.host, () => resolve(server)); });
  }

  private async serve(root: string, req: http.IncomingMessage, res: http.ServerResponse) {
    const fail = (status: number, text: string) => { res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(text); };
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') { fail(405, 'Only GET is supported.'); return; }
      if (!isLocalHost(req.headers.host, this.allowedHosts)) { fail(403, 'Forbidden'); return; }
      const rel = decodeURIComponent(new URL(req.url ?? '/', 'http://preview').pathname).slice(1);
      // Hidden files (.env, .git …) are never part of a website.
      if (rel.split('/').some((part) => part.startsWith('.'))) { fail(404, 'Not found'); return; }
      let file = await resolveInside(root, rel);
      if ((await fs.promises.stat(file)).isDirectory()) file = path.join(file, 'index.html');
      const stat = await fs.promises.stat(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': stat.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-site' });
      if (req.method === 'HEAD') res.end(); else fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    } catch { fail(404, 'Not found'); }
  }
  stop() { for (const server of this.servers.values()) void server.then((s) => { s.closeAllConnections(); s.close(); }, () => {}); this.servers.clear(); }
}

/** Refuses other host names, so a website cannot point its own domain at this computer (DNS rebinding). */
export function isLocalHost(header: string | undefined, allowed: string[] = []): boolean {
  const name = (header ?? '').replace(/:\d+$/, '').toLowerCase();
  return ['localhost', '127.0.0.1', '[::1]', ...allowed].includes(name);
}
