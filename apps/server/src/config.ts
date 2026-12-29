import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface Config {
  host: string; port: number; previewPort: number; dataDir: string; projectsDir: string; token: string;
  webDir: string; githubApi: string;
  /** Extra origins allowed to call the API, e.g. the Vite dev server. */
  devOrigins: string[];
  /** Host names besides localhost that may be used to reach the server. */
  allowedHosts: string[];
  /** Commands from the AI run in a sandbox where the system has one. These folders are readable in it, besides the usual ones. */
  /** Set when it was started from an icon: how to stop it. */
  quit?: () => void;
  sandbox: boolean; sandboxFolders: string[];
}

const expand = (p: string) => path.resolve(p.replace(/^~(?=$|[\\/])/, os.homedir()));

/** Reads a private file, or creates it readable by this user only. */
export function privateFile(file: string, create: () => string): string {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const value = create();
  fs.writeFileSync(file, value, { mode: 0o600, flag: 'wx' });
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const dataDir = overrides.dataDir ?? expand(env.BAOBAB_DATA_DIR || '~/.baobab-studio');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const port = overrides.port ?? Number(env.BAOBAB_PORT || 4870);
  return {
    host: env.BAOBAB_HOST || '127.0.0.1',
    port,
    previewPort: Number(env.BAOBAB_PREVIEW_PORT || port + 1),
    projectsDir: expand(env.BAOBAB_PROJECTS_DIR || '~/BaobabProjects'),
    token: env.BAOBAB_TOKEN || privateFile(path.join(dataDir, 'token'), () => crypto.randomBytes(32).toString('base64url')),
    webDir: path.resolve(import.meta.dirname, '../../web/dist'),
    githubApi: 'https://api.github.com',
    devOrigins: (env.BAOBAB_DEV_ORIGINS || '').split(',').filter(Boolean),
    allowedHosts: (env.BAOBAB_ALLOWED_HOSTS || '').toLowerCase().split(',').filter(Boolean),
    sandbox: env.BAOBAB_SANDBOX !== 'off',
    sandboxFolders: (env.BAOBAB_SANDBOX_FOLDERS || '').split(',').filter(Boolean).map(expand),
    ...overrides,
    dataDir,
  };
}
