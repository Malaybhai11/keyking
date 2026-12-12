import { createCipheriv, pbkdf2Sync, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ChatCompletionChunk, AllProvidersFailedError, KeyKing, NoProviderError, RequestAbortedError } from "../src/index.js";
import { CircuitBreaker } from "../src/quota.js";
import { routeRequest } from "../src/router.js";
import { cfg, collect, controlledSSE, jsonResponse, mockFetch, openaiChunk, sseBody, sseResponse, userReq, vault } from "./helpers.js";

type Stream = AsyncGenerator<ChatCompletionChunk, void, unknown>;
const rules = [{ provider: "Inception", model: "mercury-2" }, { provider: "OpenAI", model: "gpt-4o" }];
const single = vault(["Inception", "fixture-a"]);
const both = [...single, ...vault(["OpenAI", "fixture-b"])];
const request = (stream = false) => userReq({ model: "mercury-2", stream });
const ok = () => jsonResponse({
  id: "fixture", object: "chat.completion", model: "mercury-2", created: 1,
  choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
});
const limited = (seconds = 30) => new Response("slow down", { status: 429, headers: { "Retry-After": String(seconds) } });

afterEach(() => vi.useRealTimers());

describe("public client: one provider, many independent test accounts", () => {
  it("uses native Mercury routing through the twentieth key and remembers the other cooldowns", async () => {
    // Generate a throwaway desktop-format vault, never touch environment credentials.
    const entries = Array.from({ length: 20 }, (_, n) => ({
      provider: n % 2 ? "Inception" : "inception", key: "fixture-" + String(n).padStart(2, "0"),
    }));
    const password = "test fixture only";
    const salt = randomBytes(32), nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", pbkdf2Sync(password, salt, 100000, 32, "sha256"), nonce);
    const data = Buffer.concat([salt, nonce, cipher.update(JSON.stringify(entries)), cipher.final(), cipher.getAuthTag()]);
    const onComplete = vi.fn();
    const client = new KeyKing({ vault: "KK_VAULT_" + data.toString("base64"), password, onComplete, maxRetries: 1 });
    const { calls } = mockFetch((c) => c.headers.Authorization === "Bearer fixture-19" ? ok() : limited());

    expect(await client.hasProvider("INCEPTION")).toBe(true);
    expect(await client.getProviders()).toEqual(["inception"]);
    for (const count of [20, 1]) {
      const result = await client.chat.completions.create({ ...request(), stream: false });
      expect(result._keyking).toMatchObject({ provider: "Inception", model: "mercury-2", fallback: false });
      expect(result._keyking?.attempts).toHaveLength(count);
      expect(onComplete.mock.calls.at(-1)?.[0].attempts).toEqual(result._keyking?.attempts);
    }
    expect(calls).toHaveLength(21);
    expect(calls.every(c => c.url === "https://api.inceptionlabs.ai/v1/chat/completions")).toBe(true);
    expect(calls.every(c => c.body.model === "mercury-2")).toBe(true);
    expect(onComplete).toHaveBeenCalledTimes(2);
  });
});

