<p align="center"><img src="apps/web/public/brand/baobab-studio.webp" width="480" alt="Baobab Studio. Build. Create. Innovate."></p>

# Baobab Studio

A development environment with a coding agent built in. It runs on your own computer, opens in your browser, and works without the internet for everything except the AI service you choose. The agent is called Grandpa.

![Grandpa fixing a bug: his steps, his plan, and a command waiting for permission](docs/screenshot.png)
*The replies in this picture come from the scripted stand-in the tests use, not from a live AI service.*

**What works today**

- **Projects**: start from a template, open a folder, or import from GitHub.
- **Editor**: Monaco, with tabs, split view, diffs, search, and go to file. Unsaved text survives a crash or power cut.
- **Languages**: real errors, completion and go to definition for TypeScript, JavaScript, JSON, HTML and CSS. Python, Go, Rust, C/C++, PHP, Java, C#, Kotlin, Dart and Swift connect to their language server when it is installed. [What has been tested](docs/LIMITATIONS.md#languages)
- **Terminal, tasks and website preview**, with a phone and tablet size.
- **Git**: history, staging, diffs, branches, pull and push.
- **Grandpa**: answers questions about your project, plans, edits files, runs commands and tests, and hands work to specialists. He asks before he runs a command, runs it in a sandbox on Linux and macOS, shows every changed file, and can undo the changes.
- **Any AI service**: Grandpa AI, OpenAI, Claude, OpenRouter, a free local model with Ollama, or any OpenAI-compatible address. You see the tokens used and can set a daily limit.
- **English, French and Portuguese**, dark and light, desktop and phone.

Cloud hosting, accounts, payments, extensions and community features are **not built**. See the [roadmap](docs/ROADMAP.md) and [known limitations](docs/LIMITATIONS.md).

## Install

Installers for Windows, macOS and Linux need nothing else on the computer. None is published yet: [how to make and use them](docs/DEPLOYMENT.md#installers). Or run it from the source:

You need [Node.js](https://nodejs.org) 22.18 or newer, and Git. On Linux, also install [bubblewrap](docs/SECURITY.md#the-sandbox) so that Grandpa's commands run in a sandbox.

```sh
git clone https://github.com/tolberttech/BAOBAB.git
cd BAOBAB
npm install
npm run build
npm start
```

Open the link it prints. The link signs your browser in, so keep it to yourself.

## Connect Grandpa

Open **Settings → AI providers**, choose a service, paste your key, press **Save and list models** and pick a model. For Grandpa AI, [get a key here](https://libgrandpaai.com/get-key.html). For no key and no internet, install [Ollama](https://ollama.com), download a model and choose it.

Keys are encrypted on your computer. They are never sent to the browser or saved in your project.

## Configure

Everything has a working default. To change ports, folders or keys, copy `.env.example` to `.env`. To reach it from another computer, read [deployment](docs/DEPLOYMENT.md) first.

## Develop

```sh
npm run dev         # server and interface, reloading as you edit
npm run typecheck
npm test            # server and interface tests, with a stand-in AI service
npm run build && npm run test:e2e   # the whole program in a real browser
npm run check       # all of the above
```

The browser tests need Chromium once: `npx playwright install chromium`.

## Documentation

- [Architecture](docs/ARCHITECTURE.md): parts, decisions, database, how to add an AI service, a tool or a language
- [Security](docs/SECURITY.md): what protects you, and what does not
- [Deployment](docs/DEPLOYMENT.md)
- [Roadmap](docs/ROADMAP.md)
- [Known limitations](docs/LIMITATIONS.md)
- [Third-party notices](THIRD_PARTY_NOTICES.md)

## Licence

No licence has been chosen yet, so all rights are reserved by the owner.
