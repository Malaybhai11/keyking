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
} from "./types.js";

import {
  ProviderError,
  NoProviderError,
  AllProvidersFailedError,
} from "./types.js";

import {
  CircuitBreaker,
  QuotaMap,
  globalCircuitBreaker,
  globalQuotaMap,
  extractQuotaHeaders,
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
  },
  Anthropic: {
    baseUrl: "https://api.anthropic.com/v1/messages",
    openaiCompatible: false,
  },
  Gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    openaiCompatible: true,
  },
  Mistral: {
    baseUrl: "https://api.mistral.ai/v1/chat/completions",
    openaiCompatible: true,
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
    baseUrl: "https://api.cohere.ai/v1/chat/completions",
    openaiCompatible: true,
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
};

export function getProviderConfig(provider: Provider): ProviderConfig {
  if (DEFAULT_PROVIDER_CONFIGS[provider]) {
    return DEFAULT_PROVIDER_CONFIGS[provider];
  }

  // Look up in 255+ catalog by ID, alias, or case-insensitive name
  const lower = provider.toLowerCase();
  for (const [key, item] of Object.entries(catalogMap)) {
    if (
      key.toLowerCase() === lower ||
      item.id.toLowerCase() === lower ||
      item.alias.toLowerCase() === lower ||
      item.name.toLowerCase() === lower
    ) {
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
  }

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
];

export function resolveProvider(model: string): Provider | null {
  const lowerModel = model.toLowerCase();

  // 1. Check known prefix map
  for (const [prefix, provider] of KNOWN_MODEL_PREFIXES) {
    if (lowerModel.startsWith(prefix)) return provider;
  }

  // 2. Check 255+ catalog models
  for (const [providerKey, item] of Object.entries(catalogMap)) {
    if (item.models && item.models.some(m => m.id.toLowerCase() === lowerModel)) {
      return item.name || providerKey;
    }
  }

  // 3. Check provider alias prefix (e.g. "openrouter/anthropic/claude-3")
  if (lowerModel.includes("/")) {
    const prefix = lowerModel.split("/")[0];
    for (const [providerKey, item] of Object.entries(catalogMap)) {
      if (item.alias.toLowerCase() === prefix || item.id.toLowerCase() === prefix) {
        return item.name || providerKey;
      }
    }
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
  "claude-sonnet-4": "claude-3-7-sonnet-20250219",
  "claude-3-5-sonnet": "claude-3-5-sonnet-20241022",
};

function mapToAnthropicModel(model: string): string | null {
  const lowerModel = model.toLowerCase();
  if (ANTHROPIC_MODEL_MAP[lowerModel]) return ANTHROPIC_MODEL_MAP[lowerModel];
  if (lowerModel.startsWith("gpt-4")) return "claude-3-5-sonnet-20241022";
  return null;
}

// ─── Fallback Provider Order ─────────────────────────────────────────────────

function getFallbackProviders(primary: Provider): Provider[] {
  const defaults: Provider[] = [
    "OpenAI", "Groq", "Anthropic", "Gemini", "Mistral",
    "xAI", "DeepSeek", "OpenRouter", "Cohere", "Cerebras", "Sambanova",
    "Cloudflare", "Github", "Nvidia", "OpencodeZen", "Lumos", "TokenRouter",
    "Zai", "ModelScope", "SiliconFlow", "Requesty", "Chutes", "OllamaCloud"
  ];

  const fallbacks: Provider[] = [];
  if (primary === "OpenAI") {
    fallbacks.push("Groq", "OpenRouter");
  } else if (primary === "Groq") {
    fallbacks.push("OpenAI", "OpenRouter");
  } else {
    fallbacks.push("OpenRouter");
  }

  for (const p of defaults) {
    if (p !== primary && !fallbacks.includes(p)) fallbacks.push(p);
  }
  return fallbacks;
}

// ─── Anthropic Format Translation ────────────────────────────────────────────

function toAnthropicRequest(req: ChatCompletionRequest, isStream: boolean = false): AnthropicRequest & { stream?: boolean } {
  let systemPrompt: string | undefined;
  const messages: AnthropicMessage[] = [];

  for (const msg of req.messages) {
    if (msg.role === "system") {
      systemPrompt = (systemPrompt ? systemPrompt + "\n" : "") + (msg.content ?? "");
    } else if (msg.role === "developer") {
      messages.push({ role: "user", content: msg.content ?? "" });
    } else if (msg.role === "user" || msg.role === "assistant") {
      messages.push({ role: msg.role, content: msg.content ?? "" });
    }
  }

  let mappedModel = req.model;
  const anthropicMapped = mapToAnthropicModel(req.model);
  if (anthropicMapped) mappedModel = anthropicMapped;

  const anthropicReq: AnthropicRequest & { stream?: boolean } = {
    model: mappedModel,
    max_tokens: req.max_tokens ?? 4096,
    messages,
    stream: isStream,
  };

  if (systemPrompt) anthropicReq.system = systemPrompt;
  if (req.temperature !== undefined) anthropicReq.temperature = req.temperature;
  if (req.top_p !== undefined) anthropicReq.top_p = req.top_p;
  if (req.stop) anthropicReq.stop_sequences = Array.isArray(req.stop) ? req.stop : [req.stop];

  return anthropicReq;
}

function fromAnthropicResponse(resp: AnthropicResponse): ChatCompletionResponse {
  const text = resp.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  let finishReason: "stop" | "length" = "stop";
  if (resp.stop_reason === "max_tokens") finishReason = "length";

  return {
    id: resp.id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: resp.model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: text },
        finish_reason: finishReason,
      },
    ],
    usage: {
      prompt_tokens: resp.usage.input_tokens,
      completion_tokens: resp.usage.output_tokens,
      total_tokens: resp.usage.input_tokens + resp.usage.output_tokens,
    },
  };
}

