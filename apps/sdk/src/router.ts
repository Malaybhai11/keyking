import type {
  Provider,
  ProviderConfig,
  RoutingRule,
  VaultEntry,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionChunk,
  AnthropicRequest,
  AnthropicResponse,
  AnthropicMessage,
  AnthropicContentBlock,
  AnthropicTool,
  AnthropicToolChoice,
  ToolCall,
  FailureKind,
  RoutingAttempt,
  KeyKingMeta,
  CompletionUsage,
  CompleteInfo,
  RequestOptions,
} from "./types.js";

import {
  ProviderError,
  NoProviderError,
  AllProvidersFailedError,
  RequestAbortedError,
  KeyKingError,
} from "./types.js";

import { classifyHttpFailure, errorStatus } from "./failure.js";
import { makeRedactor, truncate, type Redactor } from "./redact.js";
import {
  AttemptControl,
  SSEReader,
  OpenAIChunkSource,
  AnthropicChunkSource,
  AnthropicStreamTranslator,
  RoutedStream,
  guardedRead,
  mapUpstreamFailure,
  anthropicUsageToOpenAI,
  mapAnthropicStopReason,
  type ChunkSource,
} from "./stream.js";

export { parseAnthropicSSE } from "./stream.js";
export { classifyHttpFailure } from "./failure.js";

import {
  CircuitBreaker,
  QuotaMap,
  globalCircuitBreaker,
  globalQuotaMap,
  extractQuotaHeaders,
  parseRetryAfter,
} from "./quota.js";

import catalogJson from "./catalog.generated.json";

// ─── 255+ Provider Catalog & Config Resolution ───────────────────────────────

interface CatalogItem {
  id: string;
  name: string;
  alias: string;
  format: string;
  base_url: string;
  auth_type?: string;
  auth_header?: string;
  auth_prefix?: string | null;
  headers?: Record<string, string>;
  models?: { id: string; name: string }[];
}

const catalogMap = catalogJson as Record<string, CatalogItem>;

const DEFAULT_PROVIDER_CONFIGS: Record<string, ProviderConfig> = {
  OpenAI: {
    baseUrl: "https://api.openai.com/v1/chat/completions",
    openaiCompatible: true,
  },
  Groq: {
    baseUrl: "https://api.groq.com/openai/v1/chat/completions",
    openaiCompatible: true,
    // Documented to 400 on these (console.groq.com/docs/openai).
    dropParams: ["logprobs", "logit_bias", "top_logprobs"],
  },
  Anthropic: {
    baseUrl: "https://api.anthropic.com/v1/messages",
    openaiCompatible: false,
  },
  Gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    openaiCompatible: true,
    // stream_options.include_usage IS supported by Gemini's OpenAI-compat endpoint
    // (ai.google.dev/gemini-api/docs/openai); these other fields are not.
    dropParams: [
      "frequency_penalty", "presence_penalty", "store", "logprobs", "top_logprobs",
      "logit_bias", "n", "user", "parallel_tool_calls",
    ],
  },
  Mistral: {
    baseUrl: "https://api.mistral.ai/v1/chat/completions",
    openaiCompatible: true,
    // `stream_options` is not in Mistral's documented chat schema; don't risk a 4xx.
    streamUsageOption: false,
  },
  xAI: {
    baseUrl: "https://api.x.ai/v1/chat/completions",
    openaiCompatible: true,
  },
  DeepSeek: {
    baseUrl: "https://api.deepseek.com/v1/chat/completions",
    openaiCompatible: true,
  },
  OpenRouter: {
    baseUrl: "https://openrouter.ai/api/v1/chat/completions",
    openaiCompatible: true,
  },
  Cohere: {
    // Cohere's OpenAI-compatible surface lives under /compatibility (docs.cohere.com/docs/compatibility-api).
    baseUrl: "https://api.cohere.ai/compatibility/v1/chat/completions",
    openaiCompatible: true,
    streamUsageOption: false,
    dropParams: [
      "store", "metadata", "logit_bias", "top_logprobs", "n", "modalities",
      "prediction", "audio", "service_tier", "parallel_tool_calls",
    ],
  },
  Cerebras: {
    baseUrl: "https://api.cerebras.ai/v1/chat/completions",
    openaiCompatible: true,
  },
  Sambanova: {
    baseUrl: "https://api.sambanova.ai/v1/chat/completions",
    openaiCompatible: true,
  },
  Cloudflare: {
    baseUrl: "https://api.cloudflare.com/client/v4/accounts/default/ai/v1/chat/completions",
    openaiCompatible: true,
  },
  Github: {
    baseUrl: "https://models.github.ai/inference/chat/completions",
    openaiCompatible: true,
  },
  Nvidia: {
    baseUrl: "https://integrate.api.nvidia.com/v1/chat/completions",
    openaiCompatible: true,
  },
  OpencodeZen: {
    baseUrl: "https://opencode.ai/zen/v1/chat/completions",
    openaiCompatible: true,
  },
  Lumos: {
    baseUrl: "https://api.lumosel.vip/v1/messages",
    openaiCompatible: false,
  },
  TokenRouter: {
    baseUrl: "https://api.tokenrouter.com/v1/chat/completions",
    openaiCompatible: true,
  },
  Zai: {
    baseUrl: "https://api.z.ai/api/paas/v4/chat/completions",
    openaiCompatible: true,
  },
  ModelScope: {
    baseUrl: "https://api-inference.modelscope.cn/v1/chat/completions",
    openaiCompatible: true,
  },
  SiliconFlow: {
    baseUrl: "https://api.siliconflow.com/v1/chat/completions",
    openaiCompatible: true,
  },
  Requesty: {
    baseUrl: "https://router.requesty.ai/v1/chat/completions",
    openaiCompatible: true,
  },
  Chutes: {
    baseUrl: "https://llm.chutes.ai/v1/chat/completions",
    openaiCompatible: true,
  },
  OllamaCloud: {
    baseUrl: "https://ollama.com/v1/chat/completions",
    openaiCompatible: true,
  },
  Experiential: {
    baseUrl: "https://api.experientiallabs.ai/v1/chat/completions",
    openaiCompatible: true,
  },
  CodeCraft: {
    baseUrl: "https://codecraftapi.com/v1/chat/completions",
    openaiCompatible: true,
  },
  Inception: {
    baseUrl: "https://api.inceptionlabs.ai/v1/chat/completions",
    openaiCompatible: true,
  },
};

