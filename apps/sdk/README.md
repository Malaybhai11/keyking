# 🔐 keyking-sdk

**Zero-Trust Serverless SDK for KeyKing** — Route LLM API calls with automatic failover, no proxy needed.

Use your encrypted KeyKing vault in Node.js serverless environments like Vercel Node functions and AWS Lambda. Edge runtimes require separate compatibility testing. No sidecar, no proxy server, no plaintext keys in your codebase.

---

## Features

- 🔒 **Zero-trust encryption** — Your API keys are AES-256-GCM encrypted. Decrypted only in memory at runtime.
- 🔄 **Smart fallback routing** — Automatic failover on 429 / 5xx / timeout / network errors. Auto mode tries up to eight eligible provider tiers by default.
- ⏳ **`Retry-After`-aware backoff** — a rate-limited key cools for at least as long as a positive `Retry-After` requests. Local backoff uses jitter when the header is absent.
- 🎯 **Per-model lockout** — a 404 / "unknown model" locks just that `(key, model)` pair; the key keeps serving every other model.
- 🧭 **Structured routing facts** — every response (and the first and final stream chunks) carries `_keyking`: `{ provider, model, requested_model, fallback, attempts[], latency_ms, ttfb_ms }` — routing evidence for a metering layer, not a provider billing statement.
- 📊 **Stream usage reporting** — where supported, usage is requested by default (`stream_options.include_usage`) and delivered on the final chunk; if a provider still sends none, `usage_missing: true` is set instead of inventing numbers.
- 🛑 **Cancellable** — pass an `AbortSignal` to cancel the client request. Actual billing depends on the provider.
- 🤖 **255+ providers** — OpenAI, Anthropic, Groq, Gemini, Mistral, xAI, DeepSeek, OpenRouter, Cohere and the full KeyKing catalog, with real OpenAI ⇆ Anthropic request/response/stream translation (tools included).
- 📦 **Zero runtime dependencies** — Only Web Crypto (`globalThis.crypto.subtle`) and native `fetch`. Built and tested for the **Node.js runtime** (Vercel Node functions, AWS Lambda, plain Node) with no server process — see [Requirements](#requirements).
- ⚡ **OpenAI-compatible API** — Drop-in interface: `keyking.chat.completions.create()`.
- 🦥 **Lazy decryption** — Vault is decrypted on first API call, not at import time; a failed decrypt doesn't poison the cache.

---

## Quick Start

### 1. Install

```bash
npm install keyking-sdk
```

### 2. Export your vault from the KeyKing desktop app

In the KeyKing desktop app, go to **Settings → Export Vault** to get your encrypted vault string. It looks like:

```
KK_VAULT_eyJhbGciOiJIUzI1NiIs...
```

### 3. Set environment variables

```bash
# .env (or your hosting provider's secrets manager)
KEYKING_VAULT="KK_VAULT_eyJhbGciOiJIUzI1NiIs..."
KEYKING_PASSWORD="your-vault-password"
```

### 4. Use it

```typescript
import { KeyKing } from "keyking-sdk";

const keyking = new KeyKing();
// Reads KEYKING_VAULT and KEYKING_PASSWORD from environment

const response = await keyking.chat.completions.create({
  model: "gpt-4o",
  messages: [{ role: "user", content: "Explain quantum computing in one sentence." }],
});

console.log(response.choices[0].message.content);
```

---

## How It Works

```
┌──────────────────┐
│  Your App Code   │
│                  │
│  keyking.chat.   │
│  completions.    │
│  create(...)     │
└────────┬─────────┘
         │
         ▼
┌──────────────────┐     ┌──────────────────┐
│   KeyKing SDK    │     │  Encrypted Vault  │
│                  │◄────│  (env variable)   │
│  1. Decrypt vault│     └──────────────────┘
│  2. Route model  │
│  3. Try primary  │
│  4. Fallback     │
└────────┬─────────┘
         │
    ┌────┴────┐
    ▼         ▼
┌────────┐ ┌────────┐
│ OpenAI │ │  Groq  │  (fallback)
└────────┘ └────────┘
```

1. **Decrypt** — On first call, the SDK decrypts your vault using PBKDF2 + AES-256-GCM (same algorithm as the Rust desktop app).
2. **Route** — The model name determines which provider to use (e.g., `gpt-4o` → OpenAI, `claude-3-opus` → Anthropic).
3. **Fallback** — On a retryable error, try the next eligible key for the same route before moving on to another configured provider/model.

---

## API Reference

### `new KeyKing(config?)`

| Option       | Type      | Default                      | Description                          |
|-------------|-----------|------------------------------|--------------------------------------|
| `vault`        | `string`        | `process.env.KEYKING_VAULT`  | Encrypted vault string               |
| `password`     | `string`        | `process.env.KEYKING_PASSWORD` | Vault decryption password          |
| `timeout`      | `number`        | `60000`                      | Non-stream calls: per-attempt total timeout in ms (headers **and** body). Streams: default for `timeoutMs`. |
| `timeoutMs`    | `number`        | `timeout`                    | Streams: max wait for the **first byte**. Not a total-duration limit — a healthy stream can run as long as it needs. |
| `idleTimeoutMs`| `number`        | `30000`                      | Streams: max gap between chunks once the stream has started. A stall aborts the upstream request and throws a retryable `ProviderError` (`kind: "timeout"`). |
| `onComplete`   | `(info) => void`| `undefined`                  | Called exactly once per `create()` call — success, failure, early stop or abort. See [Metering](#metering-usage-routing-facts-and-onComplete). |
| `overallTimeout` | `number`      | `120000`                     | Deadline across routing attempts in ms. Streams: through the first deliverable chunk, not the rest of a healthy stream. |
| `maxRetries`   | `number`        | _auto_                       | Positive integer limiting eligible tiers in **both** modes. Unset or 0: up to 8 auto tiers, or all explicit rules. No available keys = no tier charged. |
| `keysPerTier`  | `number`        | _all available_              | Distinct keys to try per provider before cascading, bounded by `overallTimeout`. Set an explicit number to cap attempts. |
| `routingRules` | `RoutingRule[]` | `undefined`                  | Array of `{ provider, model }` pairs for strict, ordered fallback routing. If provided, disables default auto-mapping fallback behavior. |
| `debug`        | `boolean`       | `false`                      | Log routing decisions to stderr      |

### Example: Strict Priority Routing (The Moat)

```typescript
const keyking = new KeyKing({
  routingRules: [
    { provider: "Groq",      model: "llama-3.3-70b-versatile" },
    { provider: "Anthropic", model: "claude-3-5-sonnet-20241022" },
    { provider: "OpenAI",    model: "gpt-4o" }
  ]
});
```

### `keyking.chat.completions.create(request, options?)`

Accepts the same parameters as [OpenAI's Chat Completions API](https://platform.openai.com/docs/api-reference/chat/create):

```typescript
interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  stop?: string | string[];
  tools?: Tool[];
  tool_choice?: "none" | "auto" | "required";
  response_format?: { type: "text" | "json_object" } | { type: "json_schema"; json_schema: { name: string; schema?: object } };
  // ... and more
}

interface RequestOptions {
  signal?: AbortSignal;        // abort → upstream cancelled, stream ends, onComplete still fires
  onComplete?: (info) => void; // in addition to the constructor-level onComplete
  timeoutMs?: number;          // per-call override (streams: time to first byte)
  idleTimeoutMs?: number;      // per-call override (streams: gap between chunks)
  timeout?: number;            // per-call override (non-stream total)
}
```

Returns a `ChatCompletionResponse` (or an `AsyncGenerator` of chunks when `stream: true`). Both carry structured routing metadata:

```typescript
response._keyking_provider   // "Groq" — the provider that served the request (kept for compatibility)
response._keyking            // see below
```

```typescript
_keyking: {
  provider: string;          // provider that actually served the request
  model: string;             // model that actually served it (what you should price)
  requested_model: string;   // what the caller asked for
  fallback: boolean;         // true if the serving provider/model differs from the first route tried
  attempts: Array<{ provider; model; ok; http_requests?; status?; error_code?; error? }>;
  latency_ms: number;        // total; streams also get ttfb_ms
  ttfb_ms?: number;          // routing start to first chunk, including previous attempts and response headers
  usage_missing?: boolean;   // provider reported no usage — `usage` is left undefined, never invented
  dropped_params?: string[]; // request fields this route can't take, removed instead of causing a 400
}
```

- **Non-stream**: attached to the response.
- **Stream**: every chunk's `model` is the model actually used. `_keyking` is on the **first** chunk (partial: latency so far) and on the **final** chunk, which also carries `usage` (`choices: []`).
- `attempts` lists every route tried in order, so you can log exactly why the cascade landed where it did. `error_code` is one of `ratelimit`, `server`, `timeout`, `network`, `auth`, `model`, `client`, `aborted`.
- `attempts[].http_requests` counts calls to `fetch` for that key. A stream-options compatibility retry can make two calls on one key; neither the tier limit nor the key limit is a hard limit on HTTP requests. A fetch call is not proof of a charge.
- A stream's first receipt is provisional. If that answer breaks, the thrown `ProviderError` and `onComplete` show the interrupted attempt as failed. The SDK never retries after it has started serving a stream.
- `create({ stream: true })` resolves once the **first chunk** has arrived from the provider (that is what makes failover before the first chunk possible).

### Metering: usage, routing facts and `onComplete`

The SDK is a stateless router: it does no billing. It reports facts so *you* can meter.

```typescript
// app/api/chat/route.ts  — Node.js runtime
export const runtime = "nodejs";

const keyking = new KeyKing({
  onComplete: (info) => {
    // exactly once per call: success, failure, early stop or abort
    // info: { provider, model, requested_model, usage, usage_missing, attempts, fallback,
    //         latency_ms, ttfb_ms, stream, aborted?, error? }
    void settleCredits(info);   // keep it quick — it runs inline. Use waitUntil() for slow work.
  },
});

export async function POST(req: Request) {
  const body = await req.json();
  const stream = await keyking.chat.completions.create(
    { ...body, stream: true },
    { signal: req.signal }      // client disconnects → upstream request is cancelled
  );

  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      async pull(controller) {
        const { value, done } = await stream.next();
        if (done) return controller.close();
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`));
      },
      cancel: () => stream.return(undefined), // consumer went away → cleans up + fires onComplete
    }),
    { headers: { "content-type": "text/event-stream" } }
  );
}
```

**Usage.** `usage` is `{ prompt_tokens, completion_tokens, total_tokens, prompt_tokens_details? }`. Cached input is reported as `prompt_tokens_details.cached_tokens`; for Anthropic, cache writes appear as `prompt_tokens_details.cache_creation_input_tokens`. In every case `prompt_tokens` **includes** cached and cache-written tokens (OpenAI semantics — Anthropic's own `input_tokens` excludes them, so the SDK adds them back). Uncached input = `prompt_tokens − cached_tokens − (cache_creation_input_tokens ?? 0)`.
If the provider reports no usage, `usage` is `undefined` and `usage_missing` is `true` — fall back to your own estimate. If the caller stops reading a stream early or aborts, usage is usually unknown too (`usage_missing: true`, `aborted: true`): bill from your own count of what you streamed.

**Streamed usage per provider.** The SDK sends `stream_options: { include_usage: true }` unless you set it yourself. It is controlled by the per-provider `streamUsageOption` flag in the provider config:

| Provider | Sent? | Basis |
|---|---|---|
| OpenAI, DeepSeek, Gemini (OpenAI-compat) | yes | documented |
| OpenRouter | yes (ignored) | usage is always included in the last chunk |
| Groq, xAI | yes | not confirmed in the docs we could reach; if a provider answers 400/422 mentioning `stream_options`, the SDK retries that same route once without it and remembers (not a fallback, not an attempt) |
| Mistral, Cohere | **no** | option not documented; Mistral validates fields strictly |
| other catalog providers | yes | same retry-without safety net |

Groq's `x_groq.usage` is honoured when top-level usage is absent.

**Provider quirks handled for you.** Anthropic is streamed for real (SSE → chunks, incremental text *and* tool calls). Gemini's OpenAI-compat tool-call deltas (no `index`/`id`/`type`, whole call per chunk, `finish_reason: "stop"`) are normalised to the OpenAI shape. Unsupported parameters are dropped rather than sent (Cohere's documented list, Gemini's, Groq's, OpenAI reasoning models' `temperature`/`top_p`; `max_tokens` → `max_completion_tokens` for `o*`/`gpt-5*`; Anthropic temperature clamped to ≤ 1 and never sent with `top_p`) and named in `_keyking.dropped_params`.

### Utility Methods

```typescript
// Get available providers from vault
await keyking.getProviders(); // ["OpenAI", "Groq", "Anthropic"]

