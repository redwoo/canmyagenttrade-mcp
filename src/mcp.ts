// Public, stateless MCP server for Can My Agent Trade? (SPEC v8).
// Pure protocol + tool logic so node:test can import it without a Worker runtime.
// @ts-ignore -- Node needs the explicit .ts extension; tsc's Bundler mode does not.
import { LEVELS, clients, fit, platforms, type AgentClient, type Platform } from "./data/platforms.ts";
// @ts-ignore -- same explicit-extension exception.
import { availability } from "./data/availability.ts";
// @ts-ignore -- same explicit-extension exception.
import { countries } from "./data/countries.ts";
// @ts-ignore -- same explicit-extension exception.
import { integrationDocs } from "./data/docs.ts";
// @ts-ignore -- same explicit-extension exception.
import { MARKETS, MARKET_BY_KEY, inMarket } from "./markets.ts";
// @ts-ignore -- same explicit-extension exception.
import { canTradeLabel, capabilitySentence, firstDocUrl, verdictFor } from "./fit.ts";
// @ts-ignore -- same explicit-extension exception.
import { hasLocalGateway, hasPaperTrading, platformAgentPrompt, platformGotchas, requiresApproval } from "./traits.ts";
// @ts-ignore -- same explicit-extension exception.
import { insertQuestion, searchPublishedQuestions, type QaSearchHit } from "./qa.ts";

export const MCP_PATH = "/mcp";
export const SERVER_NAME = "canmyagenttrade";
export const SERVER_VERSION = "1.0.16";
export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
export const SOURCE = "https://canmyagenttrade.com";
export const LICENSE = "Data CC BY-NC 4.0";
export const DISCLAIMER = "Informational. Not investment advice. Check the platform's own terms.";
export const MCP_SERVER_URL = `${SOURCE}${MCP_PATH}`;
export const ISSUE_REPO = "https://github.com/redwoo/canmyagenttrade-mcp";

export const INSTRUCTIONS = [
  "Can My Agent Trade? answers: can a given AI agent client (Claude, ChatGPT, Codex, Cursor, ...) use a given broker, crypto exchange, wallet or prediction market?",
  "Every fact keeps its status. verified means a person opened the source on the checked date; reported means first-pass research that has not yet been checked. Country availability follows each platform's own terms; a missing cell is unknown, not a yes.",
  "All tools are read-only except report_issue, which stores a correction request, and ask_question, which queues a question for human review. Output never contains referral or affiliate links: links use the platform's own website and our page URL.",
  "Informational only, not investment advice. Trading and crypto assets involve risk. Check the platform's own terms before connecting an agent.",
].join(" ");

export const CFD_WARNING =
  "CFDs and leveraged forex are complex products and carry a high risk of losing money rapidly due to leverage. Most retail investor accounts lose money when trading CFDs. Check the provider's own risk disclosure for its figure, and consider whether you can afford to take the high risk of losing your money.";

const latestDate = (values: Array<string | undefined>): string =>
  values.filter((value): value is string => Boolean(value)).sort().at(-1) ?? "";

/** Latest source-check date across platforms, clients, docs and verified availability cells. */
export const DATA_UPDATED = latestDate([
  ...platforms.flatMap((platform) => platform.evidence.map((evidence) => evidence.checked)),
  ...clients.flatMap((client) => client.evidence.map((evidence) => evidence.checked)),
  ...Object.values(integrationDocs)
    .flat()
    .map((doc) => doc.checked),
  ...Object.values(availability).flatMap((entry) =>
    Object.values(entry.verified ?? {}).map((cell) => cell.checked)
  ),
]);

// ---------------------------------------------------------------------------
// JSON-RPC / MCP transport
// ---------------------------------------------------------------------------

export type JsonRpcId = string | number | null;

export interface JsonRpcErrorBody {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcErrorBody;
}

export interface McpLogEntry {
  ts: string;
  method: string;
  tool: string | null;
  args: string | null;
  result_count: number | null;
  is_error: number;
  country: string | null;
  client: string | null;
  ms: number | null;
}

export interface FeedbackInput {
  ts: string;
  platform: string | null;
  topic: string;
  details: string;
  source_url: string | null;
  client: string | null;
}

export interface McpContext {
  /** ISO-2 country from request.cf.country; used only as a log value. */
  country?: string | null;
  /** initialize clientInfo, or the first User-Agent token. Never an IP. */
  client?: string | null;
  /** ISO timestamp; tests pin this. */
  now?: string;
  onLog?: (entry: McpLogEntry) => void;
  insertFeedback?: (row: FeedbackInput) => Promise<number>;
  /** Shared D1 binding. ask_question and search_answers fail soft when it is missing. */
  db?: D1Database;
}

export interface JsonSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations: Record<string, boolean>;
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