function catalogItemToConfig(item: CatalogItem): ProviderConfig {
  const isAnthropicFormat = item.format === "claude" || item.format === "anthropic";
  let authHeader = "Authorization";
  if (item.auth_header === "x-api-key" || item.auth_header === "api-key") {
    authHeader = item.auth_header;
  }
  return {
    baseUrl: item.base_url,
    openaiCompatible: !isAnthropicFormat,
    authHeader,
    authPrefix: item.auth_prefix ?? (authHeader === "Authorization" ? "Bearer " : ""),
    headers: item.headers ?? {},
  };
}

// ─── Catalog indexes (built once at module load) ─────────────────────────────
// The generated catalog is ~400 KB / 255+ providers, and resolveProvider also
// walked every model of every provider. Doing that per request added real,
// avoidable CPU to a hot path. These Maps make every lookup O(1).

const CONFIG_BY_LOOKUP = new Map<string, ProviderConfig>();
const PROVIDER_BY_MODEL = new Map<string, string>();
const PROVIDER_BY_ALIAS_PREFIX = new Map<string, string>();

for (const [key, item] of Object.entries(catalogMap)) {
  const config = catalogItemToConfig(item);
  const providerName = item.name || key;
  for (const alias of [key, item.id, item.alias, item.name]) {
    if (alias) CONFIG_BY_LOOKUP.set(alias.toLowerCase(), config);
  }
  for (const alias of [item.alias, item.id]) {
    if (alias) PROVIDER_BY_ALIAS_PREFIX.set(alias.toLowerCase(), providerName);
  }
  for (const m of item.models ?? []) {
    // First writer wins, matching the previous top-to-bottom scan order.
    const mid = m.id.toLowerCase();
    if (!PROVIDER_BY_MODEL.has(mid)) PROVIDER_BY_MODEL.set(mid, providerName);
  }
}

export function getProviderConfig(provider: Provider): ProviderConfig {
  if (DEFAULT_PROVIDER_CONFIGS[provider]) {
    return DEFAULT_PROVIDER_CONFIGS[provider];
  }

  const lower = provider.toLowerCase();
  const hit = CONFIG_BY_LOOKUP.get(lower);
  if (hit) return hit;

  // Default fallback for arbitrary standard OpenAI compatible endpoints
  return {
    baseUrl: `https://api.${lower}.com/v1/chat/completions`,
    openaiCompatible: true,
  };
}

// ─── Model → Provider Mapping ────────────────────────────────────────────────

const KNOWN_MODEL_PREFIXES: [string, Provider][] = [
  ["tokenrouter", "TokenRouter"],
  ["kimi", "TokenRouter"],
  ["moonshot", "TokenRouter"],
  ["lumos", "Lumos"],
  ["claude-opus-4", "Lumos"],
  ["claude-sonnet-4.5", "Lumos"],
  ["claude-haiku-4", "Lumos"],
  ["gpt-5.5", "Lumos"],
  ["glm", "Zai"],
  ["zai", "Zai"],
  ["modelscope", "ModelScope"],
  ["siliconflow", "SiliconFlow"],
  ["requesty", "Requesty"],
  ["chutes", "Chutes"],
  ["ollama", "OllamaCloud"],
  ["experiential", "Experiential"],
  ["xpl", "Experiential"],
  ["fable", "Experiential"],
  ["aion", "Experiential"],
  ["codecraft", "CodeCraft"],
  ["codecraftapi", "CodeCraft"],
  ["codecrafters", "CodeCraft"],
  ["gpt-5", "OpencodeZen"],
  ["gpt-", "OpenAI"],
  ["o1", "OpenAI"],
  ["o3", "OpenAI"],
  ["o4", "OpenAI"],
  ["davinci", "OpenAI"],
  ["llama", "Groq"],
  ["groq", "Groq"],
  ["mixtral", "Groq"],
  ["gemma", "Groq"],
  ["gemini", "Gemini"],
  ["claude", "Anthropic"],
  ["mistral", "Mistral"],
  ["codestral", "Mistral"],
  ["grok", "xAI"],
  ["deepseek", "DeepSeek"],
  ["command", "Cohere"],
  ["cohere", "Cohere"],
  ["nvidia", "Nvidia"],
  ["nim", "Nvidia"],
  ["zen", "OpencodeZen"],
  ["bazaar", "BazaarLink"],
  ["mercury", "Inception"],
  ["inception", "Inception"],
];

export function resolveProvider(model: string): Provider | null {
  const lowerModel = model.toLowerCase();

  // 1. Check known prefix map
  for (const [prefix, provider] of KNOWN_MODEL_PREFIXES) {
    if (lowerModel.startsWith(prefix)) return provider;
  }

  // 2. Check 255+ catalog models (O(1) via prebuilt index)
  const byModel = PROVIDER_BY_MODEL.get(lowerModel);
  if (byModel) return byModel;

  // 3. Check provider alias prefix (e.g. "openrouter/anthropic/claude-3")
  if (lowerModel.includes("/")) {
    const prefix = lowerModel.split("/")[0];
    const byPrefix = PROVIDER_BY_ALIAS_PREFIX.get(prefix);
    if (byPrefix) return byPrefix;
  }

  return null;
}

// ─── Model Mapping ────────────────────────────────────────────────────────────

const GROQ_MODEL_MAP: Record<string, string> = {
  "gpt-4o": "llama-3.3-70b-versatile",
  "gpt-4": "llama-3.3-70b-versatile",
  "gpt-4-turbo": "llama-3.3-70b-versatile",
  "gpt-3.5-turbo": "llama-3.1-8b-instant",
};

function mapToGroqModel(model: string): string | null {
  const lowerModel = model.toLowerCase();
  if (GROQ_MODEL_MAP[lowerModel]) return GROQ_MODEL_MAP[lowerModel];
  if (lowerModel.startsWith("gpt-4o")) return "llama-3.3-70b-versatile";
  if (lowerModel.startsWith("gpt-4")) return "llama-3.3-70b-versatile";
  if (lowerModel.startsWith("gpt-3.5")) return "llama-3.1-8b-instant";
  return null;
}

