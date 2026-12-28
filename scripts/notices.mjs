/** Writes THIRD_PARTY_NOTICES.md: every package that runs in Baobab Studio, with its licence. Run it after changing dependencies. */
import fs from 'node:fs';
import path from 'node:path';

const ALLOWED = /^(MIT|ISC|0BSD|BSD-[23]-Clause|Apache-2\.0|OFL-1\.1|BlueOak-1\.0\.0|Python-2\.0|CC0-1\.0|Unlicense|\(MPL-2\.0 OR Apache-2\.0\))$/;
const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8')).packages;
const packages = Object.entries(lock).filter(([p, x]) => p.includes('node_modules/') && !x.dev && !x.link)
  .map(([p, x]) => ({ dir: p, name: p.split('node_modules/').pop(), version: x.version, license: x.license ?? 'unknown', optional: Boolean(x.optional || x.devOptional) }))
  .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

const odd = packages.filter((p) => !ALLOWED.test(p.license));
if (odd.length) { console.error('Look at these licences before shipping:', odd.map((p) => `${p.name} ${p.license}`)); process.exitCode = 1; }

const texts = new Map();
for (const p of packages) {
  const file = fs.existsSync(p.dir) && fs.readdirSync(p.dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
  if (!file) continue;
  const text = fs.readFileSync(path.join(p.dir, file), 'utf8').trim();
  texts.set(text, [...(texts.get(text) ?? []), p.name]);
}
fs.writeFileSync('THIRD_PARTY_NOTICES.md', `# Third-party notices

Made by \`node scripts/notices.mjs\` from the lockfile. Baobab Studio contains or uses the packages below.
The editor is [Monaco](https://github.com/microsoft/monaco-editor) (MIT), the component Microsoft publishes for use in other products.
Baobab Studio is not built from VS Code or Code OSS, contains none of Microsoft's branding, and does not use the Visual Studio Marketplace, whose terms allow only Microsoft products.

| Package | Version | Licence |
|---|---|---|
${packages.map((p) => `| ${p.name} | ${p.version} | ${p.license} |`).join('\n')}

## Licence texts

${[...texts].map(([text, names]) => `### ${[...new Set(names)].join(', ')}\n\n\`\`\`text\n${text}\n\`\`\``).join('\n\n')}
`);
console.log(`${packages.length} packages, ${texts.size} licence texts`);