describe("tier limits and circuit state", () => {
  it.each([false, true])("honours maxRetries with explicit rules, without capping keys (stream=%s)", async (stream) => {
    const { calls } = mockFetch(() => new Response("offline", { status: 503 }));
    const entries = [...both, ...vault(["Inception", "fixture-c"])];
    await expect(routeRequest(request(stream), entries, cfg({ routingRules: rules, maxRetries: 1 })))
      .rejects.toMatchObject({ attempts: [{ provider: "Inception" }, { provider: "Inception" }] });
    expect(calls).toHaveLength(2);
  });

  it("does not charge a locked model against the provider budget", async () => {
    const config = cfg({ maxRetries: 1 });
    config.circuitBreaker!.lockModel("fixture-a", "mercury-2", 30000);
    const { calls } = mockFetch(ok);
    await expect(routeRequest(request(), both, config)).resolves.toMatchObject({ _keyking: { provider: "OpenAI" } });
    expect(calls).toHaveLength(1);
  });

  it("does not force a call to a cooling pool, or misreport it as an empty vault", async () => {
    vi.useFakeTimers();
    const config = cfg({ routingRules: [rules[0]] });
    const { calls } = mockFetch((_, n) => n ? ok() : limited(600));
    await expect(routeRequest(request(), single, config)).rejects.toBeInstanceOf(AllProvidersFailedError);
    await expect(routeRequest(request(), single, config)).rejects.toMatchObject({
      code: "ALL_PROVIDERS_FAILED", attempts: [], errors: [expect.objectContaining({ retryAfterMs: 600000 })],
    });
    expect(calls).toHaveLength(1);
    await expect(routeRequest(request(), [], config)).rejects.toBeInstanceOf(NoProviderError);
    await vi.advanceTimersByTimeAsync(600000);
    await expect(routeRequest(request(), single, config)).resolves.toMatchObject({ id: "fixture" });
    expect(calls).toHaveLength(2);
  });

  it("does not shorten a provider's wait with jitter or a later concurrent failure", () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const breaker = new CircuitBreaker();
    breaker.recordFailure("a", "ratelimit", 30000);
    vi.advanceTimersByTime(29000);
    expect(breaker.isAvailable("a")).toBe(false);
    breaker.recordFailure("b", "ratelimit", 600000);
    breaker.recordFailure("b", "ratelimit", 5000);
    vi.advanceTimersByTime(599999);
    expect(breaker.isAvailable("b")).toBe(false);
    vi.advanceTimersByTime(1);
    expect(breaker.isAvailable("b")).toBe(true);
  });

  it("rechecks readiness between attempts when another request trips a queued key", async () => {
    const config = cfg({ routingRules: rules });
    const entries = [...both, ...vault(["Inception", "fixture-c"])];
    const { calls } = mockFetch((_, n) => {
      if (n) return ok();
      config.circuitBreaker!.recordFailure("fixture-c", "ratelimit", 30000);
      return limited();
    });
    await expect(routeRequest(request(), entries, config)).resolves.toMatchObject({ _keyking: { provider: "OpenAI" } });
    expect(calls).toHaveLength(2);
  });
});