const ANTHROPIC_MODEL_MAP: Record<string, string> = {
  "gpt-4o": "claude-3-7-sonnet-20250219",
  "gpt-4": "claude-3-5-sonnet-20241022",
  "claude-sonnet-4": "claude-sonnet-4-6",
  "claude-3-5-sonnet": "claude-3-5-sonnet-20241022",
  // Lightweight tier, mirrors GROQ_MODEL_MAP's "gpt-3.5-turbo" -> llama-3.1-8b-instant
  // below. Callers (e.g. voice/clarity.rs's Clarity Pass) use "gpt-3.5-turbo" as the
  // cross-provider "small and fast" sentinel; without this entry it fell through
  // unmapped to Anthropic, which has no model by that literal name.
  "gpt-3.5-turbo": "claude-haiku-4-5-20251001",
};

function mapToAnthropicModel(model: string): string | null {
  const lowerModel = model.toLowerCase();
  if (ANTHROPIC_MODEL_MAP[lowerModel]) return ANTHROPIC_MODEL_MAP[lowerModel];
  if (lowerModel.startsWith("gpt-4")) return "claude-3-5-sonnet-20241022";
  if (lowerModel.startsWith("gpt-3.5")) return "claude-haiku-4-5-20251001";
  return null;
}

// ─── Fallback Provider Order ─────────────────────────────────────────────────

const CURATED_FALLBACK_ORDER: Provider[] = [
  "OpenAI", "Groq", "Anthropic", "Gemini", "Mistral",
  "xAI", "DeepSeek", "OpenRouter", "Cohere", "Cerebras", "Sambanova",
  "Cloudflare", "Github", "Nvidia", "OpencodeZen", "Lumos", "TokenRouter",
  "Zai", "ModelScope", "SiliconFlow", "Requesty", "Chutes", "OllamaCloud", "Experiential", "CodeCraft", "Inception",
];

/**
 * Fallback order for the no-explicit-rules case. Providers the vault actually
 * holds a key for come first (that's where failover can actually succeed),
 * then the curated order fills in the rest. Previously this was a frozen
 * 23-entry list that ignored both the vault and the 255-provider catalog.
 */
export function getFallbackProviders(primary: Provider, vaultProviders: Provider[]): Provider[] {
  const seen = new Set<string>([primary.toLowerCase()]);
  const out: Provider[] = [];
  const push = (p: Provider) => {
    const k = p.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      out.push(p);
    }
  };

  // Provider-specific priming for the two most common primaries.
  if (primary === "OpenAI") { push("Groq"); push("OpenRouter"); }
  else if (primary === "Groq") { push("OpenAI"); push("OpenRouter"); }
  else { push("OpenRouter"); }

  // Everything the user actually has a key for, in curated order first…
  const vaultSet = new Set(vaultProviders.map((p) => p.toLowerCase()));
  for (const p of CURATED_FALLBACK_ORDER) if (vaultSet.has(p.toLowerCase())) push(p);
  for (const p of vaultProviders) push(p); // …then any vault provider not in the curated list
  for (const p of CURATED_FALLBACK_ORDER) push(p); // …then the rest of the curated order

  return out;
}

// ─── Anthropic Format Translation ────────────────────────────────────────────

/** Normalize an Anthropic message content value to an array of content blocks. */
function toContentBlocks(content: string | AnthropicContentBlock[]): AnthropicContentBlock[] {
  if (typeof content === "string") {
    return content ? [{ type: "text", text: content }] : [];
  }
  return content;
}