// ─── Real Anthropic SSE Streaming Generator ──────────────────────────────────

async function* parseAnthropicSSE(
  response: Response,
  modelName: string
): AsyncGenerator<ChatCompletionChunk, void, unknown> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  const created = Math.floor(Date.now() / 1000);
  let messageId = `msg_${Date.now()}`;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const rawEvent = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);

        let eventType = "";
        let eventData = "";

        for (const line of rawEvent.split("\n")) {
          if (line.startsWith("event: ")) {
            eventType = line.slice(7).trim();
          } else if (line.startsWith("data: ")) {
            eventData = line.slice(6).trim();
          }
        }

        if (eventData) {
          try {
            const parsed = JSON.parse(eventData);
            if (eventType === "message_start" && parsed.message) {
              messageId = parsed.message.id || messageId;
            } else if (eventType === "content_block_delta" && parsed.delta) {
              if (parsed.delta.type === "text_delta" && parsed.delta.text) {
                yield {
                  id: messageId,
                  object: "chat.completion.chunk",
                  created,
                  model: modelName,
                  choices: [
                    {
                      index: 0,
                      delta: { role: "assistant", content: parsed.delta.text },
                      finish_reason: null,
                    },
                  ],
                };
              }
            } else if (eventType === "message_delta" && parsed.delta) {
              const stopReason = parsed.delta.stop_reason === "max_tokens" ? "length" : "stop";
              yield {
                id: messageId,
                object: "chat.completion.chunk",
                created,
                model: modelName,
                choices: [
                  {
                    index: 0,
                    delta: {},
                    finish_reason: stopReason,
                  },
                ],
              };
            }
          } catch {
            // Ignore incomplete JSON chunks silently
          }
        }

        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}

// ─── Request Execution ──────────────────────────────────────────────────────

export interface RouterConfig {
  timeout: number;
  overallTimeout?: number;
  maxRetries: number;
  debug: boolean;
  routingRules?: RoutingRule[];
  circuitBreaker?: CircuitBreaker;
  quotaMap?: QuotaMap;
}

async function sendToProvider(
  provider: Provider,
  apiKey: string,
  request: ChatCompletionRequest,
  model: string,
  opts: { timeout: number; debug: boolean; quotaMap: QuotaMap }
): Promise<ChatCompletionResponse | AsyncGenerator<ChatCompletionChunk, void, unknown>> {
  const config = getProviderConfig(provider);
  const isStream = request.stream === true;

  if (opts.debug) {
    console.error(`[keyking] → ${provider} (model: ${model}, stream: ${isStream}, timeout: ${opts.timeout}ms)`);
  }

  let response: Response | undefined;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), opts.timeout);

  try {
    const isAnthropicStyle = !config.openaiCompatible || provider === "Anthropic" || provider === "Lumos";

    if (isAnthropicStyle) {
      const anthropicReq = toAnthropicRequest({ ...request, model }, isStream);
      response = await fetch(config.baseUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": apiKey,
          Authorization: `Bearer ${apiKey}`,
          "anthropic-version": "2023-06-01",
          ...(config.headers || {}),
        },
        body: JSON.stringify(anthropicReq),
        signal: controller.signal,
      });
    } else {
      const GEMINI_UNSUPPORTED = new Set([
        "stream_options",
        "frequency_penalty",
        "presence_penalty",
        "store",
        "logprobs",
        "top_logprobs",
        "logit_bias",
        "n",
        "user",
        "parallel_tool_calls",
      ]);
      const rawBody: Record<string, unknown> = { ...request, model, stream: isStream };
      const body = provider === "Gemini"
        ? Object.fromEntries(Object.entries(rawBody).filter(([k, v]) => v !== undefined && !GEMINI_UNSUPPORTED.has(k)))
        : rawBody;

      const authHeaderName = config.authHeader || "Authorization";
      const authPrefix = config.authPrefix !== undefined ? config.authPrefix : "Bearer ";
      const authValue = authPrefix ? `${authPrefix}${apiKey}` : apiKey;

      response = await fetch(config.baseUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [authHeaderName]: authValue,
          "HTTP-Referer": "https://keyking.ledgion.in",
          "X-Title": "KeyKing",
          ...(config.headers || {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    }
  } catch (err) {
    clearTimeout(timeoutId);
    throw new ProviderError(
      `Request to ${provider} failed: ${err instanceof Error ? err.message : String(err)}`,
      provider
    );
  }

  clearTimeout(timeoutId);

  if (response) {
    extractQuotaHeaders(response, provider, apiKey, opts.quotaMap);
  }

  if (!response.ok) {
    const responseBody = await response.text().catch(() => "");
    throw new ProviderError(
      `${provider} returned ${response.status}: ${responseBody}`,
      provider,
      response.status
    );
  }

  const isAnthropicStyle = !config.openaiCompatible || provider === "Anthropic" || provider === "Lumos";

  if (isStream) {
    if (isAnthropicStyle) {
      return parseAnthropicSSE(response, model);
    }

    return (async function* () {
      if (!response!.body) return;
      const reader = response!.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let boundary = buffer.indexOf("\n\n");
          while (boundary !== -1) {
            const chunkText = buffer.slice(0, boundary).trim();
            buffer = buffer.slice(boundary + 2);

            if (chunkText.startsWith("data: ")) {
              const data = chunkText.slice(6);
              if (data === "[DONE]") return;
              try {
                yield JSON.parse(data) as ChatCompletionChunk;
              } catch {
                // Ignore incomplete JSON chunks silently
              }
            }
            boundary = buffer.indexOf("\n\n");
          }
        }
      } finally {
        reader.releaseLock();
      }
    })();
  }

  if (isAnthropicStyle) {
    const anthropicResp = (await response.json()) as AnthropicResponse;
    const result = fromAnthropicResponse(anthropicResp);
    result._keyking_provider = provider;
    return result;
  }

  const result = (await response.json()) as ChatCompletionResponse;
  result._keyking_provider = provider;
  return result;
}

