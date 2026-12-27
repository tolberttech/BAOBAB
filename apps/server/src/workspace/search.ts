import { Worker } from 'node:worker_threads';
import type { SearchOptions, SearchResult } from '@baobab/protocol';
import { UserError } from '../errors.ts';

export async function searchFiles(root: string, options: SearchOptions, { timeoutMs = 15_000, skipSensitive = false } = {}): Promise<SearchResult> {
  if (!options.query) return { matches: [], files: 0, truncated: false };
  if (options.regex) {
    try { new RegExp(options.query, 'u'); } catch (error) { throw new UserError(`That regular expression is not valid: ${(error as Error).message}`); }
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./search-worker.ts', import.meta.url), { workerData: { root, options, skipSensitive } });
    const timer = setTimeout(() => { reject(new UserError('The search took too long and was stopped. Try a simpler pattern.', 408, 'timeout')); void worker.terminate(); }, timeoutMs);
    worker.once('message', (result: SearchResult) => { clearTimeout(timer); resolve(result); });
    worker.once('error', (error) => { clearTimeout(timer); reject(error); });
    worker.once('exit', () => { clearTimeout(timer); reject(new Error('The search stopped early.')); });
  });
}
