# Security

Baobab Studio gives whoever is signed in a terminal and all files of the account it runs under. Its protection is about keeping everyone else out, and keeping the AI within limits.

## Who can reach it

- It listens on `127.0.0.1` only, unless you change that.
- Every request needs a random 256-bit token. The link carries it after the `#`, which browsers do not send over the network. WebSockets send it as their first message.
- It is not kept in a cookie: cookies are shared between ports, and the preview runs on another port.
- Requests from other websites (`Origin`) and under other host names (DNS rebinding) are refused.
- Twenty failed sign-ins in a minute block that address for the rest of it.
- A content security policy stops the interface from loading or running anything from outside.
- The website preview has its own port, so a page you preview cannot read the token. It never serves hidden files such as `.env`.

## Keys

AI keys and the GitHub token are sealed with AES-256-GCM. The browser can set them but never read them back. A saved key is deleted if you change the provider to another address.

The master key is a file in the data folder that only your account can read. This protects a copied or leaked database. It does **not** protect against another program running under your account. Set `BAOBAB_MASTER_KEY` to keep the key elsewhere.

## What Grandpa may do

| Action | Ask mode | Agent mode |
|---|---|---|
| Read and search project files | yes | yes |
| Read files that may hold secrets (`.env`, keys) | asks | asks |
| Create or edit files | no | yes, or asks if you review every edit |
| Delete a file | no | asks |
| Run a command in the sandbox | no | asks; you can allow that exact command for the conversation, or all harmless ones (below) |
| Run a command with the internet, or outside the sandbox | no | asks every time |
| Anything outside the project folder, or git's own files | no | no |

- You can allow one exact command for the rest of a conversation. Commands that delete, publish, deploy, use the network or need administrator rights always ask, and say why.
- Commands run without environment variables that look like secrets.
- Everything is written to an audit list that the program cannot change.

## The sandbox

On Linux and macOS, Grandpa's commands run in a sandbox. The question he asks says where a command will run.

| | In the sandbox |
|---|---|
| The project | can be changed |
| `.git` | can be read, not changed, so nothing planted there runs later outside |
| Files in the project that may hold keys (`.env`, `*.pem` and others) | hidden, except inside `node_modules` and Python environments |
| System programs and usual language tools | can be run, not changed |
| The rest of your home folder, other projects, Baobab Studio's data | cannot be read |
| The internet | closed, unless you allow it for that one command |

Commands that cannot work this way, such as `git commit`, ask to run outside it. They then have all your account's rights.

**Fewer questions.** With "Run harmless commands in the sandbox without asking", which is off until you choose it, a command runs unasked if it stays in the sandbox without the internet, matches none of the danger warnings, and undo covers the whole project. A command can hide what it does from the warnings; the sandbox and undo are what limit it then.

**Linux** uses [bubblewrap](https://github.com/containers/bubblewrap). Install it (`sudo apt install bubblewrap`, `sudo dnf install bubblewrap`) and start Baobab Studio again. **Ubuntu 24.04** also blocks it until you allow it:

```sh
sudo apt install apparmor-profiles
sudo cp /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/
sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict
```

**macOS** uses the system's own `sandbox-exec`. Apple calls that program deprecated, but still ships it.

**Windows** has no sandbox here. Run Baobab Studio inside WSL to get the Linux one.

**Settings → General** shows whether it is on, and why not. When it is off, commands still ask first and run with your rights.

## What this does not protect against

- **A command outside the sandbox can do anything your account can.** Read commands before you allow them. The danger warnings recognise common patterns and can be fooled: they inform, they are not a barrier.
- Allowing `npm test` for a conversation allows whatever the project's test script says at that moment, and Grandpa can edit that script.
- **The sandbox does not protect the project itself.** A command can change or delete its files, and what it leaves there (scripts, packages) runs outside the sandbox when you start it yourself.
- With the internet allowed, a command can send the project's code anywhere and reach other programs on this computer and network.
- The sandbox does not limit memory, disk or processor use, and it relies on the system's kernel having no holes.
- Text in a project can try to mislead the AI. The policy limits the damage; your judgement on approvals is part of the protection.
- Files Grandpa reads are sent to the AI service you chose. Use a local model for code that must not leave the computer.
- Undo does not cover files that git ignores, such as a local database, nor dependencies or very large files.
- Tasks, language servers and terminals run the project's own code. Only open projects you trust.

## Reporting a problem

Please report it privately to the repository's owner, not in a public issue.
