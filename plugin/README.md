# PromptPartner for bexio

Work with your [bexio](https://www.bexio.com) accounting from Claude. Ask in plain language:
"Which invoices are overdue?", "Create a draft invoice for Muster AG for 3 hours of
consulting at CHF 150", "Book this receipt as a supplier bill", "How much did we earn last
quarter?". The plugin offers 351 tools covering invoices, quotes, orders, contacts, supplier
bills, expenses, bank payments, time tracking, projects, accounts and reports, plus a skill
that guides Claude through the common bookkeeping workflows and asks before anything is
issued, sent, paid or deleted.

This is an independent open-source project by PromptPartner.AI. It is not made or endorsed
by bexio AG.

## Setup

1. Install the plugin. In Claude Code:

   ```
   /plugin install promptpartner-bexio --marketplace PromptPartner/bexio-mcp-server
   ```

2. Create a personal access token at [developer.bexio.com](https://developer.bexio.com)
   (Personal Access Tokens) for the bexio company you want to use.
3. Enter the token when the plugin asks for it. It is stored in your system's secure
   storage.
4. Optional: turn on **Read-only mode** in the plugin's settings. Claude can then read
   your books but cannot create, change, book, send or delete anything.

Requires [Node.js](https://nodejs.org) 18 or newer.

## What the plugin runs and where data goes

- It starts the open-source MCP server
  [`@promptpartner/bexio-mcp-server`](https://www.npmjs.com/package/@promptpartner/bexio-mcp-server),
  pinned to an exact version, on your computer through `npx`.
- That server sends requests only to the official bexio API (`api.bexio.com`), with your
  token. It stores no data, writes no logs of your data and sends no analytics.
- It reads a local file only when you ask Claude to upload one (for example a receipt), and
  writes one only when you ask to download a file.

Privacy policy: [PRIVACY.md](https://github.com/PromptPartner/bexio-mcp-server/blob/master/PRIVACY.md).
Source code and issues: [github.com/PromptPartner/bexio-mcp-server](https://github.com/PromptPartner/bexio-mcp-server).

## License

MIT
