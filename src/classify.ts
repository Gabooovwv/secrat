/** Accepts Fetch Requests and Node IncomingMessages without importing a runtime. */
export interface RequestLike {
  readonly headers: { get(name: string): string | null } | Record<string, string | string[] | undefined>;
  readonly method?: string | undefined;
}

export function header(request: RequestLike, name: string): string {
  const headers = request.headers;
  if (typeof headers.get === "function") return headers.get(name) ?? "";
  const record = headers as Record<string, string | string[] | undefined>;
  const key = name in record ? name : Object.keys(record).find(key => key.toLowerCase() === name);
  const value = key ? record[key] : undefined;
  return Array.isArray(value) ? value.join(", ") : value ?? "";
}

// The matched token, never the raw header, is safe to include in event data.
export type AgentPurpose = "crawler" | "user-initiated" | "unknown";
export const agents = new Map<string, [string, AgentPurpose]>([
  ["GPTBot", ["OpenAI", "crawler"]],
  ["OAI-SearchBot", ["OpenAI", "crawler"]],
  ["ChatGPT-User", ["OpenAI", "user-initiated"]],
  ["ChatGPT-Agent", ["OpenAI", "user-initiated"]],
  ["ClaudeBot", ["Anthropic", "crawler"]],
  ["Claude-SearchBot", ["Anthropic", "crawler"]],
  ["Claude-User", ["Anthropic", "user-initiated"]],
  ["Claude-Agent", ["Anthropic", "unknown"]],
  ["PerplexityBot", ["Perplexity", "crawler"]],
  ["Perplexity-User", ["Perplexity", "user-initiated"]],
  ["Bytespider", ["ByteDance", "unknown"]],
  ["cohere-ai", ["Cohere", "unknown"]],
  ["YouBot", ["You.com", "unknown"]],
  ["MistralAI-User", ["Mistral AI", "unknown"]],
  ["Meta-ExternalAgent", ["Meta", "crawler"]],
  ["Meta-ExternalFetcher", ["Meta", "user-initiated"]],
  ["Google-CloudVertexBot", ["Google", "crawler"]],
  ["Google-Agent", ["Google", "user-initiated"]],
]);
const aiTokens = [...agents.keys()];
const aiPattern = new RegExp("\\b(" + aiTokens.join("|") + ")\\b", "i");
const crawler = /bot\b|spider|crawler|slurp|headlesschrome|phantomjs|selenium|playwright|puppeteer|facebookexternalhit|lighthouse/i;
const browser = /\b(?:Chrome|Chromium|CriOS|Firefox|FxiOS|Safari|Edg|OPR|MSIE|Trident)[ /]\d/i;

export type Visitor = "ai" | "human" | "bot" | "unknown";

export interface Classification {
  readonly visitor: Visitor;
  readonly signal: "user-agent" | "signature-agent" | "webdriver" | "custom" | "none";
  readonly agent?: string;
}

/** All built-in matches are estimates. No signature or identity is verified here. */
export function classify(request: RequestLike): Classification {
  const ua = header(request, "user-agent");
  const token = aiPattern.exec(ua)?.[1]?.toLowerCase();
  if (token) {
    return { visitor: "ai", signal: "user-agent", agent: aiTokens.find(t => t.toLowerCase() === token)! };
  }
  const identity = header(request, "signature-agent").trim();
  if (identity === '"https://chatgpt.com"') {
    return { visitor: "ai", signal: "signature-agent", agent: "ChatGPT-Agent" };
  }
  if (identity === '"https://agent.bot.goog"') {
    return { visitor: "ai", signal: "signature-agent", agent: "Google-Agent" };
  }
  if (crawler.test(ua)) return { visitor: "bot", signal: "user-agent" };
  if (browser.test(ua)) return { visitor: "human", signal: "user-agent" };
  return { visitor: "unknown", signal: "none" };
}
