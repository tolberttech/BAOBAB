/** Starter projects. Each one runs as it is, and has no dependency that must be downloaded unless its README says so. */
export interface Template { id: string; label: string; description: string; files: (name: string) => Record<string, string> }

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
const html = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export const TEMPLATES: Template[] = [
  { id: 'empty', label: 'Empty project', description: 'A README and nothing else.', files: (n) => ({ 'README.md': `# ${n}\n` }) },
  {
    id: 'website', label: 'Website', description: 'HTML, CSS and JavaScript. Opens in the preview, no install.',
    files: (n) => ({
      'README.md': `# ${n}\n\nA static website. Open the preview in Baobab Studio, or open \`index.html\` in a browser.\n`,
      'index.html': `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${html(n)}</title>
  <link rel="stylesheet" href="css/styles.css">
</head>
<body>
  <main>
    <h1>${html(n)}</h1>
    <p>Edit <code>index.html</code> and save: the preview updates by itself.</p>
    <button type="button" id="count">Pressed 0 times</button>
  </main>
  <script type="module" src="js/app.js"></script>
</body>
</html>
`,
      'css/styles.css': `:root {
  color-scheme: light dark;
  --brand: #1f6f43;
}
body {
  margin: 0;
  font: 1.0625rem/1.6 system-ui, sans-serif;
}
main {
  max-width: 40rem;
  margin: 15vh auto 0;
  padding: 0 1.25rem;
}
button {
  min-height: 2.75rem;
  padding: 0 1.25rem;
  border: 0;
  border-radius: 0.5rem;
  background: var(--brand);
  color: #fff;
  font: inherit;
  cursor: pointer;
}
`,
      'js/app.js': `const button = document.querySelector('#count');
let count = 0;

button.addEventListener('click', () => {
  count += 1;
  button.textContent = \`Pressed \${count} \${count === 1 ? 'time' : 'times'}\`;
});
`,
    }),
  },
  {
    id: 'node-api', label: 'Node.js API', description: 'A JSON API with tests. Uses only what Node includes.',
    files: (n) => ({
      'README.md': `# ${n}\n\nA JSON API with no dependencies (Node 20 or newer).\n\n- \`npm start\`: http://localhost:3000/api/notes\n- \`npm test\`\n`,
      '.gitignore': 'node_modules/\n.env\n',
      'package.json': json({ name: slug(n), version: '0.1.0', private: true, type: 'module', scripts: { start: 'node src/main.js', dev: 'node --watch src/main.js', test: 'node --test' } }),
      'src/main.js': `import { createApp } from './app.js';

const port = Number(process.env.PORT || 3000);
createApp().listen(port, () => console.log(\`Listening on http://localhost:\${port}\`));
`,
      'src/app.js': `import http from 'node:http';

const MAX_BODY = 100_000;

async function readJson(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > MAX_BODY) throw Object.assign(new Error('Body too large'), { status: 413 });
  }
  try { return JSON.parse(text); } catch { throw Object.assign(new Error('Send valid JSON'), { status: 400 }); }
}

/** Notes are kept in memory: they are gone when the server stops. */
export function createApp() {
  const notes = [];
  return http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (pathname !== '/api/notes') return send(404, { error: 'Not found' });
      if (req.method === 'GET') return send(200, notes);
      if (req.method !== 'POST') return send(405, { error: 'Method not allowed' });
      const { text } = await readJson(req);
      if (typeof text !== 'string' || !text.trim()) return send(400, { error: '"text" is required' });
      const note = { id: notes.length + 1, text: text.trim() };
      notes.push(note);
      return send(201, note);
    } catch (error) {
      return send(error.status ?? 500, { error: error.status ? error.message : 'Something went wrong' });
    }
  });
}
`,
      'test/app.test.js': `import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.js';

const app = createApp();
let url;
before(() => new Promise((resolve) => app.listen(0, () => { url = \`http://localhost:\${app.address().port}/api/notes\`; resolve(); })));
after(() => app.close());

const post = (body) => fetch(url, { method: 'POST', body: JSON.stringify(body) });

test('adds a note and lists it', async () => {
  assert.equal((await post({ text: 'Buy seeds' })).status, 201);
  assert.deepEqual(await (await fetch(url)).json(), [{ id: 1, text: 'Buy seeds' }]);
});

test('refuses an empty note', async () => {
  assert.equal((await post({ text: ' ' })).status, 400);
});
`,
    }),
  },
  {
    id: 'react', label: 'React app', description: 'React with Vite. Needs one npm install.',
    files: (n) => ({
      'README.md': `# ${n}\n\nReact with Vite. Run \`npm install\` once (needs internet), then \`npm run dev\`.\n`,
      '.gitignore': 'node_modules/\ndist/\n.env\n',
      'package.json': json({ name: slug(n), version: '0.1.0', private: true, type: 'module', scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' }, dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' }, devDependencies: { '@vitejs/plugin-react': '^6.0.0', vite: '^8.0.0' } }),
      'vite.config.js': `import react from '@vitejs/plugin-react';\nimport { defineConfig } from 'vite';\n\nexport default defineConfig({ plugins: [react()] });\n`,
      'index.html': `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>${html(n)}</title>\n</head>\n<body>\n  <div id="root"></div>\n  <script type="module" src="/src/main.jsx"></script>\n</body>\n</html>\n`,
      'src/main.jsx': `import { StrictMode } from 'react';\nimport { createRoot } from 'react-dom/client';\nimport { App } from './App.jsx';\n\ncreateRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);\n`,
      'src/App.jsx': `import { useState } from 'react';\n\nexport function App() {\n  const [count, setCount] = useState(0);\n  return (\n    <main>\n      <h1>{${JSON.stringify(n)}}</h1>\n      <button type="button" onClick={() => setCount(count + 1)}>Pressed {count}</button>\n    </main>\n  );\n}\n`,
    }),
  },
  {
    id: 'python', label: 'Python program', description: 'A command-line program with tests. Uses only what Python includes.',
    files: (n) => ({
      'README.md': `# ${n}\n\nA small expense tracker. Python 3.10 or newer, nothing to install.\n\n- \`python3 main.py add 250 "Bus fare"\`\n- \`python3 main.py total\`\n- \`python3 -m unittest\`\n`,
      '.gitignore': '__pycache__/\n.venv/\n.env\nexpenses.json\n',
      'main.py': `"""Command line: add expenses and show the total."""
import argparse
from pathlib import Path

from expenses import add, load, total

STORE = Path("expenses.json")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    new = commands.add_parser("add", help="record an expense")
    new.add_argument("amount", type=float)
    new.add_argument("note")
    commands.add_parser("total", help="show what was spent")
    args = parser.parse_args()

    if args.command == "add":
        add(STORE, args.amount, args.note)
    print(f"Total: {total(load(STORE)):.2f}")


if __name__ == "__main__":
    main()
`,
      'expenses.py': `"""Expenses kept in a JSON file."""
import json
from pathlib import Path


def load(store: Path) -> list[dict]:
    return json.loads(store.read_text()) if store.exists() else []


def add(store: Path, amount: float, note: str) -> None:
    if amount <= 0:
        raise ValueError("The amount must be more than zero")
    store.write_text(json.dumps([*load(store), {"amount": amount, "note": note}], indent=2))


def total(expenses: list[dict]) -> float:
    return sum(item["amount"] for item in expenses)
`,
      'test_expenses.py': `import tempfile
import unittest
from pathlib import Path

from expenses import add, load, total


class ExpensesTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = Path(folder.name) / "expenses.json"

    def test_total(self):
        add(self.store, 250, "Bus fare")
        add(self.store, 100, "Water")
        self.assertEqual(total(load(self.store)), 350)

    def test_refuses_zero(self):
        with self.assertRaises(ValueError):
            add(self.store, 0, "Nothing")


if __name__ == "__main__":
    unittest.main()
`,
    }),
  },
];
