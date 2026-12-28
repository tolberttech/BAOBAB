import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { score } from '../src/lib/score.ts';
import { texts } from './texts.ts';

test('every text of the interface is translated, with the same placeholders', () => {
  const all = texts();
  assert.ok(all.length > 300, 'the texts were found');
  for (const language of ['fr', 'pt']) {
    const dictionary = JSON.parse(fs.readFileSync(new URL(`../src/locales/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;
    assert.deepEqual(all.filter((x) => !dictionary[x]), [], `${language}: missing`);
    assert.deepEqual(Object.keys(dictionary).filter((x) => !all.includes(x)), [], `${language}: no longer used`);
    const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const [english, translated] of Object.entries(dictionary)) assert.equal(holes(translated), holes(english), `${language}: ${english}`);
  }
});

test('go to file puts the best match first', () => {
  const best = (search: string, files: string[]) => files.map((f) => [f, score(f, search)] as const).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])[0]?.[0];
  assert.equal(best('app', ['src/wrapper.ts', 'src/app.ts', 'application/readme.md']), 'src/app.ts');
  assert.equal(best('srvapp', ['web/app.ts', 'server/app.ts']), 'server/app.ts');
  assert.equal(best('zzz', ['a.ts']), undefined);
});
