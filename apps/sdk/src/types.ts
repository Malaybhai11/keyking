// ─── Vault Types ──────────────────────────────────────────────────────────────

/** A single entry stored in the encrypted KeyKing vault. */
export interface VaultEntry {
  provider: string;
  key: string;
}

// ─── Provider Types ──────────────────────────────────────────────────────────

/** Supported LLM provider identifiers (supports all 255+ KeyKing catalog providers). */
export type KnownProvider =
  | "OpenAI"
  | "Groq"
  | "Anthropic"
  | "Gemini"
  | "Mistral"
  | "xAI"
  | "DeepSeek"
  | "OpenRouter"
  | "Cohere"
  | "Cerebras"
  | "Sambanova"
  | "Cloudflare"
  | "Github"
  | "Nvidia"
  | "OpencodeZen"
  | "Lumos"
  | "TokenRouter"
  | "Zai"
  | "ModelScope"
  | "SiliconFlow"
  | "Requesty"
  | "Chutes"
  | "OllamaCloud"
  | "Experiential"
  | "CodeCraft"
  | "BazaarLink"
  | "Inception"
  | "Together"
  | "Fireworks"
  | "Anyscale"
  | "Perplexity"
  | "Hyperbolic"
  | "Novita"
  | "DeepInfra"
  | "InferenceNet"
  | "Friendli"
  | "Nebius"
  | "VoyageAI"
  | "Replicate";

export type Provider = KnownProvider | (string & {});

/** Provider endpoint configuration. */
export interface ProviderConfig {
  baseUrl: string;
  /** Whether this provider uses the standard OpenAI-compatible format. */
  openaiCompatible: boolean;
  /** Custom auth header name (default: "Authorization") */
  authHeader?: string;
  /** Custom auth prefix (default: "Bearer ") */
  authPrefix?: string;
  /** Additional required headers */
  headers?: Record<string, string>;
  /**
   * Whether the endpoint accepts `stream_options: { include_usage: true }`.
   * Defaults to true for OpenAI-compatible providers; set false for providers that
   * reject unknown fields (the option is then never sent).
   */
  streamUsageOption?: boolean;
  /** Request fields this provider is documented to reject; stripped (and reported in `_keyking.dropped_params`). */
  dropParams?: string[];
}

// ─── Chat Completion Types (OpenAI-compatible) ───────────────────────────────

export interface ChatMessage {
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content: string | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
}

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface Tool {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export type ResponseFormat =
  | { type: "text" | "json_object" }
  | {
      type: "json_schema";
      json_schema: { name: string; description?: string; schema?: Record<string, unknown>; strict?: boolean };
    };

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  top_p?: number;
  n?: number;
  stream?: boolean;
  stop?: string | string[];
  max_tokens?: number;
  presence_penalty?: number;
  frequency_penalty?: number;
  logit_bias?: Record<string, number>;
  user?: string;
  tools?: Tool[];
  tool_choice?: "none" | "auto" | "required" | { type: "function"; function: { name: string } };
  response_format?: ResponseFormat;
  seed?: number;
  /** Set `{ include_usage: false }` to opt out of the SDK's automatic usage reporting on streams. */
  stream_options?: { include_usage?: boolean };
  max_completion_tokens?: number;
  parallel_tool_calls?: boolean;
}

export interface ChatCompletionChoice {
  index: number;
  message: ChatMessage;
  finish_reason: "stop" | "length" | "tool_calls" | "content_filter" | null;
}

export interface PromptTokensDetails {
  /** Input tokens served from the provider's prompt cache (already included in `prompt_tokens`). */
  cached_tokens?: number;
  /** Anthropic only: input tokens written to the cache (already included in `prompt_tokens`). */
  cache_creation_input_tokens?: number;
  [key: string]: unknown;
}

export interface CompletionUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  prompt_tokens_details?: PromptTokensDetails;
  completion_tokens_details?: Record<string, unknown>;
}

/** One routing attempt the SDK made while serving a request. */
export interface RoutingAttempt {
  provider: string;
  model: string;
  ok: boolean;
  /** Calls to fetch for this key, including any stream-options compatibility retry. */
  http_requests?: number;
  /** HTTP status or equivalent numeric code from a provider error envelope. */
  status?: number;
  /** A FailureKind, or `aborted` if the caller cancelled an in-flight attempt. */
  error_code?: string;
  /** Redacted error message of a failed attempt. */
  error?: string;
  /** Same as `status`; kept for 3.0.x compatibility. */
  statusCode?: number;
}

/** Structured routing facts attached by the SDK to every response and to the first and final stream chunks. */
export interface KeyKingMeta {
  /** The provider that actually served the request. */
  provider: string;
  /** The model actually sent upstream (may differ from the requested model). */
  model: string;
  /** The model the caller asked for. */
  requested_model: string;
  /** True when the serving provider/model differs from the first route tried. */
  fallback: boolean;
  /** Every attempt in order, including the serving route (last). */
  attempts: RoutingAttempt[];
  /** Milliseconds since the call started (total for non-stream and final stream chunk; so far on the first chunk). */
  latency_ms: number;
  /** Streams only: routing start to the first chunk, including earlier attempts. */
  ttfb_ms?: number;
  /** True when the provider reported no token usage; `usage` is then left undefined rather than invented. */
  usage_missing?: boolean;
  /** Request fields that were removed or renamed because the route does not support them. */
  dropped_params?: string[];
  /** @deprecated 3.0.x name for `latency_ms`. */
  latencyMs: number;
}

