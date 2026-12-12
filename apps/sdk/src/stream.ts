import type {
  ChatCompletionChunk,
  ChatCompletionChunkToolCall,
  CompletionUsage,
  KeyKingMeta,
  Provider,
} from "./types.js";
import { ProviderError, RequestAbortedError } from "./types.js";
import { classifyHttpFailure, errorStatus } from "./failure.js";

// ─── Per-attempt abort control ───────────────────────────────────────────────

export type AbortReason = "caller" | "ttfb" | "idle" | "timeout" | "deadline" | "cleanup";

/** Internal marker thrown by guarded reads when the attempt's signal fired. */
class AttemptAborted extends Error {
  constructor() {
    super("attempt aborted");
    this.name = "AttemptAborted";
  }
}

/**
 * One upstream attempt's lifecycle: an AbortController wired to the caller's
 * signal, plus the timers that can abort it. `reason` records who aborted first,
 * so a caller abort, a TTFB timeout and an idle stall can be told apart.
 */
export class AttemptControl {
  readonly controller = new AbortController();
  httpRequests = 0;
  reason?: AbortReason;
  private clears = new Set<() => void>();
  private detach?: () => void;

  constructor(callerSignal?: AbortSignal) {
    if (callerSignal) {
      if (callerSignal.aborted) {
        this.abort("caller");
      } else {
        const onAbort = () => this.abort("caller");
        callerSignal.addEventListener("abort", onAbort, { once: true });
        this.detach = () => callerSignal.removeEventListener("abort", onAbort);
      }
    }
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  abort(reason: AbortReason): void {
    if (!this.reason) this.reason = reason;
    if (!this.controller.signal.aborted) this.controller.abort();
  }

  /** Abort with `reason` after `ms`. Returns a function that cancels the timer. */
  startTimer(ms: number, reason: AbortReason): () => void {
    if (!(ms > 0) || !Number.isFinite(ms)) return () => {};
    const t = setTimeout(() => this.abort(reason), ms);
    const clear = () => {
      clearTimeout(t);
      this.clears.delete(clear);
    };
    this.clears.add(clear);
    return clear;
  }

  dispose(): void {
    for (const c of [...this.clears]) c();
    this.detach?.();
    this.detach = undefined;
  }
}

/**
 * `reader.read()` that also rejects when the attempt aborts (a mocked or stalled
 * body doesn't necessarily honour the fetch signal) and can carry its own idle timer.
 */
export function guardedRead(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  attempt: AttemptControl,
  idleMs?: number
): Promise<ReadableStreamReadResult<Uint8Array>> {
  return new Promise((resolve, reject) => {
    if (attempt.signal.aborted) return reject(new AttemptAborted());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      attempt.signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new AttemptAborted());
    };
    attempt.signal.addEventListener("abort", onAbort, { once: true });
    if (idleMs && idleMs > 0) timer = setTimeout(() => attempt.abort("idle"), idleMs);
    reader.read().then(
      (r) => {
        cleanup();
        resolve(r);
      },
      (e) => {
        cleanup();
        reject(e);
      }
    );
  });
}

/** Turn anything thrown while talking to an upstream into a typed error. */
export function mapUpstreamFailure(
  err: unknown,
  attempt: AttemptControl,
  provider: string,
  limits: { timeoutMs?: number; idleTimeoutMs?: number },
  redact: (s: string) => string
): ProviderError | RequestAbortedError {
  if (err instanceof ProviderError || err instanceof RequestAbortedError) return err;
  if (attempt.reason === "caller") return new RequestAbortedError();
  if (attempt.reason === "deadline") {
    return new ProviderError("Request deadline exceeded before the first stream chunk", provider, undefined, { kind: "timeout" });
  }
  if (attempt.reason === "ttfb" || attempt.reason === "timeout") {
    return new ProviderError(
      `Request to ${provider} timed out${limits.timeoutMs ? ` after ${limits.timeoutMs}ms` : ""}`,
      provider,
      undefined,
      { kind: "timeout" }
    );
  }
  if (attempt.reason === "idle") {
    return new ProviderError(
      `Stream from ${provider} stalled: no data for ${limits.idleTimeoutMs ?? "?"}ms`,
      provider,
      undefined,
      { kind: "timeout" }
    );
  }
  const msg = err instanceof Error ? err.message : String(err);
  return new ProviderError(`Request to ${provider} failed: ${redact(msg)}`, provider, undefined, { kind: "network" });
}

