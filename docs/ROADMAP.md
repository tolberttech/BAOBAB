# Roadmap

| Phase | State |
|---|---|
| 1. Core IDE | Built, except a step-by-step debugger |
| 2. Grandpa AI | Built |
| 3. Agents | Built: planning, tools, approvals, undo, specialists, a sandbox for commands. Next: specialists at the same time |
| 4. Cloud | Not started |
| 5. Extensions and community | Not started |
| 6. Global expansion | Started: French and Portuguese, phone layout |

## Next, in this order

1. **Fewer questions:** as a choice, let harmless commands run in the sandbox without asking. It first needs an undo for what commands change.
2. **Installers** for Windows, macOS and Linux, so that Node is not needed first. A small desktop shell around the same server.
3. **A debugger** through the Debug Adapter Protocol, starting with Node and Python.
4. **Pull requests and issues** from GitHub, then GitLab.
5. **Types from installed packages** in the TypeScript editor, by running its language server beside the others.

## Phase 4: Baobab Cloud

Each person gets a container that runs this same server. In front of it sit accounts, a gateway and PostgreSQL for accounts, teams and billing. What must be true before launch:

- a container per person, with no shared kernel for untrusted code (gVisor or Firecracker), and limits on processor, memory, disk and network
- real accounts (passkeys, OAuth) in place of the single token
- keys in a managed key service
- working together in one file, which needs a shared document format such as Yjs
- hosting in or near Africa, measured by delay from Monrovia, Lagos, Nairobi and Johannesburg

Deployment to services such as Vercel, Netlify or Render comes one at a time. Each is offered only once it has been tested against the real service.

## Phase 5: Extensions and community

Extensions run in a separate process and list the permissions they need. Start with themes, languages, templates and tools for Grandpa (MCP servers), then open an API. A marketplace needs signing, review and a way to withdraw bad extensions first. Learning paths and showcases follow the first users.

## Phase 6: Languages and places

French and Portuguese need review by native speakers. Next candidates: Swahili, Hausa, Yoruba, Amharic, Arabic (which also needs right-to-left layout). Speakers should choose the words, not a machine.

## Earning money

Nothing is charged and no payment code exists. The design to test:

- **Free:** the program on your own computer, with your own AI key. It costs nothing to serve.
- **Pro:** Grandpa AI use included, cloud projects, backup
- **Teams, schools and companies:** shared projects, administration, support

Prices belong in the billing service's settings, never in the code. Mobile money (Orange Money, MTN MoMo, M-Pesa) matters as much as cards, through a provider that covers Liberia and its neighbours. The usage table already records tokens and cost for each request, which metering needs.

## Decisions for the owner

- **Licence.** Without one, nobody else may legally use or change this public code. MIT or Apache-2.0 invite the widest use. AGPL-3.0 stops others from selling a closed cloud version. A source-available licence keeps commercial rights.
- **Name.** Check that "Baobab Studio" is free as a trademark, and in the GNOME world, where "Baobab" is the disk usage program.
