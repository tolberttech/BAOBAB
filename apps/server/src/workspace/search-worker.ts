/** Runs in a worker thread so a slow regular expression can be stopped without freezing the server. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import type { SearchMatch, SearchOptions, SearchResult } from '@baobab/protocol';
import ignoreModule, { type Ignore } from 'ignore';
import { isSensitive } from './paths.ts';
import { walkFiles } from './walk.ts';

const { root, options, skipSensitive } = workerData as { root: string; options: SearchOptions; skipSensitive: boolean };
const MAX_MATCHES = 1000, MAX_BYTES = 1024 * 1024;

const source = options.regex ? options.query : options.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pattern = new RegExp(options.wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])` : source, `gu${options.caseSensitive ? '' : 'i'}`);
const include = options.include?.trim()
  ? (ignoreModule as unknown as () => Ignore)().add(options.include.split(',').map((s) => s.trim()).filter(Boolean)) : null;

const matches: SearchMatch[] = [];
const files = new Set<string>();
let truncated = false;
outer: for await (const file of walkFiles(root)) {
  if (include && !include.ignores(file)) continue;
  if (skipSensitive && isSensitive(file)) continue;
  const abs = path.join(root, file);
  if (((await fs.stat(abs).catch(() => null))?.size ?? Infinity) > MAX_BYTES) continue;
  const data = await fs.readFile(abs).catch(() => null);
  if (!data || data.subarray(0, 8000).includes(0)) continue;
  const lines = data.toString('utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    pattern.lastIndex = 0;
    for (let m = pattern.exec(line); m; m = pattern.exec(line)) {
      if (!m[0]) { pattern.lastIndex += 1; if (pattern.lastIndex > line.length) break; continue; }
      if (matches.length >= MAX_MATCHES) { truncated = true; break outer; }
      const from = Math.max(0, m.index - 60);
      matches.push({ path: file, line: i + 1, column: m.index + 1, length: m[0].length, preview: line.slice(from, from + 240) });
      files.add(file);
    }
  }
}
parentPort!.postMessage({ matches, files: files.size, truncated } satisfies SearchResult);