// ─── SSE parsing ─────────────────────────────────────────────────────────────

export interface SSEEvent {
  event: string;
  data: string;
}

/** Incremental Server-Sent-Events reader over a fetch body. Handles CRLF, comments and multi-line data. */
export class SSEReader {
  private buf = "";
  private carryCR = false;
  private decoder = new TextDecoder("utf-8");
  private eof = false;
  private flushed = false;
  private firstRead = true;

  constructor(
    private readonly reader: ReadableStreamDefaultReader<Uint8Array>,
    private readonly attempt: AttemptControl,
    private readonly idleMs?: number,
    private readonly onFirstRead?: () => void
  ) {}

  async next(): Promise<SSEEvent | null> {
    for (;;) {
      const ev = this.takeEvent();
      if (ev) return ev;
      if (this.eof) return null;

      // The first read is bounded by the time-to-first-byte timer; later reads by the idle timer.
      const { done, value } = await guardedRead(this.reader, this.attempt, this.firstRead ? undefined : this.idleMs);
      if (this.firstRead) {
        this.firstRead = false;
        this.onFirstRead?.();
      }
      if (done) {
        this.eof = true;
        this.append(this.decoder.decode(), true);
        if (!this.flushed && this.buf.trim()) {
          this.flushed = true;
          this.buf += "\n\n"; // unterminated final event
        }
        continue;
      }
      this.append(this.decoder.decode(value, { stream: true }), false);
    }
  }

  private append(text: string, final: boolean): void {
    let t = (this.carryCR ? "\r" : "") + text;
    this.carryCR = false;
    if (!final && t.endsWith("\r")) {
      this.carryCR = true; // might be the first half of a CRLF split across chunks
      t = t.slice(0, -1);
    }
    this.buf += t.replace(/\r\n?/g, "\n");
  }

  private takeEvent(): SSEEvent | null {
    for (;;) {
      const idx = this.buf.indexOf("\n\n");
      if (idx === -1) return null;
      const block = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + 2);

      // A gateway can return a plain JSON error instead of an SSE envelope.
      // Preserve its classification rather than reporting an empty stream.
      if (block.trimStart().startsWith("{")) {
        try {
          if (JSON.parse(block)?.error) return { event: "error", data: block };
        } catch { /* non-SSE chatter */ }
      }
      let event = "";
      const data: string[] = [];
      for (const line of block.split("\n")) {
        if (!line || line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        let val = colon === -1 ? "" : line.slice(colon + 1);
        if (val.startsWith(" ")) val = val.slice(1);
        if (field === "event") event = val;
        else if (field === "data") data.push(val);
      }
      if (!event && data.length === 0) continue; // comment / heartbeat block
      return { event, data: data.join("\n") };
    }
  }
}

// ─── Chunk sources ───────────────────────────────────────────────────────────

/** A pull-based stream of OpenAI-shaped chunks from one upstream. */
export interface ChunkSource {
  /** Next chunk, or null when the upstream is finished. */
  next(): Promise<ChatCompletionChunk | null>;
  /** Cancel the upstream body and abort the request. Safe to call repeatedly. */
  close(): Promise<void>;
}

abstract class BaseSource implements ChunkSource {
  private closed = false;
  constructor(
    protected readonly sse: SSEReader,
    protected readonly reader: ReadableStreamDefaultReader<Uint8Array>,
    protected readonly attempt: AttemptControl
  ) {}
  abstract next(): Promise<ChatCompletionChunk | null>;

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    // reader.cancel() (not just releaseLock) is what actually tells the upstream to stop sending.
    this.reader.cancel().catch(() => {});
    this.attempt.abort("cleanup");
  }
}