// Check if a provider is available
await keyking.hasProvider("OpenAI"); // true; case-insensitive, not a live quota check

// Resolve which provider handles a model
keyking.resolveModel("gpt-4o"); // "OpenAI"
keyking.resolveModel("claude-3-opus"); // "Anthropic"
```

### Standalone Utilities

```typescript
import { decryptVault, resolveProvider } from "keyking-sdk";

// Decrypt vault manually
const entries = await decryptVault(vaultString, password);
// [{ provider: "OpenAI", key: "sk-..." }, ...]

// Resolve model → provider
resolveProvider("gpt-4o"); // "OpenAI"
```

---

## Supported Providers & Models

| Provider    | Model Prefixes                    | Endpoint                          |
|------------|----------------------------------|-----------------------------------|
| OpenAI     | `gpt-*`, `o1*`, `o3*`, `davinci*` | `api.openai.com`                 |
| Groq       | `llama*`, `groq*`, `mixtral*`, `gemma*` | `api.groq.com`              |
| Anthropic  | `claude*`                         | `api.anthropic.com`               |
| Gemini     | `gemini*`                         | `generativelanguage.googleapis.com` |
| Mistral    | `mistral*`, `codestral*`          | `api.mistral.ai`                  |
| xAI        | `grok*`                           | `api.x.ai`                        |
| DeepSeek   | `deepseek*`                       | `api.deepseek.com`                |
| OpenRouter | *(fallback only)*                 | `openrouter.ai`                   |
| Cohere     | `command*`, `cohere*`             | `api.cohere.ai`                   |
| Inception  | `mercury*`, `inception*`          | `api.inceptionlabs.ai`            |

---

## Fallback Behavior

**Multiple keys for one provider:** put every credential in your vault with the same provider name. On a retryable failure such as `429` (rate limit or exhausted quota), the SDK tries the other available keys for that provider and model before changing providers. By default it tries all available distinct keys, within `overallTimeout`; `keysPerTier` can cap this. Cooling and model-locked keys are skipped, even when every key is cooling. The first request after a key's cooldown probes it; concurrent requests skip that key until the probe resolves. `_keyking.attempts` records key attempts without exposing credentials; `_keyking.fallback` remains `false` when the provider and model stay the same.

Starting with **3.1.1**, no `keysPerTier` configuration is needed. For example, to limit routing to a single Inception model but still use the entire eligible pool:

```typescript
const keyking = new KeyKing({
  vault: process.env.KEYKING_VAULT,
  password: process.env.KEYKING_PASSWORD,
  routingRules: [{ provider: "Inception", model: "mercury-2" }], // use a model your account supports
  maxRetries: 1, // one tier, not one key
});
```

With 20 eligible Inception credentials, 19 consecutive `429` responses and then success produce 20 attempts, `fallback: false`, and one answer, provided the deadline permits it. More capacity is available only when those credentials have independent provider quota allocations; multiple keys sharing a billing account or quota pool do not create extra quota. This is sequential failover, and streaming can switch keys only before the first chunk is delivered.

**Only retryable failures cascade**: `429`, `5xx`, network errors, time-to-first-byte / idle timeouts, and `404` (model not on this route). `400`, `401`, `402` (payment required) and `403` do **not** automatically fall back. The vault does not identify billing boundaries. The SDK cannot infer that another credential belongs to a separately authorized account. They throw a `ProviderError` (`retryable: false`, `statusCode`, `attempts`) immediately. When every retryable route is exhausted (or `overallTimeout` passes) the SDK throws `AllProvidersFailedError` with the full `attempts` list.

If all matching keys are temporarily unavailable before dispatch, `AllProvidersFailedError.attempts` is empty. Inspect `error.errors[0]?.retryAfterMs` for a known wait; an in-flight probe has no fixed end time. An absent matching provider still gives `NoProviderError`. Reuse the same `KeyKing` client to retain this state. Separate processes and serverless isolates do not share cooldowns.

**Streams: failover is allowed only before the first chunk is yielded to the caller.** A `429`, 5xx, network error, or stall before that moment moves on to the next route. After the first chunk, a failure **throws** (`ProviderError`, e.g. `kind: "timeout"` for an idle stall) — the SDK never silently switches provider mid-answer, because that would corrupt both the text and the billing. What differs per failure is how the **key** that just failed is treated afterwards:

| Failure | Key cooldown | Model mapping |
|---|---|---|
| `429` with `Retry-After` | at least the positive provider delay, even beyond 5 min | — |
| `429` without a header | 30s → doubles per repeat, capped 5 min | — |
| `5xx` | 30s → doubles, capped 5 min | — |
| timeout / network | ~5s → doubles, capped 60s | — |
| `401` / `403` | 5 min (request is **not** retried elsewhere) | — |
| `404` / "unknown model" | key untouched — only the `(key, model)` pair locks for 5 min | — |
| `402` (payment required) | no automatic retry; check the billing account | — |
| `400` (bad request shape) | none — a caller's bad request must not sideline a shared key; **no fallback** | — |

- **OpenAI → Groq**: `gpt-4o` → `llama-3.3-70b-versatile` (and similar) automatically
- **Any → OpenRouter / other**: the original model name is forwarded
- In **auto mode** the cascade order is: your requested model's provider → the providers you hold
  keys for (curated order) → the rest of the catalog order.

---

## Error Handling

```typescript
import { KeyKing, KeyKingError, ProviderError, RequestAbortedError, AllProvidersFailedError } from "keyking-sdk";

