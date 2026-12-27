import fs from 'node:fs/promises';
import path from 'node:path';
import { UserError, codeOf } from '../errors.ts';

const outside = () => new UserError('That path is outside the project folder.', 403, 'outside_workspace');
const contains = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
};

/** Cleans a path from a client or an AI model into 'a/b/c' form. Refuses anything that points outside. */
export function cleanRelative(input: string): string {
  if (typeof input !== 'string' || input.includes('\0')) throw new UserError('That is not a valid path.');
  const slashed = input.replace(/\\/g, '/');
  if (slashed.startsWith('/') || /^[a-z]:/i.test(slashed)) throw outside();
  const normal = path.posix.normalize(slashed || '.').replace(/^\.$|^\.\//, '').replace(/\/$/, '');
  if (normal === '..' || normal.startsWith('../')) throw outside();
  return normal;
}

/**
 * The absolute path for a workspace-relative one. Symbolic links are followed first, so a link inside the project
 * cannot be used to reach a file outside it.
 */
export async function resolveInside(root: string, input: string): Promise<string> {
  const rel = cleanRelative(input);
  const realRoot = await fs.realpath(root);
  const target = path.resolve(realRoot, rel);
  if (!contains(realRoot, target)) throw outside();
  let existing = target;
  const missing: string[] = [];
  for (;;) {
    try {
      const real = await fs.realpath(existing);
      if (!contains(realRoot, real)) throw outside();
      return path.join(real, ...missing.reverse());
    } catch (error) {
      if (codeOf(error) !== 'ENOENT' && codeOf(error) !== 'ENOTDIR') throw error;
      // A dangling link would be followed by a later write, so it counts as pointing outside.
      if (await fs.lstat(existing).then((s) => s.isSymbolicLink(), () => false)) throw outside();
      missing.push(path.basename(existing));
      existing = path.dirname(existing);
    }
  }
}

/** Files that usually hold credentials. The AI must ask before it reads or changes one. */
export function isSensitive(rel: string): boolean {
  const name = path.posix.basename(rel).toLowerCase();
  if (/\.(example|sample|template)$/.test(name)) return false;
  return /^\.env(\.|$)/.test(name) || /\.(pem|key|p12|pfx|keystore|jks)$/.test(name) || /^id_(rsa|dsa|ecdsa|ed25519)/.test(name)
    || ['.npmrc', '.pypirc', '.netrc', '.git-credentials', 'credentials', 'credentials.json', 'service-account.json', 'secrets.json', 'secrets.yml', 'secrets.yaml', '.htpasswd'].includes(name)
    || /(^|\/)\.(ssh|aws|gnupg)(\/|$)/.test(rel.toLowerCase());
}
export const isGitInternal = (rel: string) => /(^|\/)\.git(\/|$)/i.test(rel);