/** Provider-specific behaviour of the OpenAI-compatible stream normaliser. */
export interface OpenAISourceOptions {
  provider: Provider;
  /** Model actually sent upstream; stamped on every chunk. */
  model: string;
  /** Gemini reports `stop` for tool-call turns; OpenAI clients expect `tool_calls`. */
  toolCallFinishFix?: boolean;
  redact: (s: string) => string;
}

export class OpenAIChunkSource extends BaseSource {
  private done = false;
  private nextToolIndex = 0;
  private started = new Set<number>();
  private ids = new Map<number, string>();
  private sawToolCalls = false;

  constructor(
    sse: SSEReader,
    reader: ReadableStreamDefaultReader<Uint8Array>,
    attempt: AttemptControl,
    private readonly opts: OpenAISourceOptions
  ) {
    super(sse, reader, attempt);
  }

  async next(): Promise<ChatCompletionChunk | null> {
    for (;;) {
      if (this.done) return null;
      const ev = await this.sse.next();
      if (!ev) {
        this.done = true;
        return null;
      }
      const data = ev.data.trim();
      if (!data) continue;
      if (data === "[DONE]") {
        this.done = true;
        return null;
      }

      let parsed: any;
      try {
        parsed = JSON.parse(data);
      } catch {
        continue; // not a JSON frame — ignore rather than kill the stream
      }

      if (parsed?.error || ev.event === "error") {
        const e = parsed?.error ?? parsed ?? {};
        const detail = e?.message || (typeof e === "string" ? e : JSON.stringify(e));
        const status = errorStatus(e) ?? errorStatus(parsed ?? {});
        throw new ProviderError(
          `${this.opts.provider} stream error: ${this.opts.redact(String(detail))}`,
          this.opts.provider,
          status,
          { kind: status ? classifyHttpFailure(status, String(detail)) : "server" }
        );
      }
      return this.normalise(parsed as ChatCompletionChunk & Record<string, any>);
    }
  }

  private normalise(chunk: ChatCompletionChunk & Record<string, any>): ChatCompletionChunk {
    chunk.model = this.opts.model;
    chunk._keyking_provider = this.opts.provider;

    // `usage: null` on every content chunk is OpenAI's include_usage shape; keep the key only when real.
    if (chunk.usage == null) {
      delete chunk.usage;
      const groq = chunk.x_groq?.usage;
      if (groq && typeof groq.total_tokens === "number") chunk.usage = groq;
    }

    for (const choice of chunk.choices ?? []) {
      const calls = choice.delta?.tool_calls;
      if (Array.isArray(calls)) {
        this.sawToolCalls = true;
        for (const tc of calls) this.normaliseToolCall(tc);
      }
      if (this.opts.toolCallFinishFix && choice.finish_reason === "stop" && this.sawToolCalls) {
        choice.finish_reason = "tool_calls";
      }
    }
    return chunk;
  }

  /** Give every tool_call delta an `index`, `id` and `type` (Gemini omits them and sends whole calls per chunk). */
  private normaliseToolCall(tc: ChatCompletionChunkToolCall): void {
    const hadIndex = typeof tc.index === "number";
    if (!hadIndex) {
      // A delta that names a function (or carries an id) starts a new call; a bare one continues the latest.
      if (tc.function?.name || tc.id || this.nextToolIndex === 0) tc.index = this.nextToolIndex++;
      else tc.index = this.nextToolIndex - 1;
    } else {
      this.nextToolIndex = Math.max(this.nextToolIndex, tc.index + 1);
    }

    if (!this.started.has(tc.index)) {
      this.started.add(tc.index);
      if (!tc.id) tc.id = `call_${Math.random().toString(36).slice(2, 12)}${tc.index}`;
      this.ids.set(tc.index, tc.id);
      tc.type = "function";
      tc.function = { name: tc.function?.name ?? "", arguments: tc.function?.arguments ?? "" };
    } else if (!hadIndex) {
      // Index-less continuation: repeat the call's identity so every entry is self-describing.
      tc.id = tc.id ?? this.ids.get(tc.index);
      tc.type = "function";
    }
  }
}

