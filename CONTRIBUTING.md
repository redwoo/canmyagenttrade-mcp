# Contributing

The data lives in the website's source and is published here as a snapshot. Please do not open pull requests against `data/`: they are overwritten on the next sync. Open an issue instead.

## What we need most

1. **Corrections with a source.** A change becomes *verified* only when someone opens an official source (the platform's docs, help centre, terms, or a regulator register) and records the date.
2. **New agent clients** and how they add MCP servers.
3. **Country availability** with a link to the platform's restricted-countries page.
4. **Guardrails**: whether an agent can withdraw, whether there is a separate agent account, order limits, approval defaults.

## How a report is handled

1. New issues are triaged weekly.
2. If the source checks out, the site data is updated and marked verified with the check date.
3. The issue is closed with a link to the changed page.

If you work for a platform, say so in the issue. Platforms cannot pay for a listing or a higher level.

## Code

`src/mcp.ts` mirrors the server code that runs at `https://canmyagenttrade.com/mcp`. Bug reports about the server are welcome; the canonical code is deployed from a private repository, so a fix may land without a PR here.
