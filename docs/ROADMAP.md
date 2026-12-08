# Roadmap

Ideas adopted from similar open projects (checked 2026-12-08):

- Per-cell evidence and verification date for every capability, in the style of [blues/canimcp](https://github.com/blues/canimcp).
- Machine-readable client capability fields aligned with [apify/mcp-client-capabilities](https://github.com/apify/mcp-client-capabilities).
- Exchange capability fields (countries, sandbox, order types) aligned with [ccxt](https://github.com/ccxt/ccxt).
- Four-state values (yes / partial / no / unknown); unverified never becomes "no".
- Guardrail fields: read-only keys, tool allow-lists, paper by default, human approval, size and rate limits, kill switch, audit log, withdrawal impossible.
- Weekly triage of issues and server feedback; monthly link and stale-evidence checks (stale is flagged, not flipped).
- Evidence also records tested_version and source_url; partial capability gets its own cell ([blues/canimcp](https://github.com/blues/canimcp)).
- Client records include clientInfo, protocol version and resources/prompts/tools; a live handshake overrides static directory listings ([apify/mcp-client-capabilities](https://github.com/apify/mcp-client-capabilities)).
- Client support matrix marks partial support with evidence links for Claude, ChatGPT, Cursor, OpenClaw ([modelcontextprotocol/modelcontextprotocol](https://github.com/modelcontextprotocol/modelcontextprotocol)).
- Country availability uses allowed / restricted / blocked / unknown with legal entity and effective date ([ccxt](https://github.com/ccxt/ccxt)).
- Per-entity YAML source; the matrix and MCP tool responses are generated from data, not hand-written ([blues/canimcp](https://github.com/blues/canimcp), [awesome-selfhosted/awesome-selfhosted-data](https://github.com/awesome-selfhosted/awesome-selfhosted-data)).
- Issue forms are robot-validated and open a PR automatically; one fact change per PR, reviewed by a maintainer, no paid placements ([public-apis/public-apis](https://github.com/public-apis/public-apis)).
- Guardrails add per-client config, order types, and position / drawdown / ADV caps ([alpacahq/alpaca-mcp-server](https://github.com/alpacahq/alpaca-mcp-server), [openai/openai-agents-python](https://github.com/openai/openai-agents-python)).