// ─── Anthropic → OpenAI stream translation ───────────────────────────────────

interface AnthropicUsageAcc {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheCreate?: number;
}

/** Map Anthropic usage numbers to OpenAI's shape. Anthropic's `input_tokens` excludes cached input; OpenAI's `prompt_tokens` includes it. */
export function anthropicUsageToOpenAI(u: {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}): CompletionUsage | undefined {
  if (u.input_tokens === undefined && u.output_tokens === undefined) return undefined;
  const prompt = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  const completion = u.output_tokens ?? 0;
  const usage: CompletionUsage = {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
  };
  if (u.cache_read_input_tokens !== undefined || u.cache_creation_input_tokens !== undefined) {
    usage.prompt_tokens_details = {
      cached_tokens: u.cache_read_input_tokens ?? 0,
      ...(u.cache_creation_input_tokens !== undefined
        ? { cache_creation_input_tokens: u.cache_creation_input_tokens }
        : {}),
    };
  }
  return usage;
}

/** Map an Anthropic `stop_reason` to an OpenAI `finish_reason`. */
export function mapAnthropicStopReason(
  reason: string | null | undefined
): "stop" | "length" | "tool_calls" | "content_filter" {
  if (reason === "max_tokens") return "length";
  if (reason === "tool_use") return "tool_calls";
  if (reason === "refusal") return "content_filter";
  return "stop"; // end_turn, stop_sequence, pause_turn
}

/** Anthropic in-stream error types → HTTP-equivalent status + failure kind. */
function anthropicErrorInfo(type: string | undefined): { status?: number; kind: ProviderError["kind"] } {
  switch (type) {
    case "overloaded_error":
      return { status: 529, kind: "server" };
    case "api_error":
      return { status: 500, kind: "server" };
    case "rate_limit_error":
      return { status: 429, kind: "ratelimit" };
    case "authentication_error":
      return { status: 401, kind: "auth" };
    case "permission_error":
      return { status: 403, kind: "auth" };
    case "not_found_error":
      return { status: 404, kind: "model" };
    case "invalid_request_error":
      return { status: 400, kind: "client" };
    default:
      return { kind: "server" };
  }
}

/** Stateful translator from Anthropic SSE events to OpenAI `chat.completion.chunk`s. Pure (no I/O). */
export class AnthropicStreamTranslator {
  private id = `msg_${Date.now()}`;
  private readonly created = Math.floor(Date.now() / 1000);
  private usage: AnthropicUsageAcc = {};
  private toolIndexByBlock = new Map<number, number>();
  private nextTool = 0;
  private stopReason: string | null = null;
  private roleSent = false;
  private finishEmitted = false;
  private usageEmitted = false;
  ended = false;

  constructor(
    private readonly model: string,
    private readonly provider: string,
    private readonly redact: (s: string) => string = (s) => s
  ) {}

  private chunk(
    delta: ChatCompletionChunk["choices"][number]["delta"],
    finish: ChatCompletionChunk["choices"][number]["finish_reason"]
  ): ChatCompletionChunk {
    return {
      id: this.id,
      object: "chat.completion.chunk",
      created: this.created,
      model: this.model,
      choices: [{ index: 0, delta, finish_reason: finish }],
      _keyking_provider: this.provider,
    };
  }

  /** Attach the assistant role to the first content-bearing delta if `message_start` never did. */
  private withRole(delta: ChatCompletionChunk["choices"][number]["delta"]) {
    if (this.roleSent) return delta;
    this.roleSent = true;
    return { role: "assistant" as const, ...delta };
  }

  private mergeUsage(u: any): void {
    if (!u || typeof u !== "object") return;
    if (typeof u.input_tokens === "number") this.usage.input = u.input_tokens;
    if (typeof u.output_tokens === "number") this.usage.output = u.output_tokens;
    if (typeof u.cache_read_input_tokens === "number") this.usage.cacheRead = u.cache_read_input_tokens;
    if (typeof u.cache_creation_input_tokens === "number") this.usage.cacheCreate = u.cache_creation_input_tokens;
  }

