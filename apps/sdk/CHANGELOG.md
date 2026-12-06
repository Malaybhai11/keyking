# Changelog

## 3.1.0

Routing-layer release for metered, multi-user gateways. All changes are additive to the public API
except where marked **Behaviour change**.

### Added
- **Streamed token usage.** `stream_options: { include_usage: true }` is sent on OpenAI-compatible streams
  (per-provider flag `streamUsageOption`; off for Mistral and Cohere). The stream ends with a chunk carrying
  `usage` (`choices: []`). Providers that report none get `_keyking.usage_missing = true` — no numbers are invented.
  Cache details are passed through as `usage.prompt_tokens_details.cached_tokens` (Anthropic
  `cache_read_input_tokens`; `cache_creation_input_tokens` as an extra field).
- **Real Anthropic streaming** with tool calls: SSE events are translated to `chat.completion.chunk`s incrementally
  (text, `tool_calls` with tool-only indexes, `finish_reason` mapping, usage). An in-stream `error` event throws a
  typed `ProviderError`.
- **`_keyking` routing facts** on every response and on the first and final stream chunks:
  `provider`, `model`, `requested_model`, `fallback`, `attempts[]` (`ok`, `status`, `error_code`), `latency_ms`,
  `ttfb_ms`, `usage_missing`, `dropped_params`. `_keyking_provider` and `latencyMs` are kept.
- **`onComplete(info)`** (constructor and per request): called exactly once per call — success, failure, early stop
  or abort.
- **`signal?: AbortSignal`** per request (`create(request, { signal })`): cancels the upstream `fetch`, cancels the
  body reader, ends the stream, and still fires `onComplete`. Breaking out of `for await` / calling `.return()`
  cleans up the same way (including before the first `next()`).
- **`timeoutMs`** (time to first byte) and **`idleTimeoutMs`** (max gap between chunks, default 30 s) for streams.
- `ProviderError.retryable`, `ProviderError.attempts`, `AllProvidersFailedError.attempts`, `RequestAbortedError`.
- Gemini OpenAI-compat tool-call normalisation (`index`, `id`, `type`; `stop` → `tool_calls`).
- Provider parameter handling: per-provider `dropParams`; OpenAI reasoning models (`max_completion_tokens`, no
  sampling params); Anthropic `temperature` clamp, `tool_choice: "none"`, `json_schema` `response_format`.
- Vitest suite (`npm test`) with mocked `fetch`; `npm run check` runs the 3.0.x check scripts.

### Changed
- **Behaviour change — failover rules.** Only retryable failures fall back: 429, 5xx, network, TTFB/idle timeout,
  and 404 (model not on this route). 400/401/403 now throw immediately instead of trying the next provider.
  Streams fall back only before the first chunk is yielded; afterwards failures throw.
- **Behaviour change — `timeout` on streams.** It no longer bounds a stream. Streams use `timeoutMs`
  (default: `timeout`) and `idleTimeoutMs`. Non-stream calls: `timeout` now also covers reading the body
  (previously the timer was cleared once headers arrived).
- **Behaviour change — Anthropic `prompt_tokens`** now includes cache-read and cache-creation tokens (OpenAI
  semantics). Without prompt caching the value is unchanged.
- **Behaviour change — stream `_keyking`** is now also on the final chunk (the 3.0.x check that later chunks omit
  it was updated accordingly).
- **Behaviour change — a `400` no longer trips the key's circuit breaker** (a caller's bad request must not sideline
  a shared key for 60 s).
- `create({ stream: true })` resolves after the first upstream chunk has arrived.
- Cohere now uses its documented OpenAI-compatibility endpoint (`/compatibility/v1/chat/completions`).
- Gemini no longer has `stream_options` stripped (its OpenAI-compat endpoint documents `include_usage`).

### Security
- Error messages, `debug` output and `onComplete` info are scrubbed of vault keys, the vault string, the password,
  `Bearer` tokens and key-shaped strings; upstream error bodies are truncated to 500 characters.
- A malformed vault entry no longer echoes the entry (which may contain a real key) in the error message.

### Notes
- The SDK targets the Node.js runtime. The vault uses Web Crypto (not `node:crypto`), but Edge is untested.
- Zero runtime dependencies (Vitest is a dev dependency).
