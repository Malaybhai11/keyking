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

describe("same-provider key failover", () => {
  const fiveKeys = vault(...[1, 2, 3, 4, 5].map((n): [string, string] => ["OpenAI", `sk-account-${n}`]));
  const okJson = () => jsonResponse({
    id: "x", object: "chat.completion", created: 1, model: "gpt-4o",
    choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });

  it.each([
    [1, false], [1, true], [12, false], [12, true], [50, false], [50, true],
  ] as const)("automatically reaches the last of %i keys without a key limit (stream=%s)", async (count, stream) => {
    const entries = vault(...Array.from({ length: count }, (_, n): [string, string] =>
      ["OpenAI", `sk-pool-${String(n + 1).padStart(3, "0")}`]));
    const lastKey = entries.at(-1)!.key;
    const { calls } = mockFetch((c) => c.headers.Authorization === `Bearer ${lastKey}`
      ? (stream ? okStream() : okJson())
      : new Response("quota exhausted", { status: 429 }));
    // The provider-tier budget must not limit the number of keys inside a tier.
    const res: any = await routeRequest(userReq({ stream }), entries, cfg({ maxRetries: 1 }));
    const meta = stream ? (await collect(res)).at(-1)!._keyking : res._keyking;
    expect(meta.provider).toBe("OpenAI");
    expect(meta.attempts).toHaveLength(count);
    expect(meta.attempts.at(-1)).toMatchObject({ provider: "OpenAI", model: "gpt-4o", ok: true });
    expect(calls.map((c) => c.headers.Authorization)).toEqual(entries.map((e) => `Bearer ${e.key}`));
  });

  it.each([false, true])("tries all five independent keys before changing providers (stream=%s)", async (stream) => {
    const { calls } = mockFetch((c) => {
      if (c.url.includes("openai.com") && c.headers.Authorization !== "Bearer sk-account-5") {
        return new Response("quota exhausted", { status: 429, headers: { "retry-after": "60" } });
      }
      return stream ? okStream() : okJson();
    });
    const res: any = await routeRequest(userReq({ stream }), [...fiveKeys, ...vault(["Groq", "gsk-backup"])], cfg());
    const meta = stream ? (await collect(res)).at(-1)!._keyking : res._keyking;
    // `fallback` tracks provider/model changes; same-provider key rotation is in attempts.
    expect(meta).toMatchObject({ provider: "OpenAI", model: "gpt-4o", fallback: false });
    expect(meta.attempts).toEqual([
      ...[1, 2, 3, 4].map(() => expect.objectContaining({ provider: "OpenAI", ok: false, status: 429 })),
      expect.objectContaining({ provider: "OpenAI", ok: true }),
    ]);
    expect(calls.map((c) => c.headers.Authorization)).toEqual([
      "Bearer sk-account-1", "Bearer sk-account-2", "Bearer sk-account-3", "Bearer sk-account-4", "Bearer sk-account-5",
    ]);
  });

  it("skips exhausted accounts on later requests using the same client state", async () => {
    const config = cfg({ routingRules: [rules[0]] });
    const { calls } = mockFetch((c) => c.headers.Authorization === "Bearer sk-account-5"
      ? okJson() : new Response("quota exhausted", { status: 429, headers: { "retry-after": "60" } }));
    await routeRequest(userReq(), fiveKeys, config);
    calls.length = 0;
    const res: any = await routeRequest(userReq(), fiveKeys, config);
    expect(res.choices[0].message.content).toBe("ok");
    expect(res._keyking.attempts).toHaveLength(1);
    expect(calls.map((c) => c.headers.Authorization)).toEqual(["Bearer sk-account-5"]);
  });

  it("honours an explicit keysPerTier cap", async () => {
    mockFetch((c) => c.url.includes("openai.com") ? new Response("quota exhausted", { status: 429 }) : okJson());
    const res: any = await routeRequest(userReq(), [...fiveKeys, ...vault(["Groq", "gsk-backup"])], cfg({ routingRules: rules, keysPerTier: 2 }));
    expect(res._keyking.provider).toBe("Groq");
    expect(res._keyking.attempts).toHaveLength(3);
  });

  it("includes every matching provider spelling and tries duplicate credentials once", async () => {
    const { calls } = mockFetch((c) => c.headers.Authorization === "Bearer sk-account-5"
      ? okJson() : new Response("quota exhausted", { status: 429 }));
    const res: any = await routeRequest(userReq(), vault(
      ["OpenAI", "sk-account-1"], ["openai", "sk-account-1"], ["OPENAI", "sk-account-5"],
    ), cfg({ routingRules: [rules[0]] }));
    expect(res._keyking.provider).toBe("OpenAI");
    expect(calls.map((c) => c.headers.Authorization)).toEqual(["Bearer sk-account-1", "Bearer sk-account-5"]);
  });

  it("moves to the next provider after all five keys exhaust their quota", async () => {
    mockFetch((c) => c.url.includes("openai.com") ? new Response("quota exhausted", { status: 429 }) : okJson());
    const res: any = await routeRequest(userReq(), [...fiveKeys, ...vault(["Groq", "gsk-backup"])], cfg({ routingRules: rules }));
    expect(res._keyking.provider).toBe("Groq");
    expect(res._keyking.attempts).toEqual([
      ...[1, 2, 3, 4, 5].map(() => expect.objectContaining({ provider: "OpenAI", ok: false, status: 429 })),
      expect.objectContaining({ provider: "Groq", ok: true }),
    ]);
  });
});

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