/** Parse an OpenAI tool-call `arguments` JSON string into an object; `{}` on failure. */
function parseToolArguments(args: string | undefined): Record<string, unknown> {
  if (!args) return {};
  try {
    const parsed = JSON.parse(args);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Anthropic rejects consecutive messages with the same role. After translating
 * each OpenAI message we coalesce adjacent same-role messages: plain strings are
 * concatenated with a newline, otherwise both sides are normalized to content
 * arrays and merged. Mirrors `translate_anthropic_messages` in anthropic.rs.
 */
function coalesceAnthropicMessages(input: AnthropicMessage[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  for (const msg of input) {
    const last = out[out.length - 1];
    if (last && last.role === msg.role) {
      if (typeof last.content === "string" && typeof msg.content === "string") {
        last.content =
          last.content && msg.content
            ? last.content + "\n" + msg.content
            : last.content || msg.content;
      } else {
        last.content = [...toContentBlocks(last.content), ...toContentBlocks(msg.content)];
      }
    } else {
      out.push({ role: msg.role, content: msg.content });
    }
  }
  return out;
}

/** OpenAI fields the Anthropic Messages API has no equivalent for; reported as dropped when the caller set them. */
const ANTHROPIC_UNSUPPORTED = ["n", "seed", "presence_penalty", "frequency_penalty", "logit_bias", "user", "logprobs", "top_logprobs"] as const;

export function toAnthropicRequest(
  req: ChatCompletionRequest,
  isStream: boolean = false,
  dropped: string[] = []
): AnthropicRequest & { stream?: boolean } {
  let systemPrompt: string | undefined;
  const rawMessages: AnthropicMessage[] = [];

  for (const msg of req.messages) {
    if (msg.role === "system") {
      // OpenAI carries system in `messages`; Anthropic wants it top-level.
      systemPrompt = (systemPrompt ? systemPrompt + "\n" : "") + (msg.content ?? "");
    } else if (msg.role === "developer") {
      rawMessages.push({ role: "user", content: msg.content ?? "" });
    } else if (msg.role === "tool") {
      // OpenAI `role:"tool"` → Anthropic user message with a tool_result block.
      rawMessages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: msg.tool_call_id ?? "",
            content: msg.content ?? "",
          },
        ],
      });
    } else if (msg.role === "assistant") {
      if (msg.tool_calls && msg.tool_calls.length > 0) {
        const blocks: AnthropicContentBlock[] = [];
        if (msg.content) blocks.push({ type: "text", text: msg.content });
        for (const tc of msg.tool_calls) {
          blocks.push({
            type: "tool_use",
            id: tc.id,
            name: tc.function.name,
            input: parseToolArguments(tc.function.arguments),
          });
        }
        rawMessages.push({ role: "assistant", content: blocks });
      } else {
        rawMessages.push({ role: "assistant", content: msg.content ?? "" });
      }
    } else if (msg.role === "user") {
      rawMessages.push({ role: "user", content: msg.content ?? "" });
    }
  }

  const messages = coalesceAnthropicMessages(rawMessages);

  let mappedModel = req.model;
  const anthropicMapped = mapToAnthropicModel(req.model);
  if (anthropicMapped) mappedModel = anthropicMapped;

  const anthropicReq: AnthropicRequest & { stream?: boolean } = {
    model: mappedModel,
    max_tokens: req.max_tokens ?? 4096,
    messages,
    stream: isStream,
  };

  // Anthropic has no `response_format` / JSON mode. The portable equivalent is a
  // strong system instruction — better than silently dropping the caller's intent.
  const rf = req.response_format;
  if (rf?.type === "json_object" || rf?.type === "json_schema") {
    let jsonNudge = "You must respond with a single valid JSON value and nothing else — no prose, no markdown fences.";
    if (rf.type === "json_schema" && rf.json_schema?.schema) {
      jsonNudge += ` The JSON must conform to this JSON Schema: ${JSON.stringify(rf.json_schema.schema)}`;
    }
    systemPrompt = systemPrompt ? systemPrompt + "\n\n" + jsonNudge : jsonNudge;
  }

  if (systemPrompt) anthropicReq.system = systemPrompt;
  // OpenAI allows temperature 0–2, Anthropic 0–1 (higher is a 400). Newer Claude models also
  // reject temperature and top_p together, so temperature wins.
  if (req.temperature !== undefined) {
    anthropicReq.temperature = Math.min(req.temperature, 1);
    if (req.top_p !== undefined) dropped.push("top_p");
  } else if (req.top_p !== undefined) {
    anthropicReq.top_p = req.top_p;
  }
  for (const k of ANTHROPIC_UNSUPPORTED) {
    if ((req as unknown as Record<string, unknown>)[k] !== undefined) dropped.push(k);
  }
  if (req.stop) anthropicReq.stop_sequences = Array.isArray(req.stop) ? req.stop : [req.stop];

  // ── Tools: OpenAI [{type:"function", function:{...}}] → Anthropic [{name, input_schema}] ──
  if (req.tools && req.tools.length > 0) {
    const tools: AnthropicTool[] = [];
    for (const t of req.tools) {
      if (t.type !== "function" || !t.function) continue;
      const tool: AnthropicTool = {
        name: t.function.name,
        input_schema: t.function.parameters ?? { type: "object" },
      };
      if (t.function.description) tool.description = t.function.description;
      tools.push(tool);
    }
    if (tools.length > 0) anthropicReq.tools = tools;
  }

  // ── tool_choice mapping (matches anthropic.rs) ──
  //   "auto"                      → {type:"auto"}
  //   "required"                  → {type:"any"}
  //   "none"                      → {type:"none"} (tools stay declared: history may hold tool_use blocks)
  //   {type:"function",function}  → {type:"tool", name}
  if (req.tool_choice !== undefined && anthropicReq.tools) {
    const tc = req.tool_choice;
    let mapped: AnthropicToolChoice | undefined;
    if (tc === "auto") mapped = { type: "auto" };
    else if (tc === "required") mapped = { type: "any" };
    else if (tc === "none") mapped = { type: "none" };
    else if (typeof tc === "object" && tc.type === "function") {
      mapped = { type: "tool", name: tc.function.name };
    }
    if (mapped) anthropicReq.tool_choice = mapped;
  }

  return anthropicReq;
}

export function fromAnthropicResponse(resp: AnthropicResponse): ChatCompletionResponse {
  const usage = anthropicUsageToOpenAI(resp.usage ?? {});
  const text = resp.content
    .filter((b): b is Extract<AnthropicContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("");

  const toolCalls: ToolCall[] = resp.content
    .filter((b): b is Extract<AnthropicContentBlock, { type: "tool_use" }> => b.type === "tool_use")
    .map((b) => ({
      id: b.id,
      type: "function",
      function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
    }));

  let finishReason: "stop" | "length" | "tool_calls" = "stop";
  if (resp.stop_reason === "max_tokens") finishReason = "length";
  else if (resp.stop_reason === "tool_use" || toolCalls.length > 0) finishReason = "tool_calls";

  return {
    id: resp.id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: resp.model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: text || (toolCalls.length > 0 ? null : ""),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: finishReason,
      },
    ],
    ...(usage ? { usage } : {}),
  };
}

// ─── Request Execution ──────────────────────────────────────────────────────

export interface RouterConfig {
  /** Per-attempt timeout for non-stream calls; also the default time-to-first-byte for streams. */
  timeout: number;
  /** Streams: time to first byte (default: `timeout`). */
  timeoutMs?: number;
  /** Streams: max gap between chunks once started (default 30s). */
  idleTimeoutMs?: number;
  overallTimeout?: number;
  maxRetries: number;
  keysPerTier?: number;
  debug: boolean;
  routingRules?: RoutingRule[];
  circuitBreaker?: CircuitBreaker;
  quotaMap?: QuotaMap;
  onComplete?: (info: CompleteInfo) => void | Promise<void>;
  /** Extra strings (vault string, password) that must never appear in errors or logs. Vault keys are always redacted. */
  secrets?: string[];
}

/** Safety cap on how many provider tiers the no-rules cascade will walk. */
const MAX_AUTO_TIERS = 8;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
const ERROR_BODY_READ_LIMIT = 16_384;

/** Endpoints that answered 400/422 to `stream_options`; we stop sending it there for this process. */
const streamOptionsRejected = new Set<string>();

function isAnthropicStyle(provider: Provider, config: ProviderConfig): boolean {
  return !config.openaiCompatible || provider === "Anthropic" || provider === "Lumos";
}

/** The model name that is actually put on the wire for `provider`. */
function wireModelFor(provider: Provider, model: string, config: ProviderConfig): string {
  return isAnthropicStyle(provider, config) ? mapToAnthropicModel(model) ?? model : model;
}

interface UpstreamRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  wireModel: string;
  /** Fields removed because the route can't take them. */
  dropped: string[];
  /** True when the SDK (not the caller) added `stream_options`. */
  injectedStreamOptions: boolean;
}

