# Known limitations

## Not built

- Accounts, teams, shared editing, cloud projects, payments
- Extensions and a marketplace, community, learning
- One-click deployment
- A step-by-step debugger with breakpoints. Grandpa can debug by running commands and reading output.
- GitHub issues and pull requests; other Git services in the import window (a full `https://` address of a public repository may work)
- Installers: Node.js must be installed first

## Not tested against the real thing

- **AI services.** Grandpa AI, OpenAI, Claude, OpenRouter and Ollama are tested against stand-in servers that speak their formats. No key was available for a run against the real ones. The first real run may show differences.
- **GitHub token features**: private repositories and the repository list. Importing a public repository was tested for real.
- **Installers** are not signed, so Windows and macOS warn about them, and they do not update themselves. There is none for Windows on ARM or Linux on ARM.
- **macOS and Windows.** The server's tests run there automatically. The interface was tried only on Linux.
- **Installation behind an HTTPS proxy.**
- **Safari, Firefox and real phones.** Browser tests use Chromium, including a phone-sized window.

## Languages

| Language | Support | Tested |
|---|---|---|
| TypeScript, JavaScript | Errors, completion, definitions, renaming; built in | yes |
| JSON, HTML, CSS, SCSS, Less | Completion, and errors except in HTML; built in | in use, no separate test |
| Python | Through pyright or basedpyright, if installed | yes, with pyright |
| Go, Rust, C, C++, PHP, Java, C#, Kotlin, Dart, Swift | Through the usual language server, if installed | no |
| About 70 others | Colours only | – |

- The TypeScript editor does not read `node_modules`. Imports from packages count as "any", and completion does not know them.
- Rust, Java, C#, Kotlin and Swift servers run the project's build scripts, so they start only when you press **Start** in the status bar.

## Grandpa

- On Windows his commands run without a sandbox. See [security](SECURITY.md#the-sandbox).
- In the sandbox, packages are downloaded again for each project, because a shared cache would let one project change another. On a costly connection, run the first install yourself in the terminal.
- On macOS a sandboxed command cannot open a local port without the internet permission, so tests that start a server need it.
- Undo covers his edits and the files a command changed in the project. It does not cover files git ignores, dependencies, files over 20 MB, projects over 300 MB, or anything outside the project. Changes other programs make while a command runs count as the command's.
- Specialists work one after another.
- He cannot search the web or see pictures.
- Costs are shown when the service reports them or you enter its prices. Token counts marked `~` are estimates.
- With the Grandpa AI service, tools are described in text because its API has no tool calls. This is less reliable than native tool calls.

## Interface

- Error messages from the server are in English in every language.
- French and Portuguese were not reviewed by native speakers.
- Files over 5 MB and files that are not text cannot be edited.
