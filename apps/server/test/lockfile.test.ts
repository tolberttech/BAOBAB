import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

test('the lockfile holds the binaries of every system, not only of the one it was made on', () => {
  const { packages } = JSON.parse(fs.readFileSync(new URL('../../../package-lock.json', import.meta.url), 'utf8')) as { packages: Record<string, { optionalDependencies?: Record<string, string> }> };
  const names = new Set(Object.keys(packages).map((p) => p.split('node_modules/').pop()));
  const missing = Object.values(packages).flatMap((p) => Object.keys(p.optionalDependencies ?? {})).filter((n) => !names.has(n));
  assert.deepEqual(missing, [], 'npm drops them when a lockfile is updated beside node_modules: delete both and install again');
});