/** OpenAI reasoning families: no `max_tokens`, no sampling knobs. */
const OPENAI_REASONING = /^(o\d|gpt-5)/i;
const OPENAI_NO_SAMPLING = /^(o\d|gpt-5(?!.*-chat))/i;

function buildUpstreamRequest(
  provider: Provider,
  apiKey: string,
  request: ChatCompletionRequest,
  model: string,
  isStream: boolean,
  config: ProviderConfig,
  injectStreamUsage: boolean
): UpstreamRequest {
  const dropped: string[] = [];

  if (isAnthropicStyle(provider, config)) {
    const anthropicReq = toAnthropicRequest({ ...request, model }, isStream, dropped);
    return {
      url: config.baseUrl,
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
        Authorization: `Bearer ${apiKey}`,
        "anthropic-version": "2023-06-01",
        ...(config.headers || {}),
      },
      body: JSON.stringify(anthropicReq),
      wireModel: anthropicReq.model,
      dropped,
      injectedStreamOptions: false,
    };
  }

  const body: Record<string, any> = {};
  for (const [k, v] of Object.entries({ ...request, model, stream: isStream })) {
    if (v !== undefined) body[k] = v;
  }
  const drop = (k: string) => {
    if (k in body) {
      delete body[k];
      dropped.push(k);
    }
  };

  for (const k of config.dropParams ?? []) drop(k);

  if (provider.toLowerCase() === "groq" && Array.isArray(body.messages) && body.messages.some((m: any) => m?.name !== undefined)) {
    body.messages = body.messages.map(({ name: _name, ...rest }: any) => rest);
    dropped.push("messages[].name");
  }

  if (provider === "OpenAI") {
    if (OPENAI_REASONING.test(model) && body.max_tokens !== undefined) {
      if (body.max_completion_tokens === undefined) body.max_completion_tokens = body.max_tokens;
      delete body.max_tokens;
    }
    if (OPENAI_NO_SAMPLING.test(model)) {
      for (const k of ["temperature", "top_p", "presence_penalty", "frequency_penalty"]) drop(k);
    }
  }

  // Streamed usage: only sent when the provider takes it, the caller hasn't decided, and it hasn't been rejected before.
  let injected = false;
  const supportsUsageOption = config.streamUsageOption !== false;
  if (!isStream) {
    drop("stream_options");
  } else if (!supportsUsageOption) {
    drop("stream_options");
  } else if (!injectStreamUsage || streamOptionsRejected.has(config.baseUrl)) {
    // An empty object has no caller-supplied option to preserve. Leaving it
    // present repeats the exact same parameter rejection on the second POST.
    if (body.stream_options && !Object.keys(body.stream_options).length) drop("stream_options");
  } else {
    const so = body.stream_options;
    if (!so) {
      body.stream_options = { include_usage: true };
      injected = true;
    } else if (so.include_usage === undefined) {
      body.stream_options = { ...so, include_usage: true };
      injected = true;
    }
  }

  const authHeaderName = config.authHeader || "Authorization";
  const authPrefix = config.authPrefix !== undefined ? config.authPrefix : "Bearer ";
  return {
    url: config.baseUrl,
    headers: {
      "Content-Type": "application/json",
      [authHeaderName]: authPrefix ? `${authPrefix}${apiKey}` : apiKey,
      "HTTP-Referer": "https://keyking.ledgion.in",
      "X-Title": "KeyKing",
      ...(config.headers || {}),
    },
    body: JSON.stringify(body),
    wireModel: model,
    dropped,
    injectedStreamOptions: injected,
  };
}

/** Read a response body as text, bounded by the attempt's abort (a stalled body can't hang forever). */
async function readText(response: Response, attempt: AttemptControl, maxChars = Infinity): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let out = "";
  try {
    for (;;) {
      const { done, value } = await guardedRead(reader, attempt);
      if (done) break;
      out += decoder.decode(value, { stream: true });
      if (out.length >= maxChars) break;
    }
    out += decoder.decode();
    return out;
  } finally {
    reader.cancel().catch(() => {});
  }
}

/** A failed error-body read must not turn an authoritative HTTP status
 * (especially a terminal 4xx) into a retryable network error. */
async function errorText(response: Response, attempt: AttemptControl): Promise<string> {
  try {
    return await readText(response, attempt, ERROR_BODY_READ_LIMIT);
  } catch {
    if (attempt.reason === "caller") throw new RequestAbortedError();
    return "";
  }
}

type Sent =
  | { kind: "json"; response: ChatCompletionResponse; dropped: string[] }
  | { kind: "stream"; source: ChunkSource; dropped: string[] };