export interface ChatCompletionResponse {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: ChatCompletionChoice[];
  usage?: CompletionUsage;
  system_fingerprint?: string;
  /** The provider that actually served this request. */
  _keyking_provider?: string;
  /** Structured routing metadata (provider, model, attempts, latency). */
  _keyking?: KeyKingMeta;
}

export interface ChatCompletionChunkToolCall {
  index: number;
  id?: string;
  type?: "function";
  function?: { name?: string; arguments?: string };
}

export interface ChatCompletionChunkChoice {
  index: number;
  delta: {
    role?: "system" | "developer" | "user" | "assistant" | "tool";
    content?: string | null;
    tool_calls?: ChatCompletionChunkToolCall[];
  };
  finish_reason: "stop" | "length" | "tool_calls" | "content_filter" | null;
}

export interface ChatCompletionChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: ChatCompletionChunkChoice[];
  /** Token usage. Present on the final chunk (`choices: []` is fine) when the provider reported it. */
  usage?: CompletionUsage;
  /** The provider that actually served this request. */
  _keyking_provider?: string;
  /** Routing facts — attached to the first chunk (partial, latency so far) and the final chunk (complete, with usage). */
  _keyking?: KeyKingMeta;
}

// ─── Anthropic-specific types (internal) ─────────────────────────────────────

export interface AnthropicTextBlock {
  type: "text";
  text: string;
}

export interface AnthropicToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface AnthropicToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
}

export type AnthropicContentBlock =
  | AnthropicTextBlock
  | AnthropicToolUseBlock
  | AnthropicToolResultBlock;

export interface AnthropicMessage {
  role: "user" | "assistant";
  content: string | AnthropicContentBlock[];
}

export interface AnthropicTool {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
}

export type AnthropicToolChoice =
  | { type: "auto" }
  | { type: "none" }
  | { type: "any" }
  | { type: "tool"; name: string };

export interface AnthropicRequest {
  model: string;
  max_tokens: number;
  messages: AnthropicMessage[];
  system?: string;
  temperature?: number;
  top_p?: number;
  stop_sequences?: string[];
  tools?: AnthropicTool[];
  tool_choice?: AnthropicToolChoice;
}

export interface AnthropicResponse {
  id: string;
  type: "message";
  role: "assistant";
  content: AnthropicContentBlock[];
  model: string;
  stop_reason: "end_turn" | "max_tokens" | "stop_sequence" | "tool_use" | null;
  stop_sequence: string | null;
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
}

// ─── SDK Configuration ──────────────────────────────────────────────────────

export interface RoutingRule {
  provider: Provider;
  model: string;
}

export interface KeyKingConfig {
  /**
   * The encrypted vault string exported from the KeyKing desktop app.
   * Starts with "KK_VAULT_".
   * Can also be read from the KEYKING_VAULT environment variable.
   */
  vault?: string;

  /**
   * The password used to encrypt the vault.
   * Can also be read from the KEYKING_PASSWORD environment variable.
   */
  password?: string;

  /**
   * Request timeout per attempt in milliseconds. Defaults to 60000 (60s).
   */
  timeout?: number;

  /**
   * Overall request-level deadline across all fallback providers in milliseconds.
   * Prevents cascading retries from blocking indefinitely. Defaults to 120000 (2 minutes).
   */
  overallTimeout?: number;

  /**
   * Maximum number of provider tiers to try before giving up.
   * A positive integer caps both explicit rules and automatic routing.
   * Unset or zero: up to 8 eligible auto tiers, or all explicit rules.
   * Tiers with no available key do not consume this budget.
   */
  maxRetries?: number;

  /**
   * Distinct keys to try per provider tier before cascading to the next tier.
   * Defaults to all available keys, bounded by `overallTimeout`.
   */
  keysPerTier?: number;

  /**
   * Strict routing rules array mapping specific providers to target models.
   * Mirrors the KeyKing Desktop App's priority fallback architecture.
   * If provided, the SDK strictly follows this chain instead of auto-mapping.
   */
  routingRules?: RoutingRule[];

  /**
   * Streams: max milliseconds to wait for the first byte from the provider (default: `timeout`).
   * Not a total-duration limit — a healthy stream can run as long as it needs.
   */
  timeoutMs?: number;

  /**
   * Streams: max milliseconds between chunks once the stream has started (default 30000).
   */
  idleTimeoutMs?: number;

  /**
   * Called exactly once per `create()` call — on success, failure, early stop or abort —
   * with the facts a metering layer needs. Errors thrown by the callback are swallowed.
   */
  onComplete?: (info: CompleteInfo) => void | Promise<void>;

