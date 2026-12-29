# Architecture

One Node.js process on the person's computer serves the interface and does the work. The browser never touches files, keys or AI services itself.

```
browser  ──HTTP + WebSocket (token)──  server  ──  project folder, git, terminals, language servers
 Monaco, React                            │
                                          ├──  SQLite: settings, sealed keys, conversations, checkpoints, audit
                                          └──  the AI service you chose (the only outside connection, besides GitHub)
```

| Folder | What it holds |
|---|---|
| `packages/protocol` | The types both sides share. No code. |
| `apps/server/src/workspace` | Files, search, trash. `paths.ts` is the one place that decides whether a path is inside the project. |
| `apps/server/src/ai` | AI services. `types.ts` is the contract, `providers.ts` the only door. |
| `apps/server/src/agent` | Grandpa: `policy.ts` (what he may do), `tools.ts`, `runner.ts` (the loop), `checkpoints.ts` (undo), `history.ts` (shortening). |
| `apps/web/src/lib` | State and logic of the interface |
| `apps/web/src/components` | What is on the screen |
| `e2e` | Tests of the whole program in a browser |

## Decisions

**Runs on your computer, opens in a browser.** Projects stay local, it works offline, and one install covers Windows, macOS and Linux without a 100 MB desktop shell. The same server can later run in the cloud. A desktop wrapper can be added without changing it.

**Monaco, not a fork of Code OSS.** A fork is a very large codebase to keep up to date, and it could not use Microsoft's extension marketplace anyway. Monaco is MIT licensed and meant for this. The price: VS Code extensions do not work here.

**The server runs TypeScript as it is.** Node 22.18 strips types itself, so there is no server build. It allows only syntax that can be erased (no `enum`, no parameter properties); the type checker enforces this.

**SQLite, included in Node.** One file, no database to install. It uses write-ahead logging, so a power cut does not damage it.

**Projects are files, not database rows.** Any other program can open them. The database only knows where they are.

**Two ways to call tools.** Most services accept tool definitions. The Grandpa AI developer API does not have them, so `text-tools.ts` describes the tools in the prompt and reads calls from the reply. Each provider's `toolStyle` picks one.

**No model names in the code.** They are read from each service, so they do not go out of date.

## Database

`apps/server/src/db.ts` holds the schema as numbered migrations. Never edit one that was released; add another.

| Table | Purpose |
|---|---|
| `workspaces` | Known projects and when they were last opened |
| `settings` | Providers, limits |
| `secrets` | AI keys and the GitHub token, sealed with AES-256-GCM |
| `conversations`, `messages` | What was said. `context` is the shortened version sent to the AI |
| `checkpoints` | Each file as it was before a run changed it |
| `usage` | Tokens and cost for each request |
| `audit` | Everything that was done. Triggers refuse changes and deletions |

## How Grandpa works

1. A message starts a run. The project's outline and the attached files go with it.
2. The AI answers with text, tool calls, or both.
3. Every call goes through `policy.ts`, which allows it, refuses it, or asks the person. Policy is code: no text in a prompt or a file can change it.
4. File changes are saved in a checkpoint first. For a command, `snapshots.ts` copies the project's files before it and compares after it.
5. Results go back to the AI, until it is done, is stopped, or reaches a limit.

Specialists (architect, developer, debugger, tester, security, documentation) are the same loop with their own instructions and fewer tools. They work one after another, and their calls pass the same policy.

Long conversations are shortened when they outgrow the size set for the provider. The person's own messages stay on screen.

Commands run through `apps/server/src/sandbox.ts`. At start it runs a trial command, so "on" means that it worked, not that a program was found. If a project cannot be boxed in, the policy knows before it asks, and the person sees "No sandbox". A sandboxed command never falls back to running without one.

`apps/server/src/desktop.ts` starts the same server from an icon. It gives the browser a code that works once instead of the token, because other programs can see the address a browser is opened with. `scripts/package.mjs` makes the installers. There is no Electron: it would add a second browser to every download.

## Adding things

**An AI service that speaks OpenAI's format:** add an entry to `ai/presets.ts`. **Another format:** write an adapter with `complete` and `models` (see `ai/types.ts`), and test it against a stand-in server like those in `apps/server/test`.

**A tool for Grandpa:** add it to `agent/tools.ts` with a zod schema, decide in `agent/policy.ts` when it must ask, and add it to the lists of who may use it.

**A language server:** add a line to `SERVERS` in `lsp.ts`. Set `runsProjectCode` if it runs build scripts when it starts.

**A translation:** copy `apps/web/src/locales/fr.json`, translate the values and list it in `lib/i18n.ts`. A test fails if any text is missing.
