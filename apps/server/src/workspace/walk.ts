import fs from 'node:fs/promises';
import path from 'node:path';
import ignoreModule, { type Ignore } from 'ignore';

const ignore = ignoreModule as unknown as () => Ignore;
export const ALWAYS_SKIP = new Set(['.git', 'node_modules', '.hg', '.svn', '__pycache__', '.venv', 'venv', '.next', '.dart_tool', '.gradle', 'dist', 'build', 'target', '.cache']);

/** Yields the project's files, following .gitignore at every level. Links are not followed. */
export async function* walkFiles(root: string, start = ''): AsyncGenerator<string> {
  async function* visit(dir: string, rules: { base: string; ig: Ignore }[]): AsyncGenerator<string> {
    const abs = path.join(root, dir);
    const entries = await fs.readdir(abs, { withFileTypes: true }).catch(() => []);
    if (entries.some((e) => e.name === '.gitignore' && e.isFile())) {
      const text = await fs.readFile(path.join(abs, '.gitignore'), 'utf8').catch(() => '');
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
