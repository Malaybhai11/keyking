import { describe, it, expect } from "vitest";
import { routeRequest } from "../src/router.js";
import { CircuitBreaker } from "../src/quota.js";
import { ProviderError, AllProvidersFailedError } from "../src/types.js";
import { mockFetch, sseBody, sseResponse, jsonResponse, controlledSSE, openaiChunk, userReq, cfg, vault, collect } from "./helpers.js";

const rules = [
  { provider: "OpenAI", model: "gpt-4o" },
  { provider: "Groq", model: "llama-3.3-70b-versatile" },
];
const both = vault(["OpenAI", "sk-openai-1"], ["Groq", "gsk-groq-1"]);
const finish = openaiChunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
const okStream = () => sseResponse(sseBody([openaiChunk(), finish, "[DONE]"]));

describe("failover before the first chunk (D)", () => {
  it("429 on route 1 → route 2 serves; _keyking reports fallback, both attempts, route 2's model", async () => {
    const { calls } = mockFetch((c) =>
      c.url.includes("openai.com") ? new Response("slow down", { status: 429 }) : okStream()
    );
    const gen = (await routeRequest(userReq({ stream: true }), both, cfg({ routingRules: rules }))) as AsyncGenerator<any>;
    const chunks = await collect(gen);
    const meta = chunks[chunks.length - 1]._keyking;

    expect(calls).toHaveLength(2);
    expect(meta).toMatchObject({ provider: "Groq", model: "llama-3.3-70b-versatile", requested_model: "gpt-4o", fallback: true });
    expect(meta.attempts).toEqual([
      expect.objectContaining({ provider: "OpenAI", model: "gpt-4o", ok: false, status: 429, error_code: "ratelimit" }),
      expect.objectContaining({ provider: "Groq", model: "llama-3.3-70b-versatile", ok: true }),
    ]);
    expect(chunks.every((c) => c.model === "llama-3.3-70b-versatile")).toBe(true);
  });

  it("network error and 5xx also fall back", async () => {
    let n = 0;
    mockFetch(() => {
      if (n++ === 0) throw new TypeError("fetch failed");
      return okStream();
    });
    const chunks = await collect((await routeRequest(userReq({ stream: true }), both, cfg({ routingRules: rules }))) as AsyncGenerator<any>);
    expect(chunks[chunks.length - 1]._keyking.fallback).toBe(true);
  });

  it("time-to-first-byte timeout falls back", async () => {
    const { calls } = mockFetch((c) =>
      c.url.includes("openai.com")
        ? new Promise<Response>((_, rej) => c.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))))
        : okStream()
    );
    const chunks = await collect(
      (await routeRequest(userReq({ stream: true }), both, cfg({ routingRules: rules }), { timeoutMs: 60 })) as AsyncGenerator<any>
    );
    expect(calls).toHaveLength(2);
    expect(chunks[chunks.length - 1]._keyking.attempts[0]).toMatchObject({ ok: false, error_code: "timeout" });
  });

  it("a stall before the first chunk (headers arrive, no body) also falls back", async () => {
    const stalled = controlledSSE();
    const { calls } = mockFetch((c) => (c.url.includes("openai.com") ? stalled.response : okStream()));
    const chunks = await collect(
      (await routeRequest(userReq({ stream: true }), both, cfg({ routingRules: rules }), { timeoutMs: 60 })) as AsyncGenerator<any>
    );
    expect(calls).toHaveLength(2);
    expect(stalled.state.cancelled).toBe(true);
    expect(chunks[chunks.length - 1]._keyking.provider).toBe("Groq");
  });

  it("all routes failing throws AllProvidersFailedError with the attempts list", async () => {
    mockFetch(() => new Response("down", { status: 503 }));
    const err: any = await routeRequest(userReq({ stream: true }), both, cfg({ routingRules: rules })).catch((e) => e);
    expect(err).toBeInstanceOf(AllProvidersFailedError);
    expect(err.attempts).toEqual([
      expect.objectContaining({ provider: "OpenAI", ok: false, status: 503 }),
      expect.objectContaining({ provider: "Groq", ok: false, status: 503 }),
    ]);
    expect(err.errors.every((e: ProviderError) => e.retryable)).toBe(true);
  });
});

describe("no failover after the first chunk (D)", () => {
  it("an error mid-stream throws and never calls route 2", async () => {
    const up = controlledSSE();
    const { calls } = mockFetch((c) => (c.url.includes("openai.com") ? up.response : okStream()));
    up.push(sseBody([openaiChunk()]));
    const gen = (await routeRequest(userReq({ stream: true }), both, cfg({ routingRules: rules }))) as AsyncGenerator<any>;
    const first = await gen.next();
    expect(first.value.choices[0].delta.content).toBe("hi");

    up.push(sseBody([{ error: { message: "upstream exploded", status: 500 } } as any]));
    await expect(gen.next()).rejects.toBeInstanceOf(ProviderError);
    expect(calls).toHaveLength(1);
  });

  it("a connection error mid-stream throws instead of switching provider", async () => {
    const up = controlledSSE();
    const { calls } = mockFetch((c) => (c.url.includes("openai.com") ? up.response : okStream()));
    up.push(sseBody([openaiChunk()]));
    const gen = (await routeRequest(userReq({ stream: true }), both, cfg({ routingRules: rules }))) as AsyncGenerator<any>;
    await gen.next();
    up.error(new TypeError("terminated"));
    const err: any = await gen.next().catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.provider).toBe("OpenAI");
    expect(calls).toHaveLength(1);
  });
});

describe("non-retryable statuses never fall back", () => {
  it.each([400, 401, 403])("%i throws ProviderError(retryable=false) and stops after one call", async (status) => {
    const { calls } = mockFetch(() => new Response(JSON.stringify({ error: { message: "nope" } }), { status }));
    for (const stream of [false, true]) {
      calls.length = 0;
      const err: any = await routeRequest(userReq({ stream }), both, cfg({ routingRules: rules })).catch((e) => e);
      expect(err).toBeInstanceOf(ProviderError);
      expect(err.statusCode).toBe(status);
      expect(err.retryable).toBe(false);
      expect(err.provider).toBe("OpenAI");
      expect(calls).toHaveLength(1);
      expect(err.attempts).toEqual([expect.objectContaining({ ok: false, status })]);
    }
  });

  it("a 404 (model not on this route) is still allowed to fall back", async () => {
    mockFetch((c) => (c.url.includes("openai.com") ? new Response("{}", { status: 404 }) : jsonResponse({
      id: "x", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })));
    const res: any = await routeRequest(userReq(), both, cfg({ routingRules: rules }));
    expect(res._keyking.fallback).toBe(true);
  });
});

describe("Retry-After", () => {
  it("a 429 with Retry-After takes the key out of rotation for that period", async () => {
    const cb = new CircuitBreaker();
    mockFetch((c) => (c.url.includes("openai.com") ? new Response("", { status: 429, headers: { "retry-after": "30" } }) : okStream()));
    await collect((await routeRequest(userReq({ stream: true }), both, cfg({ routingRules: rules, circuitBreaker: cb }))) as AsyncGenerator<any>);
    expect(cb.isAvailable("sk-openai-1")).toBe(false);
    expect(cb.isAvailable("gsk-groq-1")).toBe(true);
  });
});
