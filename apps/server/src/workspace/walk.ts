import fs from 'node:fs/promises';
import path from 'node:path';
import ignoreModule, { type Ignore } from 'ignore';

const ignore = ignoreModule as unknown as () => Ignore;
export const ALWAYS_SKIP = new Set(['.git', 'node_modules', '.hg', '.svn', '__pycache__', '.venv', 'venv', '.next', '.dart_tool', '.gradle', 'dist', 'build', 'target', '.cache']);

/** The .gitignore text of each folder, or null where there is none. */
export type IgnoreRules = Map<string, string | null>;

/**
 * Yields the project's files, following .gitignore at every level. Links are not followed.
 * With `known`, folders listed there use the rules listed, and the rules of other folders are added to it.
 */
export async function* walkFiles(root: string, start = '', known?: IgnoreRules): AsyncGenerator<string> {
  async function* visit(dir: string, rules: { base: string; ig: Ignore }[]): AsyncGenerator<string> {
    const abs = path.join(root, dir);
    const entries = await fs.readdir(abs, { withFileTypes: true }).catch(() => []);
    let text = known?.get(dir);
    if (text === undefined) {
      text = entries.some((e) => e.name === '.gitignore' && e.isFile()) ? await fs.readFile(path.join(abs, '.gitignore'), 'utf8').catch(() => '') : null;
      known?.set(dir, text);
    }
    if (text !== null) {
      rules = [...rules, { base: dir, ig: ignore().add(text) }];
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      const isDir = entry.isDirectory();
      if (isDir && ALWAYS_SKIP.has(entry.name)) continue;
      if (rules.some(({ base, ig }) => ig.ignores((base ? rel.slice(base.length + 1) : rel) + (isDir ? '/' : '')))) continue;
      if (isDir) yield* visit(rel, rules);
      else if (entry.isFile()) yield rel;
    }
  }
  yield* visit(start, []);
}