describe("transport progress and receipts", () => {
  it.each([400, 401, 402, 403])("keeps HTTP %i terminal when reading its error body fails", async (status) => {
    const onComplete = vi.fn();
    const { calls } = mockFetch(() => new Response(new ReadableStream({
      start(controller) { controller.error(new Error("body disconnected")); },
    }), { status }));
    await expect(routeRequest(request(), both, cfg({ routingRules: rules, onComplete })))
      .rejects.toMatchObject({ code: "PROVIDER_ERROR", statusCode: status, retryable: false });
    expect(calls).toHaveLength(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][0].attempts).toEqual([expect.objectContaining({ ok: false, status })]);
  });

  it("keeps caller cancellation authoritative during error-body reads", async () => {
    const controller = new AbortController();
    const { calls } = mockFetch(() => new Response(new ReadableStream({
      pull() { controller.abort(); },
    }), { status: 401 }));
    await expect(routeRequest(request(), both, cfg({ routingRules: rules }), { signal: controller.signal }))
      .rejects.toBeInstanceOf(RequestAbortedError);
    expect(calls).toHaveLength(1);
  });

  it("enforces the overall deadline even after SSE heartbeat bytes", async () => {
    vi.useFakeTimers();
    const up = controlledSSE();
    up.push(": keepalive\n\n");
    const onComplete = vi.fn();
    const { calls } = mockFetch(() => up.response);
    const pending = routeRequest(request(true), both, cfg({
      routingRules: rules, timeoutMs: 20, overallTimeout: 100, idleTimeoutMs: 1000, onComplete,
    })).catch(e => e);
    await vi.advanceTimersByTimeAsync(101);
    expect(up.state.cancelled).toBe(true);
    expect(await pending).toMatchObject({ code: "ALL_PROVIDERS_FAILED", attempts: [{ ok: false, error_code: "timeout" }] });
    expect(calls).toHaveLength(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("includes header wait in ttfb_ms and drops the cascade timer once streaming starts", async () => {
    vi.useFakeTimers();
    const up = controlledSSE();
    const onComplete = vi.fn();
    mockFetch(async () => {
      await new Promise(resolve => setTimeout(resolve, 90));
      up.push(sseBody([openaiChunk()]));
      return up.response;
    });
    const pending = routeRequest(request(true), single, cfg({ overallTimeout: 100, onComplete }));
    await vi.advanceTimersByTimeAsync(90);
    const stream = await pending as Stream;
    expect((await stream.next()).value).toMatchObject({ _keyking: { ttfb_ms: 90 } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(up.state.cancelled).toBe(false);
    up.push(sseBody(["[DONE]"]));
    await collect(stream);
    expect(onComplete.mock.calls[0][0].ttfb_ms).toBe(90);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not treat a heartbeat followed by EOF as a successful empty completion", async () => {
    const { calls } = mockFetch((_, n) => n ? sseResponse(sseBody([openaiChunk(), "[DONE]"])) : sseResponse(": keepalive\n\n"));
    const stream = await routeRequest(request(true), both, cfg({ routingRules: rules })) as Stream;
    const chunks = await collect(stream);
    expect(calls).toHaveLength(2);
    expect(chunks.at(-1)?._keyking?.attempts).toMatchObject([{ ok: false, error_code: "server" }, { ok: true }]);
  });
});

describe("recovery and cancellation boundaries", () => {
  it("reserves one recovery probe and releases it after cancellation", async () => {
    const config = cfg();
    config.circuitBreaker!.trip("fixture-a", 0);
    const ctrl = new AbortController();
    const onComplete = vi.fn();
    const { calls } = mockFetch((c, n) => n ? ok() : new Promise<Response>((_, reject) => {
      c.signal!.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")));
    }));
    const pending = routeRequest(request(), single, config, { signal: ctrl.signal, onComplete }).catch(e => e);
    await expect(routeRequest(request(), single, config)).rejects.toMatchObject({ attempts: [] });
    expect(calls).toHaveLength(1);
    ctrl.abort();
    expect(await pending).toBeInstanceOf(RequestAbortedError);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][0]).toMatchObject({
      aborted: true, attempts: [{ provider: "Inception", ok: false, error_code: "aborted", http_requests: 1 }],
    });
    await expect(routeRequest(request(), single, config)).resolves.toMatchObject({ id: "fixture" });
    expect(calls).toHaveLength(2);
  });

  it("records just one failed attempt when the caller aborts while priming", async () => {
    vi.useFakeTimers();
    const up = controlledSSE();
    const ctrl = new AbortController();
    const onComplete = vi.fn();
    const { calls } = mockFetch(() => up.response);
    const pending = routeRequest(request(true), both, cfg({ routingRules: rules }), { signal: ctrl.signal, onComplete }).catch(e => e);
    await vi.advanceTimersByTimeAsync(1);
    ctrl.abort();
    expect(await pending).toBeInstanceOf(RequestAbortedError);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][0]).toMatchObject({
      aborted: true, attempts: [{ ok: false, error_code: "aborted", http_requests: 1 }],
    });
    expect(calls).toHaveLength(1);
    expect(up.state.cancelled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not reserve a recovering key forever after a client error", async () => {
    const config = cfg();
    config.circuitBreaker!.trip("fixture-a", 0);
    const { calls } = mockFetch((_, n) => n ? ok() : new Response("bad request", { status: 400 }));
    await expect(routeRequest(request(), single, config)).rejects.toMatchObject({ statusCode: 400 });
    await expect(routeRequest(request(), single, config)).resolves.toMatchObject({ id: "fixture" });
    expect(calls).toHaveLength(2);
  });

  it("serializes simultaneous next() calls without losing chunks or emitting duplicate receipts", async () => {
    const onComplete = vi.fn();
    mockFetch(() => sseResponse(sseBody([openaiChunk({ id: "first" }), openaiChunk({ id: "second" }), "[DONE]"])));
    const stream = await routeRequest(request(true), single, cfg({ onComplete })) as Stream;
    const results = await Promise.all([stream.next(), stream.next(), stream.next(), stream.next()]);
    expect(results.map(r => r.done)).toEqual([false, false, false, true]);
    expect(results.slice(0, 2).map(r => r.value?.id)).toEqual(["first", "second"]);
    expect(results[2].value?.choices).toEqual([]);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("return() cleanly resolves any pending read and cancels the source", async () => {
    vi.useFakeTimers();
    const up = controlledSSE();
    up.push(sseBody([openaiChunk()]));
    const onComplete = vi.fn();
    mockFetch(() => up.response);
    const stream = await routeRequest(request(true), single, cfg({ onComplete })) as Stream;
    await stream.next();
    const pending = stream.next().catch(e => e);
    await vi.advanceTimersByTimeAsync(1);
    await stream.return(undefined);
    expect(await pending).toEqual({ done: true, value: undefined });
    expect(up.state.cancelled).toBe(true);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][0]).toMatchObject({ aborted: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not count a heartbeats-only Anthropic stream as success", async () => {
    const { calls } = mockFetch(() => sseResponse(sseBody([{ event: "ping", data: { type: "ping" } }])));
    await expect(routeRequest(userReq({ model: "claude-3-5-sonnet", stream: true }), vault(["Anthropic", "fixture"]), cfg()))
      .rejects.toMatchObject({ attempts: [{ ok: false, error_code: "server" }] });
    expect(calls).toHaveLength(1);
  });
});

describe("metering accuracy", () => {
  it("reports one route but two HTTP requests if the SDK retries without an injected option", async () => {
    const { calls } = mockFetch((c) => c.body.stream_options
      ? new Response("unsupported stream_options", { status: 422 })
      : sseResponse(sseBody([openaiChunk(), "[DONE]"])));
    const onComplete = vi.fn();
    const stream = await routeRequest({ ...request(true), stream_options: {} }, single, cfg({ onComplete })) as Stream;
    const chunks = await collect(stream);
    expect(calls).toHaveLength(2);
    expect(calls[1].body.stream_options).toBeUndefined();
    const attempts = chunks.at(-1)?._keyking?.attempts;
    expect(attempts).toMatchObject([{ ok: true, http_requests: 2 }]);
    expect(onComplete.mock.calls[0][0].attempts).toEqual(attempts);
  });

  it("preserves HTTP status and cooldown when the rate-limit body disconnects", async () => {
    vi.useFakeTimers();
    const config = cfg({ routingRules: rules });
    const { calls } = mockFetch((_, n) => n ? ok() : new Response(new ReadableStream({
      start(controller) { controller.error(new Error("body disconnected")); },
    }), { status: 429, headers: { "Retry-After": "90" } }));
    const result = await routeRequest(request(), both, config);
    expect(result).toMatchObject({ _keyking: { attempts: [
      { status: 429, error_code: "ratelimit", http_requests: 1 }, { ok: true, http_requests: 1 },
    ] } });
    expect(config.circuitBreaker!.retryAfterMs("fixture-a", "mercury-2")).toBe(90000);
    expect(calls).toHaveLength(2);
  });

  it("keeps response and second callback usage independent of first callback mutations", async () => {
    const done = vi.fn();
    const usage = { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, prompt_tokens_details: { cached_tokens: 1 } };
    mockFetch(async () => jsonResponse({ ...await ok().json(), usage }));
    const result = await routeRequest(request(), single, cfg({
      onComplete(info) {
        info.usage!.total_tokens = 0;
        info.usage!.prompt_tokens_details!.cached_tokens = 0;
      },
    }), { onComplete: done });
    expect(result).toMatchObject({ usage });
    expect(done.mock.calls[0][0].usage).toEqual(usage);
  });

  it.each([false, true])("does not mistake a typed HTTP-200 error payload for success (stream=%s)", async stream => {
    const envelope = { error: { code: "402", message: "Payment required" } };
    const { calls } = mockFetch(() => stream ? sseResponse(sseBody([envelope])) : jsonResponse(envelope));
    await expect(routeRequest(request(stream), both, cfg({ routingRules: rules })))
      .rejects.toMatchObject({ statusCode: 402, retryable: false, attempts: [{ ok: false, status: 402 }] });
    expect(calls).toHaveLength(1);
  });
});

describe("failure receipts", () => {
  it("records an interrupted answer without mutating the first chunk or attempting a replay", async () => {
    const { calls } = mockFetch(() => sseResponse(sseBody([openaiChunk(), { error: { status: 503, message: "disconnected" } }])));
    const onComplete = vi.fn();
    const stream = await routeRequest(request(true), both, cfg({ routingRules: rules, onComplete })) as Stream;
    const first = await stream.next();
    await expect(stream.next()).rejects.toMatchObject({ attempts: [{ provider: "Inception", ok: false, status: 503 }] });
    expect(first.value?._keyking?.attempts).toMatchObject([{ ok: true }]);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][0].attempts).toMatchObject([{ ok: false, error_code: "server", http_requests: 1 }]);
    expect(calls).toHaveLength(1);
  });

  it("locks the wire model so an alias cannot repeat the same failed route", async () => {
    const { calls } = mockFetch(() => new Response("unknown model", { status: 404 }));
    const routes = ["claude-3-5-sonnet", "claude-3-5-sonnet-20241022"].map(model => ({ provider: "Anthropic", model }));
    await expect(routeRequest(request(), vault(["Anthropic", "fixture"]), cfg({ routingRules: routes })))
      .rejects.toMatchObject({ attempts: [{ ok: false, status: 404, model: "claude-3-5-sonnet-20241022" }] });
    expect(calls).toHaveLength(1);
  });

  it("still enforces the overall deadline when the non-stream per-attempt timer is disabled", async () => {
    vi.useFakeTimers();
    const up = controlledSSE();
    mockFetch(() => up.response);
    const pending = routeRequest(request(), single, cfg({ overallTimeout: 80, timeout: 0 })).catch(e => e);
    await vi.advanceTimersByTimeAsync(81);
    expect(up.state.cancelled).toBe(true);
    expect(await pending).toMatchObject({ attempts: [{ ok: false, error_code: "timeout" }] });
  });

  it("rejects an invalid success shape rather than inventing a working route", async () => {
    const { calls } = mockFetch(() => jsonResponse({}));
    await expect(routeRequest(request(), both, cfg({ routingRules: rules }))).rejects.toMatchObject({
      retryable: false, attempts: [{ ok: false, error_code: "server" }],
    });
    expect(calls).toHaveLength(1);
  });
});

describe("out-of-order responses", () => {
  it("does not let a late success release another request's recovery probe", async () => {
    const config = cfg();
    const resolvers: Array<(result: Response) => void> = [];
    const { calls } = mockFetch((_, n) => n < 2 ? new Promise(resolve => resolvers.push(resolve)) : ok());
    const previous = routeRequest(request(), single, config);
    config.circuitBreaker!.trip("fixture-a", 0);
    const recovering = routeRequest(request(), single, config);
    resolvers[0](ok());
    await previous;
    await expect(routeRequest(request(), single, config)).rejects.toMatchObject({ attempts: [] });
    expect(calls).toHaveLength(2);
    resolvers[1](ok());
    await recovering;
    await expect(routeRequest(request(), single, config)).resolves.toMatchObject({ id: "fixture" });
    expect(calls).toHaveLength(3);
  });

  it.each(["Inception", "Anthropic"])("recognises a plain JSON error sent instead of SSE by %s", async provider => {
    const { calls } = mockFetch(() => jsonResponse({ error: { status: 402, message: "Payment required" } }));
    const entries = vault([provider, "fixture-a"], [provider, "fixture-b"]);
    await expect(routeRequest(request(true), entries, cfg({ routingRules: [{ provider, model: "fixture" }] })))
      .rejects.toMatchObject({ statusCode: 402, retryable: false, attempts: [{ ok: false, status: 402 }] });
    expect(calls).toHaveLength(1);
  });
});