  private usageChunk(): ChatCompletionChunk[] {
    if (this.usageEmitted) return [];
    this.usageEmitted = true;
    const usage = anthropicUsageToOpenAI({
      input_tokens: this.usage.input,
      output_tokens: this.usage.output,
      cache_read_input_tokens: this.usage.cacheRead,
      cache_creation_input_tokens: this.usage.cacheCreate,
    });
    if (!usage) return [];
    return [{ ...this.chunk({}, null), choices: [], usage }];
  }

  /** Translate one SSE event. Throws a typed ProviderError for an upstream `error` event. */
  handle(eventName: string, dataStr: string): ChatCompletionChunk[] {
    if (!dataStr) return [];
    let p: any;
    try {
      p = JSON.parse(dataStr);
    } catch {
      return [];
    }
    const type: string = eventName || p?.type || "";

    if (type === "error" || p?.type === "error") {
      const detail = p?.error?.message || p?.message || (typeof p?.error === "string" ? p.error : dataStr);
      const status = errorStatus(p?.error ?? {}) ?? errorStatus(p ?? {});
      const info = status ? { status, kind: classifyHttpFailure(status, String(detail)) } : anthropicErrorInfo(p?.error?.type);
      throw new ProviderError(`Anthropic stream error: ${this.redact(String(detail))}`, this.provider, info.status, {
        kind: info.kind,
      });
    }

    const out: ChatCompletionChunk[] = [];
    switch (type) {
      case "message_start": {
        if (p.message?.id) this.id = p.message.id;
        this.mergeUsage(p.message?.usage);
        this.roleSent = true;
        out.push(this.chunk({ role: "assistant", content: "" }, null));
        break;
      }
      case "content_block_start": {
        const b = p.content_block;
        if (b?.type === "text" && b.text) {
          out.push(this.chunk(this.withRole({ content: b.text }), null));
        } else if (b?.type === "tool_use") {
          const toolIdx = this.nextTool++; // counts tool calls only, not content blocks
          this.toolIndexByBlock.set(p.index, toolIdx);
          const preset = b.input && Object.keys(b.input).length > 0 ? JSON.stringify(b.input) : "";
          out.push(
            this.chunk(
              this.withRole({
                tool_calls: [{ index: toolIdx, id: b.id, type: "function", function: { name: b.name, arguments: preset } }],
              }),
              null
            )
          );
        }
        break;
      }
      case "content_block_delta": {
        const d = p.delta;
        if (d?.type === "text_delta" && d.text) {
          out.push(this.chunk(this.withRole({ content: d.text }), null));
        } else if (d?.type === "input_json_delta" && d.partial_json) {
          const toolIdx = this.toolIndexByBlock.get(p.index);
          if (toolIdx !== undefined) {
            out.push(this.chunk({ tool_calls: [{ index: toolIdx, function: { arguments: d.partial_json } }] }, null));
          }
        }
        break; // thinking_delta / signature_delta have no OpenAI equivalent
      }
      case "message_delta": {
        this.mergeUsage(p.usage);
        if (p.delta?.stop_reason) this.stopReason = p.delta.stop_reason;
        this.finishEmitted = true;
        out.push(this.chunk({}, mapAnthropicStopReason(this.stopReason)));
        break;
      }
      case "message_stop": {
        if (!this.finishEmitted) {
          this.finishEmitted = true;
          out.push(this.chunk({}, mapAnthropicStopReason(this.stopReason)));
        }
        out.push(...this.usageChunk());
        this.ended = true;
        break;
      }
      default:
        break; // ping, content_block_stop, unknown future events
    }
    return out;
  }

  /** Complete an existing message, but don't invent one after keepalives alone. */
  finish(): ChatCompletionChunk[] {
    if (!this.roleSent && !this.finishEmitted) return [];
    const out: ChatCompletionChunk[] = [];
    if (!this.finishEmitted) {
      this.finishEmitted = true;
      out.push(this.chunk({}, mapAnthropicStopReason(this.stopReason)));
    }
    out.push(...this.usageChunk());
    this.ended = true;
    return out;
  }
}

