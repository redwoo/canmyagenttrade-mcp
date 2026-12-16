# Can My Agent Trade? — MCP server

Ask your AI agent which brokers, crypto exchanges and prediction markets it can connect to, how deep the integration goes, and whether you can open an account from your country.

- **Server URL:** `https://canmyagenttrade.com/mcp` (MCP Streamable HTTP, no sign-in, read-only)
- **MCP Registry:** `com.canmyagenttrade/mcp` — [`server.json`](server.json), domain-verified namespace
- **Website:** https://canmyagenttrade.com
- **Data in this repo:** [`data/`](data/) — a snapshot of the site's public JSON, refreshed after each data update

The data covers 73 platforms and 23 agent clients (Claude, ChatGPT, Codex, Cursor, Gemini CLI, OpenClaw, OpenCode and more). Every fact is marked **verified** (a person opened the source on the date shown) or **reported** (first-pass research, not yet checked).

This is information, not investment advice. Check each platform's own terms before you connect an agent to a real account.

## Add it to your agent

| Client | How |
| --- | --- |
| Claude (web, desktop) | Settings → Connectors → Add custom connector → paste the server URL |
| Claude Code | `claude mcp add --transport http canmyagenttrade https://canmyagenttrade.com/mcp` |
| Codex CLI | `codex mcp add canmyagenttrade --url https://canmyagenttrade.com/mcp` |
| Cursor | `~/.cursor/mcp.json` → `{"mcpServers":{"canmyagenttrade":{"url":"https://canmyagenttrade.com/mcp"}}}` |
| VS Code (Copilot agent mode) | `.vscode/mcp.json` → `{"servers":{"canmyagenttrade":{"type":"http","url":"https://canmyagenttrade.com/mcp"}}}` |
| OpenCode | `opencode.json` → `{"mcp":{"canmyagenttrade":{"type":"remote","url":"https://canmyagenttrade.com/mcp"}}}` |
| ChatGPT | Turn on Developer Mode, then add an app with the server URL |
| Anything else that speaks MCP over HTTP | The server URL |

Then ask things like:

- "Which brokers can Claude place orders with if I live in Singapore?"
- "Can Codex trade on Binance? How do I set it up?"
- "Compare Robinhood, IBKR and Webull for an agent that should never be able to withdraw."
- "Which prediction markets have an official MCP?"

## Tools

| Tool | Answers |
| --- | --- |
| `find_platforms` | Platforms filtered by country, agent, market, minimum level, order placement |
| `get_platform` | Everything we know about one platform: level, evidence, guardrails, docs, country availability |
| `check_fit` | Can agent X use platform Y, how, and is it open in my country |
| `compare_platforms` | 2–4 platforms side by side |
| `list_agents` | Agent clients and their MCP support |
| `list_countries`, `list_markets` | Lookups |
| `report_issue` | Tell us something is wrong or missing; returns a prefilled GitHub issue link and a receipt |
| `ask_question` | Queue a question for human review (no guaranteed reply, no personal data) |
| `search_answers` | Search answers a human reviewed and published |
| `get_submission_status` | Check a `report_issue` or `ask_question` receipt without exposing stored details |

## Integration levels

| Level | Name | Meaning |
| --- | --- | --- |
| 0 | No API | No official trading API |
| 1 | API only | Public API; an agent needs code written for it |
| 2 | Community or data-only MCP | MCP only from the community, or official MCP for public market data only |
| 3 | Official local MCP | Official MCP or agent SDK that runs on your machine with your API keys |
| 4 | Official hosted MCP | Hosted MCP you add by URL and sign in to with OAuth |
| 5 | Listed and can trade | Level 4, listed in a major agent directory, can place orders, has guardrails |

## Report a problem

- Wrong or outdated data: [open a correction](https://github.com/redwoo/canmyagenttrade-mcp/issues/new?template=correction.yml) with a source link.
- Missing platform or agent client: use the matching issue template.
- Or let your agent call `report_issue`.

## Privacy

The server logs the tool name, the arguments your agent sends, the country from the network and the client name. It does not log IP addresses. Logs are kept up to 180 days and used to fix data and add platforms.

## Licence

- Code: [MIT](LICENSE)
- Data in `data/` and returned by the server: [CC BY-NC 4.0](LICENSE-DATA). Non-commercial use with attribution to canmyagenttrade.com. Commercial use needs written permission: canmyagenttrade@gmail.com.

Some platform links on the website may be referral links; the MCP server never returns referral links.

## Listings

- **Official MCP Registry:** `com.canmyagenttrade/mcp` (`server.json`)
- **Glama:** [Can My Agent Trade? connector](https://glama.ai/mcp/connectors/com.canmyagenttrade/can-my-agent-trade) — browse the tools, quality score and health status, or test it in [MCP Inspector](https://glama.ai/mcp/inspector)
