import { decryptVault } from "./vault.js";
import { routeRequest, resolveProvider, reportEarlyFailure } from "./router.js";
import type {
  KeyKingConfig,
  CompleteInfo,
  RequestOptions,
  RoutingRule,
  VaultEntry,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionChunk,
  Provider,
} from "./types.js";
import {
  KeyKingError,
  VaultDecryptionError,
  ProviderError,
  NoProviderError,
  AllProvidersFailedError,
} from "./types.js";

// ─── Re-exports ──────────────────────────────────────────────────────────────

export type {
  KeyKingConfig,
  VaultEntry,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatMessage,
  ChatCompletionChoice,
  ChatCompletionChunk,
  ChatCompletionChunkChoice,
  CompletionUsage,
  PromptTokensDetails,
  ChatCompletionChunkToolCall,
  CompleteInfo,
  RequestOptions,
  RoutingAttempt,
  KeyKingMeta,
  FailureKind,
  Tool,
  ToolCall,
  ResponseFormat,
  Provider,
} from "./types.js";

export {
  KeyKingError,
  VaultDecryptionError,
  ProviderError,
  RequestAbortedError,
  NoProviderError,
  AllProvidersFailedError,
} from "./types.js";

export { decryptVault } from "./vault.js";
export { resolveProvider } from "./router.js";

import { CircuitBreaker, QuotaMap } from "./quota.js";

// ─── Default Config ──────────────────────────────────────────────────────────

const DEFAULT_TIMEOUT = 60_000; // 60s per attempt timeout default
const DEFAULT_OVERALL_TIMEOUT = 120_000; // 2 minutes total cascade deadline
const DEFAULT_IDLE_TIMEOUT = 30_000; // max gap between stream chunks

// ─── Completions API ─────────────────────────────────────────────────────────

interface CompletionsOptions {
  getEntries: () => Promise<VaultEntry[]>;
  timeout: number;
  timeoutMs?: number;
  idleTimeoutMs: number;
  onComplete?: (info: CompleteInfo) => void | Promise<void>;
  /** Strings (vault string, password) that must never appear in errors or logs. */
  secrets: string[];
  overallTimeout: number;
  /** Explicit tier cap; `undefined` means auto (walk every tier that has a key). */
  maxRetries?: number;
  keysPerTier?: number;
  debug: boolean;
  circuitBreaker: CircuitBreaker;
  quotaMap: QuotaMap;
  routingRules?: RoutingRule[];
}

class Completions {
  private readonly opts: CompletionsOptions;

  constructor(opts: CompletionsOptions) {
    this.opts = opts;
  }

  private get debug() {
    return this.opts.debug;
  }

  /**
   * Create a chat completion. Uses the same interface as OpenAI's SDK.
   *
   * @example
   * ```ts
   * const response = await keyking.chat.completions.create({
   *   model: "gpt-4o",
   *   messages: [{ role: "user", content: "Hello!" }],
   * });
   * console.log(response.choices[0].message.content);
   * ```
   */
  async create(request: ChatCompletionRequest & { stream: true }, options?: RequestOptions): Promise<AsyncGenerator<ChatCompletionChunk, void, unknown>>;
  async create(request: ChatCompletionRequest & { stream?: false | undefined }, options?: RequestOptions): Promise<ChatCompletionResponse>;
  async create(request: ChatCompletionRequest, options: RequestOptions = {}): Promise<ChatCompletionResponse | AsyncGenerator<ChatCompletionChunk, void, unknown>> {
    let entries: VaultEntry[];
    try {
      entries = await this.opts.getEntries();
    } catch (err) {
      // onComplete fires exactly once per call, even when the vault can't be decrypted.
      reportEarlyFailure(err, request.model, request.stream === true, [this.opts.onComplete, options.onComplete], this.opts.secrets, this.debug);
      throw err;
    }

    if (this.debug) {
      const providers = [...new Set(entries.map((e: VaultEntry) => e.provider))];
      console.error(`[keyking] Vault loaded: ${entries.length} keys [${providers.join(", ")}]`);
      const primary = resolveProvider(request.model);
      console.error(`[keyking] Model "${request.model}" → primary: ${primary ?? "unknown"}`);
    }

    return routeRequest(request, entries, {
      timeout: this.opts.timeout,
      timeoutMs: this.opts.timeoutMs,
      idleTimeoutMs: this.opts.idleTimeoutMs,
      onComplete: this.opts.onComplete,
      secrets: this.opts.secrets,
      overallTimeout: this.opts.overallTimeout,
      maxRetries: this.opts.maxRetries ?? 0,
      keysPerTier: this.opts.keysPerTier,
      debug: this.opts.debug,
      routingRules: this.opts.routingRules,
      circuitBreaker: this.opts.circuitBreaker,
      quotaMap: this.opts.quotaMap,
    }, options);
  }
}

