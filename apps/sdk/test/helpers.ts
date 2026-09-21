import { vi } from "vitest";
import { CircuitBreaker, QuotaMap } from "../src/quota.js";
import type { RouterConfig } from "../src/router.js";
import type { ChatCompletionChunk, ChatCompletionRequest, VaultEntry } from "../src/types.js";

const enc = new TextEncoder();

/** Serialise events into an SSE body. Objects become `data: <json>`; `event` adds an event line. */
export function sseBody(events: Array<Record<string, any> | string>): string {
  return events
    .map((e) => {
      if (typeof e === "string") return `data: ${e}\n\n`;
      // `{event, data}` is an SSE envelope; any other object is itself the JSON payload.
      const isEnvelope = "data" in e && Object.keys(e).every((k) => k === "event" || k === "data");
      if (!isEnvelope) return `data: ${JSON.stringify(e)}\n\n`;
      const data = typeof e.data === "string" ? e.data : JSON.stringify(e.data);
      return `${e.event ? `event: ${e.event}\n` : ""}data: ${data}\n\n`;
    })
    .join("");
}

export function sseResponse(body: string, init: ResponseInit = {}): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
    ...init,
  });
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

/** An SSE response whose body the test pushes to by hand; records whether upstream was cancelled. */
export function controlledSSE() {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const state = { cancelled: false, closed: false };
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c;
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return {
    response: new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }),
    state,
    push(text: string) {
      ctrl.enqueue(enc.encode(text));
    },
    close() {
      state.closed = true;
      ctrl.close();
    },
    error(e: Error) {
      ctrl.error(e);
    },
  };
}

export interface FetchCall {
  url: string;
  headers: Record<string, string>;
  body: any;
  signal?: AbortSignal;
}

/** Replace global fetch; `handler` gets the parsed call and returns a Response (or throws). */
export function mockFetch(handler: (call: FetchCall, n: number) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const spy = vi.fn(async (url: any, init: any) => {
    const call: FetchCall = {
      url: String(url),
      headers: init?.headers ?? {},
      body: init?.body ? JSON.parse(init.body) : undefined,
      signal: init?.signal,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  });
  vi.stubGlobal("fetch", spy);
  return { calls, spy };
}

export function openaiChunk(over: Partial<ChatCompletionChunk> & Record<string, unknown> = {}) {
  return {
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    created: 1,
    model: "upstream-model-alias",
    choices: [{ index: 0, delta: { content: "hi" }, finish_reason: null }],
    ...over,
  };
}

export const userReq = (over: Partial<ChatCompletionRequest> = {}): ChatCompletionRequest => ({
  model: "gpt-4o",
  messages: [{ role: "user", content: "hello" }],
  ...over,
});

export function cfg(over: Partial<RouterConfig> = {}): RouterConfig {
  return {
    timeout: 5000,
    maxRetries: 0,
    debug: false,
    circuitBreaker: new CircuitBreaker(),
    quotaMap: new QuotaMap(),
    ...over,
  };
}

export const vault = (...pairs: Array<[string, string]>): VaultEntry[] =>
  pairs.map(([provider, key]) => ({ provider, key }));

export async function collect(gen: AsyncGenerator<ChatCompletionChunk, void, unknown>) {
  const out: ChatCompletionChunk[] = [];
  for await (const c of gen) out.push(c);
  return out;
}

/** Concatenate streamed tool-call deltas per index the way an OpenAI client would. */
export function accumulateToolCalls(chunks: ChatCompletionChunk[]) {
  const calls: Record<number, { id?: string; name?: string; args: string; type?: string }> = {};
  for (const c of chunks) {
    for (const tc of (c.choices[0]?.delta as any)?.tool_calls ?? []) {
      const slot = (calls[tc.index] ??= { args: "" });
      if (tc.id) slot.id = tc.id;
      if (tc.type) slot.type = tc.type;
      if (tc.function?.name) slot.name = tc.function.name;
      if (tc.function?.arguments) slot.args += tc.function.arguments;
    }
  }
  return calls;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
