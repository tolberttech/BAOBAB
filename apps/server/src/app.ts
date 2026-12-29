import crypto from 'node:crypto';
import fs from 'node:fs';
import { join as joinPath } from 'node:path';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AgentRunner } from './agent/runner.ts';
import { Snapshots } from './agent/snapshots.ts';
import { PRESETS } from './ai/presets.ts';
import { Providers } from './ai/providers.ts';
import { Audit } from './audit.ts';
import type { Config } from './config.ts';
import { Settings, openDb } from './db.ts';
import { UserError } from './errors.ts';
import { Github } from './github.ts';
import { Preview, isLocalHost } from './preview.ts';
import { connectLanguageServer, languageSupport } from './lsp.ts';
import { Realtime, signIn } from './realtime.ts';
import { Sandbox } from './sandbox.ts';
import { Codes, proofOf } from './sign-in.ts';
import { Secrets } from './secrets.ts';
import { Tasks, detectTasks } from './tasks.ts';
import { TEMPLATES } from './templates.ts';
import { Terminals } from './terminal.ts';
import type { Files } from './workspace/files.ts';
import { cleanRelative } from './workspace/paths.ts';
import { searchFiles } from './workspace/search.ts';
import { Workspaces } from './workspaces.ts';

const csp = (hosts: string[]) => [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:",
  "worker-src 'self' blob:", "connect-src 'self'", ['frame-src http://localhost:* http://127.0.0.1:*', ...hosts.flatMap((h) => [`http://${h}:*`, `https://${h}:*`])].join(' '), "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');

const SOCKET = /^\/api\/(live|workspaces\/[\w-]+\/lsp\/\w+)$/;
const path = z.string().max(4096);
const S = {
  open: z.object({ path: path.min(1) }),
  create: z.object({ name: z.string().max(200), template: z.string() }),
  clone: z.object({ url: z.string().max(2000) }),
  write: z.object({ path, content: z.string(), expectedHash: z.string().nullable().optional() }),
  entry: z.object({ path, type: z.enum(['file', 'dir']) }),
  rename: z.object({ from: path, to: path }),
  path: z.object({ path }),
  search: z.object({ query: z.string().max(1000), regex: z.boolean().optional(), caseSensitive: z.boolean().optional(), wholeWord: z.boolean().optional(), include: z.string().max(500).optional() }),
  paths: z.object({ paths: z.array(path).min(1).max(5000) }),
  commit: z.object({ message: z.string().max(20_000) }),
  identity: z.object({ name: z.string().max(200), email: z.string().max(300) }),
  checkout: z.object({ name: z.string().max(200), create: z.boolean().default(false) }),
  token: z.object({ token: z.string().min(1).max(1000) }),
  terminal: z.object({ cols: z.number().int().min(1).max(999), rows: z.number().int().min(1).max(999) }),
  task: z.object({ taskId: z.string() }),
  provider: z.object({
    id: z.string().optional(), preset: z.string().refine((id) => PRESETS.some((p) => p.id === id), 'Unknown provider'), label: z.string().min(1).max(100), baseUrl: z.string().max(500), model: z.string().max(200),
    toolStyle: z.enum(['native', 'text']), maxOutputTokens: z.number().int().min(256).max(200_000), contextChars: z.number().int().min(8000).max(3_000_000),
    priceInput: z.number().min(0).nullable(), priceOutput: z.number().min(0).nullable(), apiKey: z.string().max(1000).optional(),
  }),
  ai: z.object({ activeProvider: z.string().nullable(), dailyTokenLimit: z.number().int().min(1000).nullable(), maxSteps: z.number().int().min(1).max(200) }).partial(),
  message: z.object({
    text: z.string().max(100_000), mode: z.enum(['ask', 'agent']), autoApproveEdits: z.boolean(), autoRun: z.boolean().default(false),
    attachments: z.array(z.object({ path, startLine: z.number().int().min(1).optional(), endLine: z.number().int().min(1).optional(), problems: z.array(z.string().max(1000)).max(50).optional() })).max(20).optional(),
  }),
  approval: z.object({ approved: z.boolean(), remember: z.boolean().default(false) }),
  undo: z.object({ changes: z.array(z.object({ runId: z.string(), path })).min(1).max(5000), force: z.boolean().default(false) }),
};

export async function createApp(config: Config) {
  const db = openDb(config.dataDir);
  const settings = new Settings(db), secrets = new Secrets(db, config.dataDir), audit = new Audit(db);
  const github = new Github(secrets, config.githubApi), providers = new Providers(db, settings, secrets), workspaces = new Workspaces(db, config, github);
  const live = new Realtime((id) => workspaces.get(id).files.root);
  const terminals = new Terminals((id, data, end) => live.send({ type: 'terminal-data', id, data, end }), (id, code) => live.send({ type: 'terminal-exit', id, code }));
  const tasks = new Tasks((workspaceId, run, chunk) => live.send({ type: 'task', workspaceId, run, ...(chunk ? { chunk } : {}) }));
  const sandbox = await Sandbox.start({ dataDir: config.dataDir, folders: config.sandboxFolders, off: !config.sandbox });
  const copies = joinPath(config.dataDir, 'snapshots'), snapshots = new Snapshots(copies);
  await Snapshots.clean(copies);
  const agent = new AgentRunner(db, providers, audit, sandbox, snapshots, (conversationId, event) => live.send({ type: 'agent', conversationId, event }));
  const preview = new Preview(config.host, config.previewPort, config.allowedHosts);

  const app = Fastify({ bodyLimit: 12 * 1024 * 1024, forceCloseConnections: true });
  await app.register(fastifyWebsocket, { options: { maxPayload: 1024 * 1024 } });

  // ---- Who may talk to this server ----------------------------------------------------------------------------------
  const expected = crypto.createHash('sha256').update(config.token).digest();
  const isToken = (token: string) => crypto.timingSafeEqual(crypto.createHash('sha256').update(token).digest(), expected);
  const codes = new Codes();
  const failures = new Map<string, { count: number; since: number }>();

  const policy = csp(config.allowedHosts);
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': policy, 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin' });
    if (!isLocalHost(req.headers.host, config.allowedHosts)) throw new UserError('This address is not allowed. See BAOBAB_ALLOWED_HOSTS in the documentation.', 403, 'host');
    const { origin } = req.headers;
    if (origin && ![`http://${req.headers.host}`, `https://${req.headers.host}`, ...config.devOrigins].includes(origin)) throw new UserError('Requests from other websites are refused.', 403, 'origin');
    if (!req.url.startsWith('/api/') || SOCKET.test(req.url)) return; // sockets sign in with their first message
    if (req.url.startsWith('/api/hello?')) return;
    const now = Date.now(), failed = failures.get(req.ip);
    if (failed && now - failed.since < 60_000 && failed.count >= 20) throw new UserError('Too many failed sign-ins. Wait a minute.', 429, 'rate_limited');
    if (req.method === 'POST' && req.url === '/api/sign-in') {
      if (codes.use((req.headers['x-code'] ?? '').toString())) return;
    } else if (isToken(/^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '')) return;
    failures.set(req.ip, failed && now - failed.since < 60_000 ? { ...failed, count: failed.count + 1 } : { count: 1, since: now });
    throw new UserError('This browser is not signed in. Open Baobab Studio from your applications, or with the link shown in the terminal where it was started.', 401, 'unauthorized');
  });

  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof UserError) return reply.status(error.status).send({ error: { message: error.message, code: error.code } });
    if (error instanceof z.ZodError) return reply.status(400).send({ error: { message: error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '), code: 'invalid' } });
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) console.error('[server]', error);
    return reply.status(status).send({ error: { message: status >= 500 ? 'Something went wrong inside Baobab Studio. The details are in the terminal where it was started, or in baobab.log in its data folder.' : (error as Error).message, code: 'server' } });
  });

  type Req = FastifyRequest<{ Params: Record<string, string>; Querystring: Record<string, string | undefined> }>;
  const project = (req: Req) => workspaces.get(req.params.id!);
  const get = (url: string, handler: (req: Req) => unknown) => app.get(url, async (req) => (await handler(req as Req)) ?? { ok: true });
  const del = (url: string, handler: (req: Req) => unknown) => app.delete(url, async (req) => (await handler(req as Req)) ?? { ok: true });
  const post = <T extends z.ZodType>(url: string, schema: T, handler: (req: Req, body: z.infer<T>) => unknown) => app.post(url, async (req) => (await handler(req as Req, schema.parse(req.body ?? {}))) ?? { ok: true });
  const none = z.unknown();
  const W = '/api/workspaces/:id';

  // ---- Starting from an icon ----------------------------------------------------------------------------------------
  // Proves that this is the server that holds the token, so that a starter does not send it to another program on the port.
  get('/api/hello', (req) => ({ proof: proofOf(config.token, req.query.nonce ?? '') }));
  post('/api/sign-in-code', none, () => ({ code: codes.make() }));
  post('/api/sign-in', none, () => ({ token: config.token })); // the code was checked above
  post('/api/quit', none, () => {
    if (!config.quit) throw new UserError('Stop it in the terminal where it was started, with Ctrl+C.', 409, 'terminal');
    setTimeout(config.quit, 200); // after the answer has left
  });

  // ---- Projects -----------------------------------------------------------------------------------------------------
  get('/api/state', async () => ({
    workspaces: await workspaces.list(), projectsDir: config.projectsDir, github: github.connected,
    templates: TEMPLATES.map(({ id, label, description }) => ({ id, label, description })),
    presets: PRESETS.map(({ limits: _l, extraBody: _e, ...p }) => p), providers: providers.list(), ai: providers.ai, sandbox: sandbox.status, canQuit: Boolean(config.quit),
  }));
  get('/api/folders', (req) => workspaces.browse(req.query.path));
  post('/api/workspaces/open', S.open, (_req, b) => workspaces.open(b.path));
  post('/api/workspaces/create', S.create, (_req, b) => workspaces.create(b.name, b.template));
  post('/api/workspaces/clone', S.clone, (_req, b) => workspaces.clone(b.url));
  del(W, async (req) => { const { root } = project(req).files; workspaces.forget(req.params.id!); await sandbox.forget(root); });

  // ---- Files --------------------------------------------------------------------------------------------------------
  // A command of Grandpa's may be running: what the person changes meanwhile is not his to undo.
  const byPerson = <T>(req: Req, paths: string[], work: (files: Files) => Promise<T>) => {
    const { files } = project(req);
    for (const p of paths) snapshots.changedByPerson(files.root, cleanRelative(p));
    return work(files);
  };
  get(`${W}/files`, (req) => project(req).files.list(req.query.path ?? ''));
  get(`${W}/all-files`, (req) => project(req).files.all());
  get(`${W}/file`, (req) => project(req).files.read(req.query.path ?? ''));
  post(`${W}/file`, S.write, async (req, b) => ({ hash: await byPerson(req, [b.path], (f) => f.write(b.path, b.content, b.expectedHash)) }));
  post(`${W}/entry`, S.entry, (req, b) => byPerson(req, [b.path], (f) => f.create(b.path, b.type)));
  post(`${W}/rename`, S.rename, (req, b) => byPerson(req, [b.from, b.to], (f) => f.rename(b.from, b.to)));
  post(`${W}/delete`, S.path, async (req, b) => {
    const { info } = project(req);
    const trashedTo = await byPerson(req, [b.path], (f) => f.trash(b.path));
    audit.record({ workspaceId: info.id, actor: 'person', action: 'delete', target: b.path, outcome: `moved to ${trashedTo}` });
    return { trashedTo };
  });
  post(`${W}/search`, S.search, (req, b) => searchFiles(project(req).files.root, b));

  get('/api/languages/:language', (req) => languageSupport(req.params.language!));

  // ---- Git ----------------------------------------------------------------------------------------------------------
  const gitPost = <T extends z.ZodType>(name: string, schema: T, work: (p: ReturnType<typeof project>, body: z.infer<T>) => Promise<unknown>) => post(`${W}/git/${name}`, schema, async (req, b) => { const p = project(req); await work(p, b); return p.git.status(); });
  get(`${W}/git`, (req) => project(req).git.status());
  get(`${W}/git/log`, (req) => project(req).git.log());
  get(`${W}/git/branches`, (req) => project(req).git.branches());
  get(`${W}/git/original`, async (req) => ({ content: await project(req).git.original(req.query.path ?? '', req.query.from === 'index' ? 'index' : 'head') }));
  gitPost('init', none, (p) => p.git.init());
  gitPost('stage', S.paths, (p, b) => p.git.stage(b.paths));
  gitPost('unstage', S.paths, (p, b) => p.git.unstage(b.paths));
  gitPost('discard', S.paths, async (p, b) => { await p.git.discard(b.paths); audit.record({ workspaceId: p.info.id, actor: 'person', action: 'git discard', target: b.paths.join(', '), outcome: 'done' }); });
  gitPost('commit', S.commit, (p, b) => p.git.commit(b.message));
  gitPost('identity', S.identity, (p, b) => p.git.setIdentity(b.name, b.email));
  gitPost('checkout', S.checkout, (p, b) => p.git.checkout(b.name, b.create));
  gitPost('remote', S.clone, (p, b) => p.git.addRemote(b.url));
  gitPost('pull', none, (p) => p.git.pull());
  gitPost('push', none, async (p) => { await p.git.push(); audit.record({ workspaceId: p.info.id, actor: 'person', action: 'git push', target: 'remote', outcome: 'done' }); });
  post('/api/github', S.token, (_req, b) => github.connect(b.token));
  del('/api/github', () => github.disconnect());
  get('/api/github/repos', () => github.repos());

  // ---- Terminals, tasks, preview ------------------------------------------------------------------------------------
  get(`${W}/terminals`, (req) => terminals.list(req.params.id!));
  post(`${W}/terminals`, S.terminal, (req, b) => { const p = project(req); return terminals.create(p.info.id, p.files.root, b.cols, b.rows); });
  del('/api/terminals/:terminal', (req) => terminals.close(req.params.terminal!));
  get(`${W}/tasks`, async (req) => { const p = project(req); return { tasks: await detectTasks(p.files), runs: tasks.list(p.info.id) }; });
  post(`${W}/tasks`, S.task, (req, b) => { const p = project(req); return tasks.start(p.info.id, p.files, b.taskId); });
  del('/api/tasks/:run', (req) => tasks.stop(req.params.run!));
  post(`${W}/preview`, none, (req) => preview.start(project(req).files.root));

  // ---- Grandpa ------------------------------------------------------------------------------------------------------
  post('/api/providers', S.provider, (_req, b) => providers.save(b));
  del('/api/providers/:provider', (req) => providers.remove(req.params.provider!));
  get('/api/providers/:provider/models', (req) => providers.models(req.params.provider!));
  post('/api/ai', S.ai, (_req, b) => { providers.setAi(b); return providers.ai; });
  get('/api/usage', () => providers.usage());
  get(`${W}/audit`, (req) => audit.list(project(req).info.id));
  const C = `${W}/conversations`;
  get(C, (req) => agent.list(project(req).info.id));
  post(C, none, (req) => agent.create(project(req).info.id));
  get(`${C}/:c`, (req) => agent.view(req.params.c!, req.params.id!));
  del(`${C}/:c`, (req) => agent.remove(req.params.c!, req.params.id!));
  post(`${C}/:c/messages`, S.message, (req, b) => agent.start(project(req), req.params.c!, b));
  post(`${C}/:c/stop`, none, (req) => agent.stop(req.params.c!, req.params.id!));
  post(`${C}/:c/approvals/:approval`, S.approval, (req, b) => agent.answer(req.params.c!, req.params.id!, req.params.approval!, b.approved, b.remember));
  post(`${C}/:c/undo`, S.undo, (req, b) => agent.undo(project(req), req.params.c!, b.changes, b.force));
  get(`${C}/:c/original`, (req) => { agent.view(req.params.c!, req.params.id!); return { content: agent.checkpoints.original(req.params.c!, req.query.run ?? '', req.query.path ?? '') }; });

  // ---- Live connection and the web app ------------------------------------------------------------------------------
  app.get('/api/live', { websocket: true }, (socket) => signIn(socket, isToken, () => live.add(socket, (m) => {
    if (m.type === 'terminal-input' && typeof m.data === 'string') terminals.input(m.id, m.data);
    else if (m.type === 'terminal-resize') terminals.resize(m.id, m.cols, m.rows);
  })));
  app.get(`${W}/lsp/:language`, { websocket: true }, (socket, req) => signIn(socket, isToken, () => {
    try { const { id, language } = req.params as { id: string; language: string }; void connectLanguageServer(socket, language, workspaces.get(id).files.root); } catch { socket.close(4404); }
  }));
  if (fs.existsSync(config.webDir)) {
    await app.register(fastifyStatic, {
      root: config.webDir,
      // Built files have a hash in their name, so they are downloaded once and never again.
      setHeaders: (res, file) => { void res.header('Cache-Control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache'); },
    });
  }

  app.addHook('onClose', async () => { const ended = terminals.closeAll(); tasks.stopAll(); preview.stop(); await agent.stopAll(); await ended; await snapshots.clear(); live.close(); db.close(); });
  return app;
}