// ─── Chat Namespace ──────────────────────────────────────────────────────────

class Chat {
  public readonly completions: Completions;

  constructor(opts: CompletionsOptions) {
    this.completions = new Completions(opts);
  }
}

// ─── KeyKing Client ──────────────────────────────────────────────────────────

/**
 * The main KeyKing SDK client.
 *
 * @example
 * ```ts
 * import { KeyKing } from "keyking-sdk";
 *
 * const keyking = new KeyKing({
 *   vault: process.env.KEYKING_VAULT,
 *   password: process.env.KEYKING_PASSWORD,
 * });
 *
 * const response = await keyking.chat.completions.create({
 *   model: "gpt-4o",
 *   messages: [{ role: "user", content: "Hello!" }],
 * });
 * ```
 */
export class KeyKing {
  public readonly chat: Chat;

  private readonly vaultString: string;
  private readonly password: string;
  private readonly debug: boolean;
  private readonly circuitBreaker = new CircuitBreaker();
  private readonly quotaMap = new QuotaMap();

  /** Cached decrypted vault entries (lazy decryption). */
  private cachedEntries: Promise<VaultEntry[]> | null = null;

  constructor(config: KeyKingConfig = {}) {
    const vault = config.vault ?? process.env.KEYKING_VAULT;
    const password = config.password ?? process.env.KEYKING_PASSWORD;

    if (!vault) {
      throw new KeyKingError(
        "No vault provided. Pass `vault` in config or set the KEYKING_VAULT environment variable.",
        "MISSING_VAULT"
      );
    }
    if (!password) {
      throw new KeyKingError(
        "No password provided. Pass `password` in config or set the KEYKING_PASSWORD environment variable.",
        "MISSING_PASSWORD"
      );
    }

    this.vaultString = vault;
    this.password = password;
    this.debug = config.debug ?? false;

    // Bind the lazy getter so vault is decrypted on first use, not at construction
    this.chat = new Chat({
      getEntries: () => this.getEntries(),
      timeout: config.timeout ?? DEFAULT_TIMEOUT,
      timeoutMs: config.timeoutMs,
      idleTimeoutMs: config.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT,
      onComplete: config.onComplete,
      secrets: [vault, password],
      overallTimeout: config.overallTimeout ?? DEFAULT_OVERALL_TIMEOUT,
      // Left undefined → auto mode (walk every tier with a key). An explicit
      // number hard-caps the cascade.
      maxRetries: config.maxRetries,
      keysPerTier: config.keysPerTier,
      debug: this.debug,
      circuitBreaker: this.circuitBreaker,
      quotaMap: this.quotaMap,
      routingRules: config.routingRules,
    });
  }

  /**
   * Get decrypted vault entries, decrypting on first access.
   * Results are cached for subsequent calls.
   */
  private async getEntries(): Promise<VaultEntry[]> {
    if (this.cachedEntries === null) {
      if (this.debug) {
        console.error("[keyking] Decrypting vault...");
      }
      const pending = decryptVault(this.vaultString, this.password).then((entries) => {
        if (this.debug) {
          console.error(`[keyking] Vault decrypted: ${entries.length} entries`);
        }
        return entries;
      });
      // Cache the promise so concurrent callers share one decryption, but if it
      // rejects, clear the cache so a later call can retry instead of being
      // permanently poisoned by one transient failure.
      pending.catch(() => {
        if (this.cachedEntries === pending) this.cachedEntries = null;
      });
      this.cachedEntries = pending;
    }
    return this.cachedEntries;
  }

  /**
   * Get the list of providers available in the vault.
   */
  async getProviders(): Promise<Provider[]> {
    const entries = await this.getEntries();
    const providers = new Map<string, Provider>();
    for (const { provider } of entries) {
      const lookup = provider.toLowerCase();
      if (!providers.has(lookup)) providers.set(lookup, provider);
    }
    return [...providers.values()];
  }

  /**
   * Check if the vault contains a key for the given provider.
   */
  async hasProvider(provider: Provider): Promise<boolean> {
    const entries = await this.getEntries();
    const lookup = provider.toLowerCase();
    return entries.some((e) => e.provider.toLowerCase() === lookup);
  }

  /**
   * Resolve which provider will handle a given model.
   * Returns null if the model is not recognized.
   */
  resolveModel(model: string): Provider | null {
    return resolveProvider(model);
  }
}

// ─── Default Export ──────────────────────────────────────────────────────────

export default KeyKing;