export class AnthropicChunkSource extends BaseSource {
  private queue: ChatCompletionChunk[] = [];
  private done = false;

  constructor(
    sse: SSEReader,
    reader: ReadableStreamDefaultReader<Uint8Array>,
    attempt: AttemptControl,
    private readonly translator: AnthropicStreamTranslator
  ) {
    super(sse, reader, attempt);
  }

  async next(): Promise<ChatCompletionChunk | null> {
    while (this.queue.length === 0) {
      if (this.done) return null;
      const ev = await this.sse.next();
      if (!ev) {
        this.queue.push(...this.translator.finish());
        this.done = true;
        continue;
      }
      this.queue.push(...this.translator.handle(ev.event, ev.data));
      if (this.translator.ended) this.done = true; // message_stop: nothing meaningful follows
    }
    return this.queue.shift()!;
  }
}

/**
 * Translate an Anthropic SSE `Response` into OpenAI chunks. Kept for 3.0.x
 * compatibility; the router builds the same pipeline with timeouts and cancellation.
 */
export async function* parseAnthropicSSE(
  response: Response,
  modelName: string,
  provider?: Provider
): AsyncGenerator<ChatCompletionChunk, void, unknown> {
  if (!response.body) return;
  const attempt = new AttemptControl();
  const reader = response.body.getReader();
  const source = new AnthropicChunkSource(
    new SSEReader(reader, attempt),
    reader,
    attempt,
    new AnthropicStreamTranslator(modelName, provider ?? "Anthropic")
  );
  try {
    for (;;) {
      const chunk = await source.next();
      if (!chunk) break;
      if (!provider) delete chunk._keyking_provider;
      yield chunk;
    }
  } finally {
    await source.close();
    attempt.dispose();
  }
}

// ─── The stream handed to the caller ─────────────────────────────────────────

export interface RoutedStreamOptions {
  source: ChunkSource;
  attempt: AttemptControl;
  provider: string;
  /** Model actually sent upstream. */
  model: string;
  /** Build `_keyking`; `final` is true for the last chunk. */
  buildMeta(final: boolean, ttfbMs: number | undefined, usageMissing: boolean): KeyKingMeta;
  /** Convert whatever the source threw into a typed error. */
  mapError(err: unknown): Error;
  /** Called exactly once when the stream ends for any reason. */
  onEnd(result: {
    error?: Error;
    aborted?: boolean;
    usage?: CompletionUsage;
    usageMissing: boolean;
    ttfbMs?: number;
  }): void;
  /** Routing start, including earlier attempts and the fetch for response headers. */
  startedAt?: number;
  now(): number;
}

/**
 * The AsyncGenerator returned to callers. Hand-written rather than an `async function*`
 * because calling `.return()` on a generator that never started skips its `finally`,
 * which would leak the upstream connection and never fire `onComplete`.
 */
export class RoutedStream implements AsyncGenerator<ChatCompletionChunk, void, unknown> {
  private queue: ChatCompletionChunk[] = [];
  private held: ChatCompletionChunk | null = null;
  private usage?: CompletionUsage;
  private ended = false;
  private finished = false;
  private firstOut = true;
  private priming = true;
  private pendingRead = Promise.resolve();
  private lastId = `chatcmpl-${Date.now()}`;
  private lastCreated = Math.floor(Date.now() / 1000);
  private ttfbMs?: number;
  private readonly t0: number;
  private readonly onAbort = () => {
    // During prime() the router still owns the attempt and its completion
    // receipt. Let it catch the cancellation and record the attempt first.
    if (!this.priming && this.o.attempt.reason === "caller") {
      void this.terminate({ aborted: true, error: new RequestAbortedError() });
    }
  };

  constructor(private readonly o: RoutedStreamOptions) {
    this.t0 = o.startedAt ?? o.now();
    o.attempt.signal.addEventListener("abort", this.onAbort, { once: true });
  }