  /**
   * Enable debug logging to stderr. Keys, the vault string and the password are never logged.
   */
  debug?: boolean;
}

/** Per-request options, passed as the second argument to `create()`. */
export interface RequestOptions {
  /** Abort to cancel the upstream request and end any stream. `onComplete` still fires. */
  signal?: AbortSignal;
  /** Called once for this call, in addition to any constructor-level `onComplete`. */
  onComplete?: (info: CompleteInfo) => void | Promise<void>;
  /** Override the time-to-first-byte timeout (streams) for this call. */
  timeoutMs?: number;
  /** Override the idle timeout between chunks (streams) for this call. */
  idleTimeoutMs?: number;
  /** Override the total timeout for a non-stream call. */
  timeout?: number;
}

export interface CompleteInfo {
  /** Provider that served the request; undefined if no route succeeded. */
  provider?: string;
  /** Model that served the request; undefined if no route succeeded. */
  model?: string;
  requested_model: string;
  usage?: CompletionUsage;
  /** True when no usage is available (provider sent none, or the stream stopped early). */
  usage_missing: boolean;
  attempts: RoutingAttempt[];
  fallback: boolean;
  latency_ms: number;
  ttfb_ms?: number;
  stream: boolean;
  /** True when the caller aborted or stopped reading before the provider finished. */
  aborted?: boolean;
  error?: { name: string; message: string; code: string; status?: number; retryable?: boolean };
}

// ─── Error Types ─────────────────────────────────────────────────────────────

export class KeyKingError extends Error {
  public readonly code: string;
  public readonly provider?: string;
  public readonly statusCode?: number;

  constructor(message: string, code: string, provider?: string, statusCode?: number) {
    super(message);
    this.name = "KeyKingError";
    this.code = code;
    this.provider = provider;
    this.statusCode = statusCode;
  }
}

export class VaultDecryptionError extends KeyKingError {
  constructor(message: string) {
    super(message, "VAULT_DECRYPTION_ERROR");
    this.name = "VaultDecryptionError";
  }
}

/** How an upstream attempt failed — drives circuit-breaker cooldown length. */
export type FailureKind = "auth" | "ratelimit" | "timeout" | "network" | "server" | "model" | "client";

/** Whether trying another route could help: 429, 5xx, network, timeout and 404-model — never 400/401/402/403. */
export function isRetryableFailure(kind: FailureKind | undefined, status?: number): boolean {
  switch (kind) {
    case "ratelimit":
    case "server":
    case "network":
    case "timeout":
      return true;
    case "model":
      return status === undefined || status === 404;
    case "auth":
    case "client":
      return false;
    default:
      return status === 429 || (status !== undefined && status >= 500);
  }
}

export class ProviderError extends KeyKingError {
  /** Classified failure kind, when known. */
  public readonly kind?: FailureKind;
  /** Milliseconds the provider asked us to wait (parsed from `Retry-After`), when present. */
  public readonly retryAfterMs?: number;
  /** Whether falling back to another route is allowed for this failure. */
  public readonly retryable: boolean;
  /** Routes tried so far, set by the router. */
  public attempts?: RoutingAttempt[];

  constructor(
    message: string,
    provider: string,
    statusCode?: number,
    opts?: { kind?: FailureKind; retryAfterMs?: number; retryable?: boolean }
  ) {
    super(message, "PROVIDER_ERROR", provider, statusCode);
    this.name = "ProviderError";
    this.kind = opts?.kind;
    this.retryAfterMs = opts?.retryAfterMs;
    this.retryable = opts?.retryable ?? isRetryableFailure(opts?.kind, statusCode);
  }
}

/** The caller's `signal` aborted the request. */
export class RequestAbortedError extends KeyKingError {
  constructor() {
    super("Request aborted by caller", "REQUEST_ABORTED");
    this.name = "AbortError";
  }
}

export class NoProviderError extends KeyKingError {
  constructor(model: string) {
    super(
      `No provider found for model "${model}". Check your vault contains a key for this model's provider.`,
      "NO_PROVIDER"
    );
    this.name = "NoProviderError";
  }
}

export class AllProvidersFailedError extends KeyKingError {
  public readonly errors: ProviderError[];
  /** Every route tried, in order — log this to see which providers were attempted. */
  public readonly attempts: RoutingAttempt[];

  constructor(model: string, errors: ProviderError[], attempts?: RoutingAttempt[]) {
    const summary = errors.map(e => `${e.provider}: ${e.message}`).join("; ");
    super(
      `All providers failed for model "${model}": ${summary}`,
      "ALL_PROVIDERS_FAILED"
    );
    this.name = "AllProvidersFailedError";
    this.errors = errors;
    this.attempts =
      attempts ??
      errors.map((e) => ({
        provider: e.provider ?? "unknown",
        model,
        ok: false,
        status: e.statusCode,
        statusCode: e.statusCode,
        error_code: e.kind,
        error: e.message,
      }));
  }
}