try {
  const response = await keyking.chat.completions.create({
    model: "gpt-4o",
    messages: [{ role: "user", content: "Hello" }],
  });
} catch (err) {
  if (err instanceof AllProvidersFailedError) {
    console.error("All providers failed:", err.attempts); // every route tried, in order
  } else if (err instanceof ProviderError) {
    // err.provider, err.statusCode, err.retryable, err.attempts
  } else if (err instanceof RequestAbortedError) {
    // your AbortSignal fired before a stream started (mid-stream aborts just end the stream)
  } else if (err instanceof KeyKingError) {
    console.error(`KeyKing error [${err.code}]:`, err.message);
  }
}
```

---

## Framework Examples

### Next.js API Route

```typescript
// app/api/chat/route.ts
import { KeyKing } from "keyking-sdk";

const keyking = new KeyKing(); // reads from env

export async function POST(req: Request) {
  const { message } = await req.json();

  const response = await keyking.chat.completions.create({
    model: "gpt-4o",
    messages: [{ role: "user", content: message }],
  });

  return Response.json({
    reply: response.choices[0].message.content,
    provider: response._keyking_provider,
  });
}
```

### Vercel AI SDK

```typescript
import { KeyKing } from "keyking-sdk";

const keyking = new KeyKing();

// Use in any serverless function
export default async function handler(req, res) {
  const completion = await keyking.chat.completions.create({
    model: "claude-3-opus-20240229",
    messages: req.body.messages,
    max_tokens: 1024,
  });

  res.json(completion);
}
```

---

## Security

- **No plaintext keys** — API keys are encrypted with AES-256-GCM and never stored in plaintext.
- **Memory-only decryption** — Keys exist in memory only during the function execution.
- **No network exposure** — The SDK calls providers directly; no intermediate proxy to compromise.
- **PBKDF2 key derivation** — 100,000 iterations with SHA-256 makes brute-force impractical.
- **Nothing secret in errors, logs or callbacks** — provider error bodies are truncated and scrubbed of every vault key, the vault string, the password, `Bearer …` tokens and key-shaped strings before they reach `ProviderError` messages, `debug` output or `onComplete`.

---

## Requirements

- **Node.js runtime.** Built and tested for Node (Vercel: `export const runtime = "nodejs"`). Do not rely on the Edge runtime: it is untested, and 3.1.0 adds streaming/cancellation code paths that have only been exercised on Node. (The vault is decrypted with Web Crypto, `globalThis.crypto.subtle`, not `node:crypto`; it needs a Node version where that global exists — Node 20+ recommended.)
- Native `fetch`, `ReadableStream`, `AbortController` (Node 18+ has them)
- A KeyKing vault exported from the [KeyKing desktop app](https://github.com/Malaybhai11/keyking)

---

## License

MIT © [Malaybhai11](https://github.com/Malaybhai11)