// ─── Smart Router with Priority Ladder & Request-Level Deadline ──────────────

export async function routeRequest(
  request: ChatCompletionRequest,
  vaultEntries: VaultEntry[],
  config: RouterConfig
): Promise<ChatCompletionResponse | AsyncGenerator<ChatCompletionChunk, void, unknown>> {
  const originalModel = request.model;
  const circuitBreaker = config.circuitBreaker ?? globalCircuitBreaker;
  const quotaMap = config.quotaMap ?? globalQuotaMap;

  // Group stored keys by provider
  const providerKeys = new Map<string, string[]>();
  for (const entry of vaultEntries) {
    const pKey = entry.provider;
    if (!providerKeys.has(pKey)) providerKeys.set(pKey, []);
    providerKeys.get(pKey)!.push(entry.key);
  }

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

    const fallbacks = getFallbackProviders(primaryProvider);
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

  const overallTimeoutMs = config.overallTimeout ?? 120_000;
  const deadline = Date.now() + overallTimeoutMs;
  const maxProviderTiersToTry = config.routingRules && config.routingRules.length > 0
    ? priorityTiers.length
    : Math.min(priorityTiers.length, config.maxRetries || 3);

  const errors: ProviderError[] = [];
  let tiersAttempted = 0;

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
        keys = storedKeys;
        break;
      }
    }

    if (!keys || keys.length === 0) {
      // No keys for this provider in vault, skip to next tier without consuming tier retry budget
      continue;
    }

    tiersAttempted++;

    // Check circuit breaker and sort by quota
    let candidateKeys = keys.filter(k => circuitBreaker.isAvailable(k));
    if (candidateKeys.length === 0) {
      // If all keys are quarantined, allow attempting the least recently failed key
      candidateKeys = keys;
    }
    const sortedKeys = quotaMap.sortKeys(candidateKeys);

    // Try up to 2 distinct keys per provider before cascading to next tier
    const keysToTry = sortedKeys.slice(0, 2);

    for (const key of keysToTry) {
      const remainingTime = deadline - Date.now();
      if (remainingTime <= 0) {
        throw new AllProvidersFailedError(
          originalModel,
          [...errors, new ProviderError(`Request deadline of ${overallTimeoutMs}ms exceeded`, tier.provider)]
        );
      }

      const attemptTimeout = Math.min(config.timeout, remainingTime);

      try {
        const result = await sendToProvider(tier.provider, key, request, tier.model, {
          timeout: attemptTimeout,
          debug: config.debug,
          quotaMap,
        });
        circuitBreaker.recordSuccess(key);
        return result;
      } catch (err) {
        const providerError =
          err instanceof ProviderError
            ? err
            : new ProviderError(err instanceof Error ? err.message : String(err), tier.provider);

        errors.push(providerError);

        if (providerError.statusCode === 401) {
          circuitBreaker.recordFailure(key, true);
        } else {
          circuitBreaker.recordFailure(key, false);
        }

        if (config.debug) {
          console.error(`[keyking] ✗ ${tier.provider} failed (${providerError.statusCode ?? "network"}): ${providerError.message}`);
        }
      }
    }
  }

  if (errors.length === 0) {
    throw new NoProviderError(originalModel);
  }

  throw new AllProvidersFailedError(originalModel, errors);
}