async function sendToProvider(
  provider: Provider,
  apiKey: string,
  request: ChatCompletionRequest,
  model: string,
  opts: {
    /** Non-stream: total time for the call. Stream: time to first byte. */
    timeoutMs: number;
    idleTimeoutMs: number;
    quotaMap: QuotaMap;
    attempt: AttemptControl;
    redact: Redactor;
    log: (msg: string) => void;
  }
): Promise<Sent> {
  const config = getProviderConfig(provider);
  const isStream = request.stream === true;
  const anthropicStyle = isAnthropicStyle(provider, config);
  const { attempt, redact } = opts;
  const limits = { timeoutMs: opts.timeoutMs, idleTimeoutMs: opts.idleTimeoutMs };

  opts.log(
    `→ ${provider} (model: ${model}, stream: ${isStream}, ` +
      `${isStream ? `ttfb: ${opts.timeoutMs}ms, idle: ${opts.idleTimeoutMs}ms` : `timeout: ${opts.timeoutMs}ms`})`
  );

  // Streams: bounds time-to-first-byte only; cleared when the first body read completes.
  // Non-stream: bounds the whole call including reading the body.
  const clearTimer = attempt.startTimer(opts.timeoutMs, isStream ? "ttfb" : "timeout");

  const fetchUpstream = async (up: UpstreamRequest): Promise<Response> => {
    let response: Response;
    try {
      attempt.httpRequests++;
      response = await fetch(up.url, { method: "POST", headers: up.headers, body: up.body, signal: attempt.signal });
    } catch (err) {
      throw mapUpstreamFailure(err, attempt, provider, limits, redact);
    }
    extractQuotaHeaders(response, provider, apiKey, opts.quotaMap);
    return response;
  };

  try {
    let up = buildUpstreamRequest(provider, apiKey, request, model, isStream, config, true);
    let response = await fetchUpstream(up);
    let errText: string | undefined;

    if (!response.ok) {
      errText = await errorText(response, attempt);
      if (
        up.injectedStreamOptions &&
        (response.status === 400 || response.status === 422) &&
        /stream_options|include_usage/i.test(errText)
      ) {
        // The provider rejects the option: remember, and retry this same route without it (not a fallback).
        streamOptionsRejected.add(config.baseUrl);
        opts.log(`${provider} rejected stream_options; retrying without it`);
        up = buildUpstreamRequest(provider, apiKey, request, model, isStream, config, false);
        response = await fetchUpstream(up);
        errText = response.ok ? undefined : await errorText(response, attempt);
      }
    }

    if (!response.ok) {
      throw new ProviderError(
        `${provider} returned ${response.status}: ${redact(truncate(errText ?? ""))}`,
        provider,
        response.status,
        {
          kind: classifyHttpFailure(response.status, errText ?? ""),
          retryAfterMs: parseRetryAfter(response.headers.get("retry-after")),
        }
      );
    }

    if (isStream) {
      if (!response.body) {
        throw new ProviderError(`${provider} returned an empty stream body`, provider, undefined, { kind: "server" });
      }
      const reader = response.body.getReader();
      const sse = new SSEReader(reader, attempt, opts.idleTimeoutMs, clearTimer);
      const source: ChunkSource = anthropicStyle
        ? new AnthropicChunkSource(sse, reader, attempt, new AnthropicStreamTranslator(up.wireModel, provider, redact))
        : new OpenAIChunkSource(sse, reader, attempt, {
            provider,
            model: up.wireModel,
            toolCallFinishFix: provider.toLowerCase() === "gemini",
            redact,
          });
      return { kind: "stream", source, dropped: up.dropped };
    }

    const text = await readText(response, attempt);
    clearTimer();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      throw new ProviderError(`${provider} returned a non-JSON response`, provider, response.status, { kind: "server" });
    }
    // A few compatible gateways wrap an error in a 2xx response. Do not
    // meter it as success or replay an unclassified billing/auth failure.
    if (json?.error) {
      const status = errorStatus(json.error);
      const detail = String(json.error.message ?? "upstream error");
      throw new ProviderError(`${provider} returned an error: ${truncate(redact(detail))}`, provider, status, {
        kind: status ? classifyHttpFailure(status, detail) : "server",
        retryable: status === undefined ? false : undefined,
        retryAfterMs: parseRetryAfter(response.headers.get("retry-after")),
      });
    }
    if (!Array.isArray(anthropicStyle ? json?.content : json?.choices)) {
      // A malformed success may still have been billed. Don't replay it.
      throw new ProviderError(`${provider} returned an invalid completion`, provider, response.status, { kind: "server", retryable: false });
    }
    const result: ChatCompletionResponse = anthropicStyle
      ? fromAnthropicResponse(json as AnthropicResponse)
      : (json as ChatCompletionResponse);
    result._keyking_provider = provider;
    return { kind: "json", response: result, dropped: up.dropped };
  } catch (err) {
    clearTimer();
    // e.g. a stalled body aborted by the timer: surface it as a typed timeout, not a generic failure.
    throw mapUpstreamFailure(err, attempt, provider, limits, redact);
  }
}

// ─── onComplete bookkeeping ──────────────────────────────────────────────────

type CompleteCallback = (info: CompleteInfo) => void | Promise<void>;

function describeError(e: unknown, redact: Redactor): NonNullable<CompleteInfo["error"]> {
  const err = e instanceof Error ? e : new Error(String(e));
  return {
    name: err.name,
    message: redact(err.message),
    code: err instanceof KeyKingError ? err.code : "UNKNOWN",
    ...((err as { statusCode?: number }).statusCode !== undefined ? { status: (err as { statusCode?: number }).statusCode } : {}),
    ...(err instanceof ProviderError ? { retryable: err.retryable } : {}),
  };
}

/** Fires the caller's `onComplete` callbacks exactly once, whichever way the call ends. */
class Completion {
  private done = false;
  served?: { provider: string; model: string };

  constructor(
    private readonly callbacks: Array<CompleteCallback | undefined>,
    private readonly requested: string,
    private readonly t0: number,
    private readonly attempts: RoutingAttempt[],
    private readonly isStream: boolean,
    private readonly redact: Redactor,
    private readonly log: (msg: string) => void
  ) {}

  finish(r: { error?: unknown; aborted?: boolean; usage?: CompletionUsage; usageMissing?: boolean; ttfbMs?: number }): void {
    if (this.done) return;
    this.done = true;
    const first = this.attempts[0];
    const build = (): CompleteInfo => ({
      ...(this.served ? { provider: this.served.provider, model: this.served.model } : {}),
      requested_model: this.requested,
      // A callback must not change the response or the other callback's receipt.
      ...(r.usage ? { usage: structuredClone(r.usage) } : {}),
      usage_missing: r.usage == null,
      attempts: this.attempts.map((a) => ({ ...a })),
      fallback: !!this.served && !!first && (first.provider !== this.served.provider || first.model !== this.served.model),
      latency_ms: Date.now() - this.t0,
      ...(r.ttfbMs !== undefined ? { ttfb_ms: r.ttfbMs } : {}),
      stream: this.isStream,
      ...(r.aborted ? { aborted: true } : {}),
      ...(r.error !== undefined ? { error: describeError(r.error, this.redact) } : {}),
    });
    for (const cb of this.callbacks) {
      if (!cb) continue;
      try {
        const ret = cb(build());
        if (ret && typeof (ret as Promise<void>).catch === "function") {
          (ret as Promise<void>).catch((e) => this.log(`onComplete callback rejected: ${e instanceof Error ? e.name : "error"}`));
        }
      } catch (e) {
        // A metering callback must never break the response it is reporting on.
        this.log(`onComplete callback threw: ${e instanceof Error ? e.name : "error"}`);
      }
    }
  }
}

/**
 * Report a failure that happened before routing started (e.g. the vault failed to
 * decrypt) so `onComplete` still fires exactly once for that call.
 */
