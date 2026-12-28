/**
 * Connects the editor to language servers installed on this computer. Each message passes through here, which gives the
 * server its project folder and keeps it to files of its own language.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { LanguageSupport } from '@baobab/protocol';
import type { WebSocket } from 'ws';
import { userEnv } from './process.ts';

interface ServerSpec {
  languages: string[]; commands: string[][]; install: string;
  /** These run build scripts from the project as soon as they start, so a person starts them. */
  runsProjectCode?: boolean;
}
const SERVERS: ServerSpec[] = [
  { languages: ['python'], commands: [['basedpyright-langserver', '--stdio'], ['pyright-langserver', '--stdio'], ['pylsp']], install: 'npm install -g pyright' },
  { languages: ['go'], commands: [['gopls']], install: 'go install golang.org/x/tools/gopls@latest' },
  { languages: ['rust'], commands: [['rust-analyzer']], install: 'rustup component add rust-analyzer', runsProjectCode: true },
  { languages: ['c', 'cpp'], commands: [['clangd']], install: 'Install clangd (part of LLVM)' },
  { languages: ['php'], commands: [['intelephense', '--stdio'], ['phpactor', 'language-server']], install: 'npm install -g intelephense' },
  { languages: ['java'], commands: [['jdtls']], install: 'Install Eclipse JDT Language Server (jdtls)', runsProjectCode: true },
  { languages: ['csharp'], commands: [['csharp-ls']], install: 'dotnet tool install -g csharp-ls', runsProjectCode: true },
  { languages: ['kotlin'], commands: [['kotlin-language-server']], install: 'Install kotlin-language-server', runsProjectCode: true },
  { languages: ['dart'], commands: [['dart', 'language-server']], install: 'Install the Dart or Flutter SDK' },
  { languages: ['swift'], commands: [['sourcekit-lsp']], install: 'Install the Swift toolchain', runsProjectCode: true },
];

async function onPath(command: string): Promise<string | null> {
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) for (const ext of extensions) {
    // A relative PATH entry could point into the project itself.
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, command + ext);
    if (await fs.access(file, fs.constants.X_OK).then(() => true, () => false)) return file;
  }
  return null;
}
async function find(language: string) {
  const spec = SERVERS.find((s) => s.languages.includes(language));
  if (!spec) return null;
  for (const [command = '', ...args] of spec.commands) {
    const file = await onPath(command);
    if (file) return { spec, name: command, file, args };
  }
  return { spec, name: null, file: null, args: [] };
}

export async function languageSupport(language: string): Promise<LanguageSupport> {
  const found = await find(language);
  if (!found) return { server: null, install: null, startByHand: false };
  return { server: found.name, install: found.name ? null : found.spec.install, startByHand: Boolean(found.spec.runsProjectCode) };
}

interface Rpc { jsonrpc: '2.0'; id?: number | string | null; method?: string; params?: any; result?: unknown; error?: unknown }

/** Splits a language server's output into messages. */
export function messageReader(onMessage: (text: string) => void) {
  let buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      const length = Number(/content-length:\s*(\d+)/i.exec(buffer.subarray(0, end).toString('latin1'))?.[1]);
      if (!Number.isFinite(length)) { buffer = buffer.subarray(end + 4); continue; }
      if (buffer.length < end + 4 + length) return;
      onMessage(buffer.subarray(end + 4, end + 4 + length).toString('utf8'));
      buffer = buffer.subarray(end + 4 + length);
    }
  };
}

export async function connectLanguageServer(socket: WebSocket, language: string, root: string) {
  const early: string[] = [];
  let receive = (text: string) => { early.push(text); };
  socket.on('message', (data) => receive(String(data)));

  const found = await find(language);
  if (!found?.file) { socket.close(4404, 'That language server is not installed'); return; }
  const { file, args, spec } = found;
  const windowsScript = /\.(cmd|bat)$/i.test(file);
  const child = spawn(windowsScript ? `"${file}"` : file, args, { cwd: root, env: userEnv(), stdio: ['pipe', 'pipe', 'ignore'], shell: windowsScript });
  const open = new Set<string>();
  const toServer = (m: Rpc) => {
    const body = Buffer.from(JSON.stringify(m));
    if (child.stdin.writable) child.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
  };
  const toEditor = (m: Rpc) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(m)); };

  receive = (text) => {
    let m: Rpc;
    try { m = JSON.parse(text) as Rpc; } catch { return; }
    if (m.method === 'initialize') {
      const uri = pathToFileURL(root).href;
      m.params = { ...m.params, processId: process.pid, rootUri: uri, rootPath: root, workspaceFolders: [{ uri, name: path.basename(root) }] };
      // The editor says it can be told to ask for errors again, but it cannot, and some servers stop when that fails.
      // Without these two, servers send errors by themselves.
      delete m.params.capabilities?.textDocument?.diagnostic;
      delete m.params.capabilities?.workspace?.diagnostics;
    }
    const uri: unknown = m.params?.textDocument?.uri;
    if (typeof uri === 'string') {
      if (m.method === 'textDocument/didOpen') { if (!spec.languages.includes(m.params.textDocument.languageId)) return; open.add(uri); }
      // The editor offers every file to every server. Files of other languages are answered with nothing.
      if (!open.has(uri)) { if (m.id !== undefined && m.method) toEditor({ jsonrpc: '2.0', id: m.id, result: null }); return; }
      if (m.method === 'textDocument/didClose') open.delete(uri);
    }
    toServer(m);
  };
  for (const text of early) receive(text);

  child.stdout.on('data', messageReader((text) => {
    let m: Rpc;
    try { m = JSON.parse(text) as Rpc; } catch { return; }
    if (m.method === 'workspace/configuration') { toServer({ jsonrpc: '2.0', id: m.id, result: (m.params?.items ?? []).map(() => null) }); return; }
    if (m.method === 'workspace/workspaceFolders') { toServer({ jsonrpc: '2.0', id: m.id, result: [{ uri: pathToFileURL(root).href, name: path.basename(root) }] }); return; }
    if (m.method && m.id !== undefined && /^workspace\/\w+\/refresh$/.test(m.method)) { toServer({ jsonrpc: '2.0', id: m.id, result: null }); return; }
    // A language server only advises. Changing files on its own is refused.
    if (m.method === 'workspace/applyEdit') { toServer({ jsonrpc: '2.0', id: m.id, result: { applied: false } }); return; }
    toEditor(m);
  }));
  child.stdin.on('error', () => {});
  child.on('error', () => socket.close(1011, 'The language server could not start'));
  child.on('exit', () => socket.close(1011, 'The language server stopped'));
  socket.on('close', () => { child.removeAllListeners('exit'); child.kill(); });
}