export const MCP_TOOLS: McpTool[] = [
  {
    name: "find_platforms",
    title: "Find platforms",
    description:
      "Rank brokers, exchanges, wallets and prediction markets by how deeply an AI agent can use them. Filter by country, agent client, market, minimum level and whether orders can be placed.",
    inputSchema: {
      type: "object",
      properties: {
        country: { type: "string", pattern: "^[A-Za-z]{2}$", description: "ISO-2 country code, e.g. SG." },
        agent: { type: "string", description: "Agent client slug or name, e.g. claude, chatgpt, cursor." },
        market: {
          type: "string",
          enum: MARKETS.map((market) => market.key),
          description: "Market group: stocks, options, futures, forex, cfd, crypto or prediction.",
        },
        min_level: { type: "integer", minimum: 0, maximum: 5, default: 0, description: "Minimum integration level (0-5)." },
        can_place_orders: {
          type: "boolean",
          description: "When true, only platforms whose agent can place orders; when false, only platforms that cannot.",
        },
        paper_trading: {
          type: "boolean",
          description: "When true, only platforms with documented paper, demo, sandbox or testnet trading.",
        },
        requires_approval: {
          type: "boolean",
          description: "When true, only platforms whose agent places orders with user approval.",
        },
        include_unconfirmed_country: {
          type: "boolean",
          default: false,
          description: "Also include platforms whose availability in the country is unknown.",
        },
        limit: { type: "integer", minimum: 1, maximum: 25, default: 10, description: "Rows to return (1-25)." },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "get_platform",
    title: "Get one platform",
    description:
      "Full record for one platform: products, level and evidence, MCP mode and URL, auth, capabilities, guardrails, directories, docs, availability for every country, CFD flag and page URL.",
    inputSchema: {
      type: "object",
      properties: {
        platform: { type: "string", description: "Slug or case-insensitive name/alias, e.g. ibkr or Interactive Brokers." },
      },
      required: ["platform"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "check_fit",
    title: "Check one agent/platform pair",
    description:
      "The same answer as the site's home page: verdict sentence, capability sentence, level, fit, statuses, first official setup doc and a country note.",
    inputSchema: {
      type: "object",
      properties: {
        agent: { type: "string", description: "Agent client slug or name." },
        platform: { type: "string", description: "Platform slug or name/alias." },
        country: { type: "string", pattern: "^[A-Za-z]{2}$", description: "Optional ISO-2 country code." },
      },
      required: ["agent", "platform"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "list_agents",
    title: "List agent clients",
    description:
      "Agent clients with remote/local MCP support, open-source status and the number of platforms whose official docs name them.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", enum: ["chat", "coding", "agent"], description: "Filter by client category." },
        open_source_only: { type: "boolean", default: false, description: "Only clients whose source is open." },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "compare_platforms",
    title: "Compare platforms",
    description:
      "Side-by-side rows of key fields for two to four platforms, optionally with one agent client and one country.",
    inputSchema: {
      type: "object",
      properties: {
        platforms: {
          type: "array",
          minItems: 2,
          maxItems: 4,
          items: { type: "string" },
          description: "Two to four platform slugs or names.",
        },
        agent: { type: "string", description: "Optional agent client slug or name." },
        country: { type: "string", pattern: "^[A-Za-z]{2}$", description: "Optional ISO-2 country code." },
      },
      required: ["platforms"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "list_countries",
    title: "List countries",
    description: "The 45 countries on the site with counts of confirmed, unknown and unavailable platforms.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: "list_markets",
    title: "List markets",
    description: "The market groups used by find_platforms, with the number of platforms in each.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: "report_issue",
    title: "Report an issue",
    description:
      "Store a correction or missing-data report and return a prefilled GitHub issue URL. Do not send an email address or any contact field; this tool has no such fields.",
    inputSchema: {
      type: "object",
      properties: {
        platform: { type: "string", description: "Optional platform slug or name the report is about." },
        topic: {
          type: "string",
          enum: ["wrong_data", "missing_platform", "missing_agent", "other"],
          description: "What kind of issue this is.",
        },
        details: { type: "string", minLength: 1, maxLength: 2000, description: "What is wrong or missing (max 2000 characters)." },
        source_url: { type: "string", description: "Optional URL that supports the report." },
      },
      required: ["topic", "details"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "ask_question",
    title: "Ask a question",
    description:
      "Queue a question for human review. A maintainer publishes reviewed answers; there is no guaranteed reply. Do not include a URL, an email address or personal data. The tool stores the question text and the platform/agent/country/market you name.",
    inputSchema: {
      type: "object",
      properties: {
        question: {
          type: "string",
          minLength: 10,
          maxLength: 500,
          description: "The question, 10-500 characters. No URLs or email addresses.",
        },
        platform: {
          type: "string",
          description: "Optional platform slug or name. Unknown values are stored as null.",
        },
        agent: {
          type: "string",
          description: "Optional agent client slug or name. Unknown values are stored as null.",
        },
        country: {
          type: "string",
          description: "Optional ISO-2 country code, e.g. SG. Unknown codes are stored as null.",
        },
        market: {
          type: "string",
          description:
            "Optional market group: stocks, options, futures, forex, cfd, crypto or prediction. Unknown values are stored as null.",
        },
      },
      required: ["question"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "search_answers",
    title: "Search reviewed answers",
    description:
      "Search answers that a human reviewed and published. Returns only published rows; never the raw submitted question, client, country or unreviewed rows. Matching is a lower-cased word search over the public title and answer.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 2, maxLength: 200, description: "Words to find (2-200 characters)." },
        platform: { type: "string", description: "Optional platform slug or name; exact filter." },
        agent: { type: "string", description: "Optional agent client slug or name; exact filter." },
        limit: { type: "integer", minimum: 1, maximum: 20, default: 5, description: "Answers to return (1-20)." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
];

export const MCP_TOOL_EXAMPLES: Record<string, string> = {
  find_platforms: "Which platforms can my Claude agent trade on from Singapore?",
  get_platform: "How deeply can an agent use Interactive Brokers?",
  check_fit: "Can ChatGPT place orders on Robinhood?",
  list_agents: "Which coding agents support remote MCP?",
  compare_platforms: "Compare IBKR, Robinhood and Webull for Claude.",
  list_countries: "Which countries are covered?",
  list_markets: "What market groups do you have?",
  report_issue: "Interactive Brokers' product list is wrong.",
  ask_question: "Can my agent trade on Kalshi from Singapore?",
  search_answers: "What have you answered about Claude and Robinhood?",
};

const TOOL_BY_NAME = Object.fromEntries(MCP_TOOLS.map((tool) => [tool.name, tool])) as Record<string, McpTool>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const normalizeId = (id: unknown): JsonRpcId =>
  typeof id === "string" || typeof id === "number" || id === null ? id : null;

export function jsonRpcError(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcResponse {
  const error: JsonRpcErrorBody = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: "2.0", id, error };
}

export function rateLimitedResponse(id: JsonRpcId = null): JsonRpcResponse {
  return jsonRpcError(id, -32029, "Rate limited, retry in 60s");
}

export function parseErrorResponse(): JsonRpcResponse {
  return jsonRpcError(null, -32700, "Parse error");
}

/** Best-effort id for an error produced before a message could be executed (rate limit, parse). */
export function requestIdOf(payload: unknown): JsonRpcId {
  const messages = Array.isArray(payload) ? payload : [payload];
  for (const message of messages) {
    if (isRecord(message) && "id" in message) return normalizeId(message.id);
  }
  return null;
}

/** The initialize clientInfo label from this request body, if one was sent. */
export function clientFromPayload(payload: unknown): string | null {
  const messages = Array.isArray(payload) ? payload : [payload];
  for (const message of messages) {
    if (!isRecord(message) || message.method !== "initialize") continue;
    const params = isRecord(message.params) ? message.params : {};
    const info = isRecord(params.clientInfo) ? params.clientInfo : {};
    const name = typeof info.name === "string" ? info.name.trim() : "";
    const version = typeof info.version === "string" ? info.version.trim() : "";
    const label = [name, version].filter(Boolean).join(" ");
    if (label) return label.slice(0, 60);
  }
  return null;
}

/** First token of the User-Agent, capped at 60 characters. */
export function clientFromUserAgent(userAgent: string | null | undefined): string | null {
  const token = (userAgent ?? "").trim().split(/\s+/)[0] ?? "";
  return token ? token.slice(0, 60) : null;
}

export async function handlePayload(
  payload: unknown,
  ctx: McpContext = {}
): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
  if (Array.isArray(payload)) {
    if (payload.length === 0) return jsonRpcError(null, -32600, "Invalid Request");
    const responses: JsonRpcResponse[] = [];
    for (const message of payload) {
      const response = await handleRpc(message, ctx);
      if (response) responses.push(response);
    }
    return responses.length ? responses : null;
  }
  return handleRpc(payload, ctx);
}

export async function handleRpc(input: unknown, ctx: McpContext = {}): Promise<JsonRpcResponse | null> {
  if (!isRecord(input)) return jsonRpcError(null, -32600, "Invalid Request");
  const hasId = "id" in input;
  const id = normalizeId(input.id);
  const isNotification = !hasId;
  if (input.jsonrpc !== "2.0") return isNotification ? null : jsonRpcError(id, -32600, "Invalid Request");
  const method = input.method;
  if (typeof method !== "string") return isNotification ? null : jsonRpcError(id, -32600, "Invalid Request");
  const started = Date.now();

  if (method === "initialize") {
    ctx.onLog?.({
      ts: ctx.now ?? new Date().toISOString(),
      method,
      tool: null,
      args: null,
      result_count: null,
      is_error: 0,
      country: ctx.country ?? null,
      client: ctx.client ?? null,
      ms: Date.now() - started,
    });
    if (isNotification) return null;
    return { jsonrpc: "2.0", id, result: initializeResult(input.params) };
  }

  if (method === "notifications/initialized") return null;

  if (method === "ping") {
    return isNotification ? null : { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "tools/list") {
    return isNotification ? null : { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  }

  if (method === "tools/call") return callToolRpc(input.params, id, isNotification, ctx);

  return isNotification ? null : jsonRpcError(id, -32601, `Method not found: ${method}`);
}

function initializeResult(params: unknown): Record<string, unknown> {
  const requested = isRecord(params) ? params.protocolVersion : undefined;
  const protocolVersion =
    typeof requested === "string" && (PROTOCOL_VERSIONS as readonly string[]).includes(requested)
      ? requested
      : DEFAULT_PROTOCOL_VERSION;
  return {
    protocolVersion,
    serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
    capabilities: { tools: {} },
    instructions: INSTRUCTIONS,
  };
}

async function callToolRpc(
  paramsValue: unknown,
  id: JsonRpcId,
  isNotification: boolean,
  ctx: McpContext
): Promise<JsonRpcResponse | null> {
  const params = isRecord(paramsValue) ? paramsValue : {};
  const name = typeof params.name === "string" ? params.name : "";
  const args = isRecord(params.arguments) ? params.arguments : {};
  const started = Date.now();
  const tool = TOOL_BY_NAME[name];

  let response: JsonRpcResponse;
  let resultCount = 0;
  let isError = 0;

  if (!tool) {
    response = jsonRpcError(id, -32602, `Unknown tool: ${name || "(missing name)"}`);
    isError = 1;
  } else {
    try {
      const payload = await callTool(name, args, ctx);
      resultCount = resultCountOf(name, payload);
      response = { jsonrpc: "2.0", id, result: toolResult(payload) };
    } catch (error) {
      const toolError = error instanceof ToolError ? error : null;
      const payload: Record<string, unknown> = {
        error: toolError ? toolError.message : "The tool failed unexpectedly.",
      };
      if (toolError?.suggestions?.length) payload.suggestions = toolError.suggestions;
      resultCount = 0;
      isError = 1;
      response = { jsonrpc: "2.0", id, result: toolResult(payload, true) };
    }
  }

  ctx.onLog?.({
    ts: ctx.now ?? new Date().toISOString(),
    method: "tools/call",
    tool: name || null,
    args: argsForLog(args),
    result_count: resultCount,
    is_error: isError,
    country: ctx.country ?? null,
    client: ctx.client ?? null,
    ms: Date.now() - started,
  });

  return isNotification ? null : response;
}

function argsForLog(args: Record<string, unknown>): string {
  const copy: Record<string, unknown> = { ...args };
  if (typeof copy.details === "string") copy.details = copy.details.slice(0, 300);
  if (typeof copy.question === "string") copy.question = copy.question.slice(0, 300);
  const json = JSON.stringify(copy);
  return json.length > 1000 ? json.slice(0, 1000) : json;
}

function resultCountOf(name: string, payload: Record<string, unknown>): number {
  switch (name) {
    case "find_platforms":
      return Array.isArray(payload.platforms) ? payload.platforms.length : 0;
    case "list_agents":
      return Array.isArray(payload.agents) ? payload.agents.length : 0;
    case "compare_platforms":
      return Array.isArray(payload.platforms) ? payload.platforms.length : 0;
    case "list_countries":
      return Array.isArray(payload.countries) ? payload.countries.length : 0;
    case "list_markets":
      return Array.isArray(payload.markets) ? payload.markets.length : 0;
    case "search_answers":
      return Array.isArray(payload.answers) ? payload.answers.length : 0;
    case "get_platform":
    case "check_fit":
    case "report_issue":
    case "ask_question":
      return 1;
    default:
      return 0;
  }
}

function envelope(): Record<string, unknown> {
  return {
    data_updated: DATA_UPDATED,
    source: SOURCE,
    license: LICENSE,
    disclaimer: DISCLAIMER,
  };
}

function toolResult(payload: Record<string, unknown>, isError = false): Record<string, unknown> {
  const body = { ...envelope(), ...payload };
  const result: Record<string, unknown> = {
    content: [{ type: "text", text: JSON.stringify(body) }],
    structuredContent: body,
  };
  if (isError) result.isError = true;
  return result;
}

class ToolError extends Error {
  suggestions?: Array<{ slug: string; name: string }>;
  constructor(message: string, suggestions?: Array<{ slug: string; name: string }>) {
    super(message);
    this.suggestions = suggestions;
  }
}

// ---------------------------------------------------------------------------
// Name matching
// ---------------------------------------------------------------------------

/** Case, spaces, dots and hyphens collapse to one hyphenated key. */
export function normalizeName(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const PLATFORM_ALIASES: Record<string, string> = {
  ibkr: "interactive-brokers",
  ib: "interactive-brokers",
  "interactive-broker": "interactive-brokers",
  "tiger": "tiger-brokers",
  "tiger-broker": "tiger-brokers",
  "futu": "moomoo",
  "trading212": "trading-212",
  "trading-212": "trading-212",
  "capital": "capital-com",
  "capitalcom": "capital-com",
  "cmc": "cmc-markets",
  "cmc-markets": "cmc-markets",
  "schwab": "charles-schwab",
  "charles-schwab": "charles-schwab",
  "kite": "zerodha",
  "amp": "amp-futures",
  "ampfutures": "amp-futures",
  "forex": "forex-com",
  "forexcom": "forex-com",
  "icmarkets": "ic-markets",
  "ic": "ic-markets",
  "plus": "plus500",
  "trade-212": "trading-212",
  "etoro": "etoro",
  "meta-mask": "metamask",
  "ninja-trader": "ninjatrader",
  "oanda": "oanda",
  "rob-in-hood": "robinhood",
  "saxo-bank": "saxo",
  "tasty-trade": "tastytrade",
  "trade-station": "tradestation",
  "tradovate": "tradovate",
  "us-mart": "usmart",
  "web-ull": "webull",
};

const CLIENT_ALIASES: Record<string, string> = {
  cc: "claude-code",
  claudecode: "claude-code",
  "claude-code": "claude-code",
  "claude-ai": "claude",
  "claude-desktop": "claude",
  anthropic: "claude",
  "chat-gpt": "chatgpt",
  openai: "chatgpt",
  "codex-cli": "codex",
  "codex-cli-mcp": "codex",
  cursoride: "cursor",
  "cursor-ide": "cursor",
  antigravity: "gemini-cli",
  "gemini": "gemini-cli",
  "gemini-cli": "gemini-cli",
  "vscode": "vscode-copilot",
  "vs-code": "vscode-copilot",
  copilot: "vscode-copilot",
  githubcopilot: "vscode-copilot",
  dsh: "deepseek-harness",
  "deepseek": "deepseek-harness",
  "open-claw": "openclaw",
  openclaw: "openclaw",
  "cherrystudio": "cherry-studio",
  "cherry-studio": "cherry-studio",
  "open-code": "opencode",
  "open-work": "openwork",
  replitagent: "replit",
  "replit-agent": "replit",
  "hermes-agent": "hermes",
  "grok": "grok",
  "xai": "grok",
};

const matchByAlias = <T extends { slug: string; name: string }>(
  value: string,
  rows: T[],
  aliases: Record<string, string>
): T | undefined => {
  const raw = value.trim().toLowerCase();
  const key = normalizeName(value);
  const direct =
    rows.find((row) => row.slug.toLowerCase() === raw) ??
    rows.find((row) => normalizeName(row.slug) === key) ??
    rows.find((row) => normalizeName(row.name) === key);
  if (direct) return direct;
  const slug = aliases[key];
  return slug ? rows.find((row) => row.slug === slug) : undefined;
};

export function matchPlatform(value: string): Platform | undefined {
  return matchByAlias(value, platforms, PLATFORM_ALIASES);
}

export function matchClient(value: string): AgentClient | undefined {
  return matchByAlias(value, clients, CLIENT_ALIASES);
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 0; i < a.length; i += 1) {
    const current = [i + 1];
    for (let j = 0; j < b.length; j += 1) {
      const cost = a[i] === b[j] ? 0 : 1;
      current.push(Math.min(current[j] + 1, previous[j + 1] + 1, previous[j] + cost));
    }
    previous = current;
  }
  return previous[b.length];
}

function nameScore(candidate: string[], key: string): number {
  let best = Number.POSITIVE_INFINITY;
  for (const name of candidate) {
    if (!name) continue;
    if (name === key) return 0;
    if (name.startsWith(key) || key.startsWith(name)) best = Math.min(best, 1);
    else if (name.includes(key) || key.includes(name)) best = Math.min(best, 2);
    else best = Math.min(best, 3 + levenshtein(name, key));
  }
  return best;
}

function suggest<T extends { slug: string; name: string; level?: number }>(
  value: string,
  rows: T[],
  aliases: Record<string, string>
): Array<{ slug: string; name: string }> {
  const key = normalizeName(value);
  if (!key) return rows.slice(0, 5).map((row) => ({ slug: row.slug, name: row.name }));
  const aliasNames = (slug: string) =>
    Object.entries(aliases)
      .filter(([, target]) => target === slug)
      .map(([alias]) => alias);
  const scored = rows.map((row) => ({
    row,
    score: nameScore([normalizeName(row.slug), normalizeName(row.name), ...aliasNames(row.slug)], key),
  }));
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      (b.row.level ?? 0) - (a.row.level ?? 0) ||
      a.row.name.localeCompare(b.row.name)
  );
  const threshold = Math.max(4, Math.ceil(key.length / 2));
  const close = scored.filter((entry) => entry.score <= threshold);
  return (close.length ? close : scored).slice(0, 5).map((entry) => ({
    slug: entry.row.slug,
    name: entry.row.name,
  }));
}

export function suggestPlatforms(value: string): Array<{ slug: string; name: string }> {
  return suggest(value, platforms, PLATFORM_ALIASES);
}

export function suggestClients(value: string): Array<{ slug: string; name: string }> {
  return suggest(value, clients, CLIENT_ALIASES);
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function argString(args: Record<string, unknown>, name: string, required = false): string | undefined {
  const value = args[name];
  if (value === undefined || value === null) {
    if (required) throw new ToolError(`Missing required argument: ${name}`);
    return undefined;
  }
  if (typeof value !== "string") throw new ToolError(`Argument ${name} must be a string.`);
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw new ToolError(`Argument ${name} must not be empty.`);
    return undefined;
  }
  return trimmed;
}

function argInteger(
  args: Record<string, unknown>,
  name: string,
  fallback: number,
  min: number,
  max: number
): number {
  const value = args[name];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new ToolError(`Argument ${name} must be an integer.`);
  }
  if (value < min || value > max) throw new ToolError(`Argument ${name} must be between ${min} and ${max}.`);
  return value;
}

function argBoolean(
  args: Record<string, unknown>,
  name: string,
  fallback: boolean
): boolean {
  const value = args[name];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") throw new ToolError(`Argument ${name} must be true or false.`);
  return value;
}

function argStringArray(
  args: Record<string, unknown>,
  name: string,
  min: number,
  max: number
): string[] {
  const value = args[name];
  if (!Array.isArray(value)) throw new ToolError(`Argument ${name} must be an array of strings.`);
  const rows = value.map((entry) => {
    if (typeof entry !== "string" || !entry.trim()) {
      throw new ToolError(`Argument ${name} must contain only non-empty strings.`);
    }
    return entry.trim();
  });
  if (rows.length < min || rows.length > max) {
    throw new ToolError(`Argument ${name} must contain between ${min} and ${max} items.`);
  }
  return rows;
}

function argCountry(args: Record<string, unknown>): string | null {
  const value = argString(args, "country");
  if (!value) return null;
  if (!/^[A-Za-z]{2}$/.test(value)) {
    throw new ToolError("Argument country must be an ISO-2 code such as SG.");
  }
  return value.toUpperCase();
}

function countryName(code: string): string {
  return countries.find((country) => country.code === code)?.name ?? code;
}

function openFor(slug: string, code: string): "yes" | "no" | "unknown" {
  return availability[slug]?.open[code] ?? "unknown";
}

function countryCell(slug: string, code: string): Record<string, unknown> {
  const verified = availability[slug]?.verified?.[code];
  return {
    code,
    name: countryName(code),
    open: openFor(slug, code),
    verified: Boolean(verified),
    checked: verified?.checked ?? null,
    source: verified?.source ?? null,
  };
}

function countryNote(platform: Platform, code: string | null): string | null {
  if (!code) return null;
  // Same wording as the home-page hero: only a "no" cell produces a note.
  if (openFor(platform.slug, code) !== "no") return null;
  return `${platform.name} does not accept residents of ${countryName(code)}.`;
}

const canPlaceOrders = (platform: Platform): boolean =>
  platform.capabilities.includes("trade") || platform.capabilities.includes("trade-with-approval");

const rank = (a: Platform, b: Platform): number =>
  b.level - a.level ||
  (a.levelStatus === b.levelStatus ? 0 : a.levelStatus === "verified" ? -1 : 1) ||
  a.name.localeCompare(b.name);

const pageUrl = (platform: Platform): string => `${SOURCE}/platforms/${platform.slug}`;

/** First official setup doc for a platform, independent of an agent client. */
const platformDocUrl = (platform: Platform): string | null => {
  const url = integrationDocs[platform.slug]?.find((doc) => doc.official)?.url ?? null;
  return url && !url.includes("/go/") ? url : null;
};

const levelChecked = (platform: Platform): string =>
  latestDate(platform.evidence.map((evidence) => evidence.checked));

const fitChecked = (platform: Platform, client: AgentClient): string =>
  latestDate([
    ...platform.evidence.map((evidence) => evidence.checked),
    ...client.evidence.map((evidence) => evidence.checked),
  ]);

function resolvePlatformOrThrow(value: string): Platform {
  const platform = matchPlatform(value);
  if (!platform) throw new ToolError(`Unknown platform: ${value}`, suggestPlatforms(value));
  return platform;
}

function resolveClientOrThrow(value: string): AgentClient {
  const client = matchClient(value);
  if (!client) throw new ToolError(`Unknown agent: ${value}`, suggestClients(value));
  return client;
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

async function callTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpContext
): Promise<Record<string, unknown>> {
  switch (name) {
    case "find_platforms":
      return findPlatforms(args);
    case "get_platform":
      return getPlatform(args);
    case "check_fit":
      return checkFit(args);
    case "list_agents":
      return listAgents(args);
    case "compare_platforms":
      return comparePlatforms(args);
    case "list_countries":
      return listCountries();
    case "list_markets":
      return listMarkets();
    case "report_issue":
      return reportIssue(args, ctx);
    case "ask_question":
      return askQuestion(args, ctx);
    case "search_answers":
      return searchAnswers(args, ctx);
    default:
      throw new ToolError(`Unknown tool: ${name}`);
  }
}

function findPlatforms(args: Record<string, unknown>): Record<string, unknown> {
  const country = argCountry(args);
  const agentValue = argString(args, "agent");
  const agent = agentValue ? resolveClientOrThrow(agentValue) : null;
  const marketValue = argString(args, "market");
  const market = marketValue ? MARKET_BY_KEY[marketValue.toLowerCase()] : null;
  if (marketValue && !market) {
    throw new ToolError(
      `Unknown market: ${marketValue}. Use one of: ${MARKETS.map((row) => row.key).join(", ")}.`
    );
  }
  const minLevel = argInteger(args, "min_level", 0, 0, 5);
  const canPlace =
    args.can_place_orders === undefined || args.can_place_orders === null
      ? null
      : argBoolean(args, "can_place_orders", false);
  const paperOnly =
    args.paper_trading === undefined || args.paper_trading === null
      ? null
      : argBoolean(args, "paper_trading", false);
  const approvalOnly =
    args.requires_approval === undefined || args.requires_approval === null
      ? null
      : argBoolean(args, "requires_approval", false);
  const includeUnknown = argBoolean(args, "include_unconfirmed_country", false);
  const limit = argInteger(args, "limit", 10, 1, 25);

  let rows = platforms.filter((platform) => platform.level >= minLevel);
  if (market) rows = rows.filter((platform) => inMarket(platform, market));
  if (canPlace !== null) rows = rows.filter((platform) => canPlaceOrders(platform) === canPlace);
  if (paperOnly !== null) rows = rows.filter((platform) => hasPaperTrading(platform) === paperOnly);
  if (approvalOnly !== null) rows = rows.filter((platform) => requiresApproval(platform) === approvalOnly);
  if (country) {
    rows = rows.filter((platform) => {
      const open = openFor(platform.slug, country);
      if (open === "yes") return true;
      return open === "unknown" && includeUnknown;
    });
  }
  rows.sort(rank);

  const totalMatching = rows.length;
  const page = rows.slice(0, limit).map((platform) => {
    const row: Record<string, unknown> = {
      slug: platform.slug,
      name: platform.name,
      kind: platform.kind,
      level: platform.level,
      level_status: platform.levelStatus,
      level_name: LEVELS[platform.level].name,
      level_checked: levelChecked(platform),
      mcp: platform.mcp,
      can_trade: canTradeLabel(platform),
      paper_trading: hasPaperTrading(platform),
      requires_approval: requiresApproval(platform),
      has_local_gateway: hasLocalGateway(platform),
      page_url: pageUrl(platform),
    };
    if (agent) {
      const result = fit(platform, agent);
      row.fit = {
        mode: result.fit,
        status: result.status,
        checked: fitChecked(platform, agent),
        how_to: verdictFor(platform, agent, result),
      };
      row.setup_doc_url = firstDocUrl(platform, agent) ?? null;
    }
    if (country) row.country = countryCell(platform.slug, country);
    return row;
  });

  return { count: page.length, total_matching: totalMatching, platforms: page };
}

function getPlatform(args: Record<string, unknown>): Record<string, unknown> {
  const value = argString(args, "platform", true) as string;
  const platform = resolvePlatformOrThrow(value);
  const entry = availability[platform.slug];
  const cells: Record<string, unknown> = {};
  for (const country of countries) {
    const verified = entry?.verified?.[country.code];
    cells[country.code] = {
      name: country.name,
      open: entry?.open[country.code] ?? "unknown",
      verified: Boolean(verified),
      checked: verified?.checked ?? null,
      source: verified?.source ?? null,
    };
  }

  const cfdRisk =
    platform.products.includes("cfd") || platform.products.includes("forex") ? CFD_WARNING : null;

  return {
    slug: platform.slug,
    name: platform.name,
    kind: platform.kind,
    website: platform.website,
    page_url: pageUrl(platform),
    products: platform.products,
    products_status: platform.productsStatus ?? null,
    level: platform.level,
    level_status: platform.levelStatus,
    level_name: LEVELS[platform.level].name,
    level_checked: levelChecked(platform),
    level_why: platform.levelWhy,
    evidence: platform.evidence.map((evidence) => ({
      claim: evidence.claim,
      url: evidence.url,
      status: evidence.status,
      checked: evidence.checked ?? null,
    })),
    mcp: { mode: platform.mcp, url: platform.mcpUrl ?? null },
    auth: platform.auth,
    capabilities: platform.capabilities,
    guardrails: platform.guardrails,
    paper_trading: hasPaperTrading(platform),
    requires_approval: requiresApproval(platform),
    has_local_gateway: hasLocalGateway(platform),
    operational_gotchas: platformGotchas(platform),
    agent_setup_prompt: platformAgentPrompt(platform, platformDocUrl(platform)),
    directories: platform.directories.map((directory) => ({
      client: directory.client,
      status: directory.status,
      note: directory.note ?? null,
    })),
    docs: integrationDocs[platform.slug] ?? [],
    availability: {
      status: entry?.status ?? null,
      agent_scope: entry?.agentScope ?? null,
      agent_scope_status: entry?.agentScopeStatus ?? null,
      sources: entry?.sources ?? [],
      countries: cells,
    },
    cfd: platform.cfd === true,
    cfd_risk: cfdRisk,
  };
}

function checkFit(args: Record<string, unknown>): Record<string, unknown> {
  const agentValue = argString(args, "agent", true) as string;
  const platformValue = argString(args, "platform", true) as string;
  const country = argCountry(args);
  const agent = resolveClientOrThrow(agentValue);
  const platform = resolvePlatformOrThrow(platformValue);
  const result = fit(platform, agent);

  return {
    agent: { slug: agent.slug, name: agent.name, category: agent.category },
    platform: { slug: platform.slug, name: platform.name, page_url: pageUrl(platform) },
    verdict: verdictFor(platform, agent, result),
    capability: capabilitySentence(platform),
    level: platform.level,
    level_status: platform.levelStatus,
    level_name: LEVELS[platform.level].name,
    level_checked: levelChecked(platform),
    fit: result.fit,
    fit_status: result.status,
    fit_checked: fitChecked(platform, agent),
    setup_doc_url: firstDocUrl(platform, agent) ?? null,
    country_note: countryNote(platform, country),
    country: country ? countryCell(platform.slug, country) : null,
  };
}

function listAgents(args: Record<string, unknown>): Record<string, unknown> {
  const categoryValue = argString(args, "category");
  const category = categoryValue?.toLowerCase();
  if (category && !["chat", "coding", "agent"].includes(category)) {
    throw new ToolError("Argument category must be chat, coding or agent.");
  }
  const openSourceOnly = argBoolean(args, "open_source_only", false);
  const rows = clients
    .filter((client) => client.remoteMcp || client.localMcp)
    .filter((client) => !category || client.category === category)
    .filter((client) => !openSourceOnly || client.openSource === true)
    .map((client) => ({
      slug: client.slug,
      name: client.name,
      vendor: client.vendor,
      category: client.category,
      remote_mcp: client.remoteMcp,
      local_mcp: client.localMcp,
      open_source: client.openSource === true,
      directory: client.directory ?? null,
      status: client.status,
      checked: latestDate(client.evidence.map((evidence) => evidence.checked)),
      platforms_with_official_docs: platforms.filter((platform) =>
        (integrationDocs[platform.slug] ?? []).some(
          (doc) => doc.official && doc.agents.includes(client.slug)
        )
      ).length,
    }));
  return { count: rows.length, agents: rows };
}

function compareQualifies(a: Platform, b: Platform): boolean {
  if (a.slug === b.slug || a.kind !== b.kind) return false;
  if (a.level < 3 || b.level < 3) return false;
  const shared = a.products.filter((product) => b.products.includes(product));
  return shared.length >= 2;
}

function comparePlatforms(args: Record<string, unknown>): Record<string, unknown> {
  const values = argStringArray(args, "platforms", 2, 4);
  const agentValue = argString(args, "agent");
  const agent = agentValue ? resolveClientOrThrow(agentValue) : null;
  const country = argCountry(args);
  const resolved = values.map(resolvePlatformOrThrow);

  const rows: Array<{ field: string; values: unknown[] }> = [
    { field: "kind", values: resolved.map((platform) => platform.kind) },
    { field: "level", values: resolved.map((platform) => platform.level) },
    { field: "level_status", values: resolved.map((platform) => platform.levelStatus) },
    { field: "level_name", values: resolved.map((platform) => LEVELS[platform.level].name) },
    { field: "level_checked", values: resolved.map((platform) => levelChecked(platform)) },
    { field: "can_trade", values: resolved.map((platform) => canTradeLabel(platform)) },
    { field: "paper_trading", values: resolved.map((platform) => hasPaperTrading(platform)) },
    { field: "requires_approval", values: resolved.map((platform) => requiresApproval(platform)) },
    { field: "mcp", values: resolved.map((platform) => platform.mcp) },
    { field: "mcp_url", values: resolved.map((platform) => platform.mcpUrl ?? null) },
    { field: "auth", values: resolved.map((platform) => platform.auth) },
    { field: "capabilities", values: resolved.map((platform) => platform.capabilities) },
    { field: "products", values: resolved.map((platform) => platform.products) },
    { field: "guardrails", values: resolved.map((platform) => platform.guardrails) },
  ];

  if (agent) {
    rows.push({
      field: "fit",
      values: resolved.map((platform) => {
        const result = fit(platform, agent);
        return {
          mode: result.fit,
          status: result.status,
          checked: fitChecked(platform, agent),
          how_to: verdictFor(platform, agent, result),
        };
      }),
    });
  }
  if (country) {
    rows.push({
      field: "country",
      values: resolved.map((platform) => countryCell(platform.slug, country)),
    });
  }

  const qualifies =
    resolved.length === 2
      ? compareQualifies(resolved[0], resolved[1])
      : resolved.every((platform, index) =>
          resolved
            .slice(index + 1)
            .every((other) => compareQualifies(platform, other))
        );

  return {
    platforms: resolved.map((platform) => ({
      slug: platform.slug,
      name: platform.name,
      page_url: pageUrl(platform),
    })),
    qualifies,
    rows,
  };
}

function listCountries(): Record<string, unknown> {
  return {
    total_platforms: platforms.length,
    countries: countries.map((country) => ({
      code: country.code,
      name: country.name,
      confirmed: platforms.filter((platform) => openFor(platform.slug, country.code) === "yes").length,
      unknown: platforms.filter((platform) => openFor(platform.slug, country.code) === "unknown").length,
      unavailable: platforms.filter((platform) => openFor(platform.slug, country.code) === "no").length,
    })),
  };
}

function listMarkets(): Record<string, unknown> {
  return {
    total_platforms: platforms.length,
    markets: MARKETS.map((market) => ({
      key: market.key,
      label: market.label,
      count: platforms.filter((platform) => inMarket(platform, market)).length,
    })),
  };
}

const QUESTION_URL = /(?:https?:\/\/|www\.)/i;
const QUESTION_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

function optionalPlatformSlug(args: Record<string, unknown>): string | null {
  const value = argString(args, "platform");
  return value ? matchPlatform(value)?.slug ?? null : null;
}

function optionalClientSlug(args: Record<string, unknown>): string | null {
  const value = argString(args, "agent");
  return value ? matchClient(value)?.slug ?? null : null;
}

function optionalCountryCode(args: Record<string, unknown>): string | null {
  const value = argString(args, "country");
  if (!value || !/^[A-Za-z]{2}$/.test(value)) return null;
  const code = value.toUpperCase();
  return countries.some((country) => country.code === code) ? code : null;
}

function optionalMarketKey(args: Record<string, unknown>): string | null {
  const value = argString(args, "market");
  return value ? MARKET_BY_KEY[value.toLowerCase()]?.key ?? null : null;
}

function askTryTools(
  platform: string | null,
  agent: string | null,
  country: string | null,
  market: string | null
): Array<{ tool: string; arguments: Record<string, unknown> }> {
  const calls: Array<{ tool: string; arguments: Record<string, unknown> }> = [];
  if (platform && agent) calls.push({ tool: "check_fit", arguments: { agent, platform } });
  else if (platform) calls.push({ tool: "get_platform", arguments: { platform } });
  else if (agent) calls.push({ tool: "find_platforms", arguments: { agent, limit: 10 } });

  if (country) {
    calls.push({
      tool: "find_platforms",
      arguments: { country, ...(market ? { market } : {}), limit: 10 },
    });
  } else if (market) {
    calls.push({ tool: "find_platforms", arguments: { market, limit: 10 } });
  }
  if (!calls.length) calls.push({ tool: "find_platforms", arguments: { limit: 10 } });
  return calls.slice(0, 3);
}

async function askQuestion(
  args: Record<string, unknown>,
  ctx: McpContext
): Promise<Record<string, unknown>> {
  const question = argString(args, "question", true) as string;
  if (question.length < 10 || question.length > 500) {
    throw new ToolError("Argument question must be between 10 and 500 characters.");
  }
  if (QUESTION_URL.test(question)) {
    throw new ToolError("Questions must not contain a URL. Remove the link and ask again.");
  }
  if (QUESTION_EMAIL.test(question)) {
    throw new ToolError("Questions must not contain an email address.");
  }

  const platform = optionalPlatformSlug(args);
  const agent = optionalClientSlug(args);
  const country = optionalCountryCode(args);
  const market = optionalMarketKey(args);
  const ts = ctx.now ?? new Date().toISOString();

  let id: number | null = null;
  let saved = false;
  try {
    id = await insertQuestion(ctx.db, {
      ts,
      question,
      platform,
      agent,
      country,
      market,
      client: ctx.client ?? null,
    });
    saved = true;
  } catch (error) {
    // Fail open like writeMcpLog: the agent still gets a useful, explicit answer.
    console.error("ask_question: could not save the question; continuing", error);
  }

  let related: QaSearchHit[] = [];
  if (ctx.db) {
    related = await searchPublishedQuestions(ctx.db, question.slice(0, 200), platform, agent, 3);
  }
  const tryTools = askTryTools(platform, agent, country, market);

  if (!saved) {
    return {
      received: true,
      saved: false,
      status: "not_saved",
      note: "The question could not be saved right now. Please try again later.",
      related,
      try_tools: tryTools,
    };
  }
  return {
    received: true,
    saved: true,
    id,
    status: "queued_for_review",
    note: "A human reviews questions; answers are not guaranteed.",
    related,
    try_tools: tryTools,
  };
}

async function searchAnswers(
  args: Record<string, unknown>,
  ctx: McpContext
): Promise<Record<string, unknown>> {
  const query = argString(args, "query", true) as string;
  if (query.length < 2 || query.length > 200) {
    throw new ToolError("Argument query must be between 2 and 200 characters.");
  }
  const platformValue = argString(args, "platform");
  const agentValue = argString(args, "agent");
  const platform = platformValue
    ? (matchPlatform(platformValue)?.slug ?? normalizeName(platformValue)) || null
    : null;
  const agent = agentValue
    ? (matchClient(agentValue)?.slug ?? normalizeName(agentValue)) || null
    : null;
  const limit = argInteger(args, "limit", 5, 1, 20);

  const answers = await searchPublishedQuestions(ctx.db, query, platform, agent, limit);
  return { count: answers.length, answers };
}

const REPORT_TOPICS = ["wrong_data", "missing_platform", "missing_agent", "other"];

async function reportIssue(args: Record<string, unknown>, ctx: McpContext): Promise<Record<string, unknown>> {
  const allowed = new Set(["platform", "topic", "details", "source_url"]);
  if (Object.keys(args).some((key) => !allowed.has(key))) {
    throw new ToolError(
      "This tool accepts only platform, topic, details and source_url. It does not accept email or contact fields."
    );
  }
  const topic = argString(args, "topic", true) as string;
  if (!REPORT_TOPICS.includes(topic)) {
    throw new ToolError(`Argument topic must be one of: ${REPORT_TOPICS.join(", ")}.`);
  }
  const details = argString(args, "details", true) as string;
  if (details.length > 2000) throw new ToolError("Argument details must be 2000 characters or fewer.");

  const platformValue = argString(args, "platform");
  const sourceUrl = argString(args, "source_url") ?? null;
  const platformLabel = platformValue
    ? matchPlatform(platformValue)?.slug ?? platformValue.slice(0, 120)
    : null;
  const ts = ctx.now ?? new Date().toISOString();

  if (!ctx.insertFeedback) throw new ToolError("Feedback storage is unavailable. Try again later.");
  const id = await ctx.insertFeedback({
    ts,
    platform: platformLabel,
    topic,
    details,
    source_url: sourceUrl ? sourceUrl.slice(0, 500) : null,
    client: ctx.client ?? null,
  });

  const title = `[${topic}]${platformLabel ? ` ${platformLabel}` : ""}: ${details.slice(0, 80)}`;
  const body = [
    `Topic: ${topic}`,
    `Platform: ${platformLabel ?? "not given"}`,
    `Source URL: ${sourceUrl ?? "not given"}`,
    `Client: ${ctx.client ?? "not given"}`,
    "",
    details,
  ]
    .join("\n")
    .slice(0, 1500);
  const githubIssueUrl = `${ISSUE_REPO}/issues/new?template=correction.yml&title=${encodeURIComponent(
    title
  )}&body=${encodeURIComponent(body)}`;

  return { received: true, id, github_issue_url: githubIssueUrl };
}