export function reportEarlyFailure(
  err: unknown,
  requestedModel: string,
  isStream: boolean,
  callbacks: Array<CompleteCallback | undefined>,
  secrets: string[] = [],
  debug = false
): void {
  const redact = makeRedactor(secrets);
  const log = (msg: string) => {
    if (debug) console.error(redact(`[keyking] ${msg}`));
  };
  new Completion(callbacks, requestedModel, Date.now(), [], isStream, redact, log).finish({
    error: err,
    aborted: err instanceof RequestAbortedError,
  });
}

// ─── Smart Router with Priority Ladder & Request-Level Deadline ──────────────

export async function routeRequest(
  request: ChatCompletionRequest,
  vaultEntries: VaultEntry[],
  config: RouterConfig,
  options: RequestOptions = {}
): Promise<ChatCompletionResponse | AsyncGenerator<ChatCompletionChunk, void, unknown>> {
  const originalModel = request.model;
  const circuitBreaker = config.circuitBreaker ?? globalCircuitBreaker;
  const quotaMap = config.quotaMap ?? globalQuotaMap;
  const routeStart = Date.now();
  const isStreamRequest = request.stream === true;

  const redact = makeRedactor([...vaultEntries.map((e) => e.key), ...(config.secrets ?? [])]);
  const log = (msg: string) => {
    if (config.debug) console.error(redact(`[keyking] ${msg}`));
  };

  const attempts: RoutingAttempt[] = [];
  const completion = new Completion(
    [config.onComplete, options.onComplete],
    originalModel,
    routeStart,
    attempts,
    isStreamRequest,
    redact,
    log
  );

  try {
    return await route();
  } catch (err) {
    completion.finish({ error: err, aborted: err instanceof RequestAbortedError });
    throw err;
  }

  async function route(): Promise<ChatCompletionResponse | AsyncGenerator<ChatCompletionChunk, void, unknown>> {
    if (options.signal?.aborted) throw new RequestAbortedError();

    // Group stored keys by provider
    const providerKeys = new Map<string, string[]>();
    for (const entry of vaultEntries) {
      const pKey = entry.provider;
      if (!providerKeys.has(pKey)) providerKeys.set(pKey, []);
      providerKeys.get(pKey)!.push(entry.key);
    }
    const vaultProviders = [...providerKeys.keys()] as Provider[];

    // Construct ordered Priority Tiers: [{ provider, model }]
    interface PriorityTier {
      provider: Provider;
      model: string;
    }

    const priorityTiers: PriorityTier[] = [];

    if (config.routingRules && config.routingRules.length > 0) {
      for (const rule of config.routingRules) {
        priorityTiers.push({ provider: rule.provider, model: rule.model });
      }
    } else {
      const primaryProvider = resolveProvider(originalModel);
      if (!primaryProvider) {
        throw new NoProviderError(originalModel);
      }

      priorityTiers.push({ provider: primaryProvider, model: originalModel });

      const fallbacks = getFallbackProviders(primaryProvider, vaultProviders);
      for (const fb of fallbacks) {
        let targetModel = originalModel;
        if (fb === "Groq") {
          targetModel = mapToGroqModel(originalModel) || originalModel;
        } else if (fb === "Anthropic") {
          targetModel = mapToAnthropicModel(originalModel) || originalModel;
        }
        priorityTiers.push({ provider: fb, model: targetModel });
      }
    }

    const hasExplicitRules = !!(config.routingRules && config.routingRules.length > 0);
    const overallTimeoutMs = config.overallTimeout ?? 120_000;
    const deadline = routeStart + overallTimeoutMs;
    // Zero is the SDK's internal sentinel for the default: the full explicit
    // chain, or up to eight eligible auto tiers. A positive cap applies to both.
    const maxProviderTiersToTry = config.maxRetries > 0
      ? Math.max(1, Math.floor(config.maxRetries))
      : hasExplicitRules ? priorityTiers.length : MAX_AUTO_TIERS;
    // Exhaust the provider's available credentials before changing providers.
    // The overall deadline still bounds a large vault; callers can set a cap.
    const keysPerTier = Math.max(1, Math.floor(config.keysPerTier ?? Number.POSITIVE_INFINITY));

    // Streams: time to first byte. Non-stream: total per-attempt time. Neither limits a healthy stream's duration.
    const ttfbLimit = options.timeoutMs ?? config.timeoutMs ?? config.timeout;
    const totalLimit = options.timeout ?? config.timeout;
    const idleLimit = options.idleTimeoutMs ?? config.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;

    const errors: ProviderError[] = [];
    let tiersAttempted = 0;
    let unavailable: ProviderError | undefined;

    // OUTER LOOP: Iterate priority tiers sequentially.
    // Each tier represents an explicit fallback priority (e.g. Groq -> Anthropic -> OpenAI).
    for (const tier of priorityTiers) {
      if (tiersAttempted >= maxProviderTiersToTry) {
        break;
      }

      // Find keys for this provider in the vault (case-insensitive lookup)
      let keys: string[] = [];
      for (const [storedProv, storedKeys] of providerKeys.entries()) {
        if (storedProv.toLowerCase() === tier.provider.toLowerCase()) {
          keys.push(...storedKeys);
        }
      }
      keys = [...new Set(keys)];

      if (!keys || keys.length === 0) {
        // No keys for this provider in vault, skip to next tier without consuming tier retry budget
        continue;
      }

      let keysAttempted = 0;
      const providerConfig = getProviderConfig(tier.provider);
      const wireModel = wireModelFor(tier.provider, tier.model, providerConfig);

      for (const key of quotaMap.sortKeys(keys)) {
        if (keysAttempted >= keysPerTier) break;
        if (options.signal?.aborted) throw new RequestAbortedError();

        const remainingTime = deadline - Date.now();
        if (remainingTime <= 0) {
          throw new AllProvidersFailedError(
            originalModel,
            [...errors, new ProviderError(`Request deadline of ${overallTimeoutMs}ms exceeded`, tier.provider, undefined, { kind: "timeout" })],
            attempts.map((a) => ({ ...a }))
          );
        }

        // Check at dispatch, not just when building the queue: another call can
        // put a queued key on cooldown. Skipping never consumes either budget.
        const owner = Symbol();
        if (circuitBreaker.isModelLocked(key, wireModel) || !circuitBreaker.probe(key, owner)) {
          const wait = circuitBreaker.retryAfterMs(key, wireModel);
          if (!unavailable || (wait !== undefined && wait < (unavailable.retryAfterMs ?? Infinity))) {
            unavailable = new ProviderError(
              "Matching keys are temporarily unavailable (cooldown, model lock or recovery probe)",
              tier.provider, undefined, { retryable: true, retryAfterMs: wait }
            );
          }
          continue;
        }
        if (keysAttempted === 0) tiersAttempted++;
        keysAttempted++;

        const perAttemptLimit = isStreamRequest ? ttfbLimit : totalLimit;
        const attemptTimeout = perAttemptLimit > 0 ? Math.min(perAttemptLimit, remainingTime) : remainingTime;
        const attempt = new AttemptControl(options.signal);
        const limits = { timeoutMs: attemptTimeout, idleTimeoutMs: idleLimit };
        // A keepalive is a byte, but not a usable completion. Keep the cascade
        // deadline armed until prime() succeeds, never across a healthy stream.
        const clearDeadline = isStreamRequest ? attempt.startTimer(remainingTime, "deadline") : undefined;

        try {
          const sent = await sendToProvider(tier.provider, key, request, tier.model, {
            timeoutMs: attemptTimeout,
            idleTimeoutMs: idleLimit,
            quotaMap,
            attempt,
            redact,
            log,
          });

          const okEntry: RoutingAttempt = {
            provider: tier.provider, model: wireModel, ok: true, http_requests: attempt.httpRequests,
          };
          const makeMeta = (final: boolean, ttfbMs: number | undefined, usageMissing: boolean): KeyKingMeta => {
            const list = attempts.some((a) => a.ok) ? attempts : [...attempts, okEntry];
            const first = list[0];
            const latency = Date.now() - routeStart;
            return {
              provider: tier.provider,
              model: wireModel,
              requested_model: originalModel,
              fallback: first.provider !== tier.provider || first.model !== wireModel,
              attempts: list.map((a) => ({ ...a })),
              latency_ms: latency,
              ...(ttfbMs !== undefined ? { ttfb_ms: ttfbMs } : {}),
              ...(usageMissing ? { usage_missing: true } : {}),
              ...(sent.dropped.length > 0 ? { dropped_params: [...sent.dropped] } : {}),
              latencyMs: latency,
            };
          };

          if (sent.kind === "json") {
            attempt.dispose();
            circuitBreaker.recordSuccess(key, owner);
            attempts.push(okEntry);
            const resp = sent.response;
            const usageMissing = !resp.usage;
            resp._keyking = makeMeta(true, undefined, usageMissing);
            resp._keyking_provider = resp._keyking_provider ?? tier.provider;
            completion.served = { provider: tier.provider, model: wireModel };
            completion.finish({ usage: resp.usage, usageMissing });
            return resp;
          }

          const handle = new RoutedStream({
            source: sent.source,
            attempt,
            provider: tier.provider,
            model: wireModel,
            buildMeta: makeMeta,
            mapError: (e) => mapUpstreamFailure(e, attempt, tier.provider, limits, redact),
            onEnd: (r) => {
              if (r.error instanceof ProviderError) {
                const { kind, statusCode, retryAfterMs } = r.error;
                if (kind === "model") circuitBreaker.lockModel(key, wireModel, 300_000);
                else if (kind && kind !== "client") circuitBreaker.recordFailure(key, kind, retryAfterMs);
                // The first chunk retains its point-in-time metadata. The final
                // receipt and thrown error must reflect the interrupted answer.
                Object.assign(okEntry, { ok: false, status: statusCode, statusCode, error_code: kind, error: r.error.message });
                r.error.attempts = attempts.map(a => ({ ...a }));
              }
              if (r.error) log(`✗ ${tier.provider}/${wireModel} stream ended with error: ${r.error.message}`);
              completion.finish(r);
            },
            startedAt: routeStart,
            now: Date.now,
          });
          // Read the first chunk before returning: failures up to here are still safe to fall back from.
          await handle.prime();
          clearDeadline?.();
          circuitBreaker.recordSuccess(key, owner);
          attempts.push(okEntry);
          completion.served = { provider: tier.provider, model: wireModel };
          return handle;
        } catch (err) {
          attempt.dispose();
          if (err instanceof RequestAbortedError) {
            circuitBreaker.releaseProbe(key, owner);
            attempts.push({
              provider: tier.provider, model: wireModel, ok: false,
              http_requests: attempt.httpRequests, error_code: "aborted",
            });
            throw err;
          }

          const providerError =
            err instanceof ProviderError
              ? err
              : new ProviderError(redact(err instanceof Error ? err.message : String(err)), tier.provider, undefined, { kind: "network" });

          errors.push(providerError);
          attempts.push({
            provider: tier.provider,
            model: wireModel,
            ok: false,
            http_requests: attempt.httpRequests,
            status: providerError.statusCode,
            statusCode: providerError.statusCode,
            ...(providerError.kind ? { error_code: providerError.kind } : {}),
            error: providerError.message,
          });

          const kind: FailureKind =
            providerError.kind ?? (providerError.statusCode === 401 ? "auth" : "network");

          if (kind === "model" || kind === "client") {
            circuitBreaker.releaseProbe(key, owner);
            if (kind === "model") circuitBreaker.lockModel(key, wireModel, 300_000);
          } else {
            circuitBreaker.recordFailure(key, kind, providerError.retryAfterMs);
          }

          log(
            `✗ ${tier.provider}/${wireModel} failed (${kind}${providerError.statusCode ? " " + providerError.statusCode : ""}, ` +
              `${providerError.retryable ? "retryable" : "not retryable"})` +
              `${providerError.retryAfterMs ? ` retry-after ${providerError.retryAfterMs}ms` : ""}: ${providerError.message}`
          );

          if (!providerError.retryable) {
            // A request, authentication or billing error must not silently cascade.
            providerError.attempts = attempts.map((a) => ({ ...a }));
            throw providerError;
          }
        }
      }
    }

    if (errors.length === 0) {
      // No requests were made: explain a temporary block without manufacturing
      // a wire status or misleading callers that they have no configured keys.
      if (unavailable) throw new AllProvidersFailedError(originalModel, [unavailable], []);
      throw new NoProviderError(originalModel);
    }

    throw new AllProvidersFailedError(originalModel, errors, attempts.map((a) => ({ ...a })));
  }
}
