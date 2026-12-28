import fs from 'node:fs';
import path from 'node:path';
import { PRESETS } from '../../server/src/ai/presets.ts';
import { TEMPLATES } from '../../server/src/templates.ts';

const web = path.resolve(import.meta.dirname, '../src'), server = path.resolve(import.meta.dirname, '../../server/src');
/** Every text the interface can show, read from the source: t('…') calls, and the server's fixed texts that go through t(). */
export function texts(): string[] {
  const found = new Set<string>();
  const literal = (s: string) => s.replace(/\\(['\\])/g, '$1');
  for (const f of fs.readdirSync(web, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(f)) continue;
    const source = fs.readFileSync(path.join(web, f), 'utf8');
    for (const m of source.matchAll(/(?<![\w.])t\(\s*'((?:[^'\\]|\\.)*)'/g)) found.add(literal(m[1]!));
    for (const m of source.matchAll(/(?<![\w.])t\([^'()]*\? '((?:[^'\\]|\\.)*)' : '((?:[^'\\]|\\.)*)'/g)) { found.add(literal(m[1]!)); found.add(literal(m[2]!)); }
  }
  const grandpa = fs.readFileSync(path.join(web, 'lib/grandpa.ts'), 'utf8');
  for (const m of /ENDINGS[^{]*\{([\s\S]*?)\};/.exec(grandpa)![1]!.matchAll(/: '((?:[^'\\]|\\.)+)'/g)) found.add(literal(m[1]!));
  const policy = fs.readFileSync(path.join(server, 'agent/policy.ts'), 'utf8');
  for (const m of policy.matchAll(/\/i?, '([^']+)'\],/g)) found.add(m[1]!);
  for (const m of policy.matchAll(/kind: 'ask', reason: (?:danger \?\? )?'([^']+)'/g)) found.add(m[1]!);
  for (const m of fs.readFileSync(path.join(server, 'agent/runner.ts'), 'utf8').matchAll(/type: 'notice', text: '([^']+)'/g)) found.add(m[1]!);
  for (const x of TEMPLATES) { found.add(x.label); found.add(x.description); }
  for (const p of PRESETS) if (p.note) found.add(p.note);
  return [...found];
}
