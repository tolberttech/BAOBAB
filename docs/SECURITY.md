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
| Run a command | no | asks |
| Anything outside the project folder, or git's own files | no | no |

- You can allow one exact command for the rest of a conversation. Commands that delete, publish, deploy, use the network or need administrator rights always ask, and say why.
- Commands run without environment variables that look like secrets.
- Everything is written to an audit list that the program cannot change.

## What this does not protect against

- **An approved command can do anything your account can.** There is no sandbox yet. Read commands before you allow them. The danger warnings recognise common patterns and can be fooled: they inform, they are not a barrier.
- Allowing `npm test` for a conversation allows whatever the project's test script says at that moment, and Grandpa can edit that script.
- Text in a project can try to mislead the AI. The policy limits the damage; your judgement on approvals is part of the protection.
- Files Grandpa reads are sent to the AI service you chose. Use a local model for code that must not leave the computer.
- Undo covers Grandpa's file edits, not what commands did.
- Tasks, language servers and terminals run the project's own code. Only open projects you trust.

## Reporting a problem

Please report it privately to the repository's owner, not in a public issue.