  /**
   * Read until the first chunk is available. Anything that fails here happens before
   * the caller has seen a byte, so the router may still fall back to another route.
   * On failure the upstream is cancelled and the error is thrown WITHOUT firing `onEnd`.
   */
  async prime(): Promise<void> {
    try {
      await this.fill();
      if (this.o.attempt.reason === "caller") throw new RequestAbortedError();
      this.priming = false;
    } catch (err) {
      this.finished = true;
      this.o.attempt.signal.removeEventListener("abort", this.onAbort);
      await this.o.source.close();
      this.o.attempt.dispose();
      throw this.o.mapError(err);
    }
  }

  private async fill(): Promise<void> {
    while (this.queue.length === 0 && !this.ended) {
      const chunk = await this.o.source.next();
      if (this.ttfbMs === undefined) {
        if (chunk === null) {
          throw new ProviderError("Stream ended before the first chunk", this.o.provider, undefined, { kind: "server" });
        }
        this.ttfbMs = this.o.now() - this.t0;
      }
      if (chunk === null) {
        this.ended = true;
        this.queue.push(this.makeFinal());
        break;
      }
      this.lastId = chunk.id || this.lastId;
      this.lastCreated = chunk.created || this.lastCreated;
      chunk.model = this.o.model;
      if (chunk.usage != null) {
        // Hold the usage-bearing chunk back: it (or its successor) becomes the final chunk.
        this.usage = chunk.usage;
        if (this.held) this.queue.push(this.held);
        this.held = chunk;
      } else {
        if (this.held) {
          this.queue.push(this.held);
          this.held = null;
        }
        this.queue.push(chunk);
      }
    }
  }

  private makeFinal(): ChatCompletionChunk {
    const final: ChatCompletionChunk =
      this.held ?? {
        id: this.lastId,
        object: "chat.completion.chunk",
        created: this.lastCreated,
        model: this.o.model,
        choices: [],
        _keyking_provider: this.o.provider,
      };
    this.held = null;
    final.model = this.o.model;
    if (this.usage) final.usage = this.usage;
    final._keyking = this.o.buildMeta(true, this.ttfbMs, !this.usage);
    return final;
  }

  // Like a native async generator, next() calls are FIFO. return()/abort
  // must still be able to interrupt an outstanding, possibly stalled read.
  next(): Promise<IteratorResult<ChatCompletionChunk, void>> {
    const read = this.pendingRead.then(() => this.readNext());
    this.pendingRead = read.then(() => {}, () => {});
    return read;
  }

  private async readNext(): Promise<IteratorResult<ChatCompletionChunk, void>> {
    if (this.finished) return { value: undefined, done: true };
    try {
      await this.fill();
    } catch (err) {
      if (this.finished) return { value: undefined, done: true };
      const mapped = this.o.mapError(err);
      if (mapped instanceof RequestAbortedError) {
        await this.terminate({ aborted: true, error: mapped });
        return { value: undefined, done: true };
      }
      await this.terminate({ error: mapped });
      throw mapped;
    }
    if (this.finished) return { value: undefined, done: true }; // terminated while we were reading

    const chunk = this.queue.shift()!;
    if (this.firstOut && !chunk._keyking) {
      chunk._keyking = this.o.buildMeta(false, this.ttfbMs, false);
    }
    this.firstOut = false;
    if (chunk._keyking && this.ended && this.queue.length === 0) {
      await this.terminate({}); // final chunk is going out — the call is complete
    }
    return { value: chunk, done: false };
  }

  private async terminate(info: { error?: Error; aborted?: boolean }): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    this.o.attempt.signal.removeEventListener("abort", this.onAbort);
    await this.o.source.close();
    this.o.attempt.dispose();
    this.o.onEnd({
      ...info,
      usage: this.usage,
      usageMissing: !this.usage,
      ttfbMs: this.ttfbMs,
    });
  }

  async return(value?: void | PromiseLike<void>): Promise<IteratorResult<ChatCompletionChunk, void>> {
    await this.terminate({ aborted: true });
    return { value: (await value) as void, done: true };
  }

  async throw(err?: unknown): Promise<IteratorResult<ChatCompletionChunk, void>> {
    await this.terminate({ aborted: true });
    throw err;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.terminate({ aborted: true });
  }

  [Symbol.asyncIterator](): this {
    return this;
  }
}
