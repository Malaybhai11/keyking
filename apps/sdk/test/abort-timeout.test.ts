import { describe, it, expect, vi } from "vitest";
import { routeRequest } from "../src/router.js";
import { ProviderError } from "../src/types.js";
import { mockFetch, sseBody, openaiChunk, userReq, cfg, vault, controlledSSE, collect, sleep, jsonResponse } from "./helpers.js";

const one = vault(["OpenAI", "sk-openai-1"]);
const usage = openaiChunk({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } });

describe("cancellation (E)", () => {
  it("signal.abort() mid-stream cancels upstream, ends the generator, and fires onComplete once", async () => {
    const up = controlledSSE();
    const { calls } = mockFetch(() => up.response);
    const onComplete = vi.fn();
    const ac = new AbortController();
    up.push(sseBody([openaiChunk()])); // create() resolves once the first chunk has arrived
    const gen = (await routeRequest(userReq({ stream: true }), one, cfg(), { signal: ac.signal, onComplete })) as AsyncGenerator<any>;
    expect((await gen.next()).done).toBe(false);

    ac.abort();
    expect(await gen.next()).toEqual({ value: undefined, done: true });
    expect(calls[0].signal!.aborted).toBe(true);
    expect(up.state.cancelled).toBe(true);
    await gen.next();
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][0]).toMatchObject({ provider: "OpenAI", model: "gpt-4o", requested_model: "gpt-4o", aborted: true });
    expect(onComplete.mock.calls[0][0].error).toBeDefined();
  });

  it("aborting with nobody reading still cleans up and fires onComplete", async () => {
    const up = controlledSSE();
    mockFetch(() => up.response);
    const onComplete = vi.fn();
    const ac = new AbortController();
    up.push(sseBody([openaiChunk()]));
    await routeRequest(userReq({ stream: true }), one, cfg(), { signal: ac.signal, onComplete });
    ac.abort();
    await sleep(10);
    expect(up.state.cancelled).toBe(true);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("an already-aborted signal never hits the network and still calls onComplete once", async () => {
    const { calls } = mockFetch(() => jsonResponse({}));
    const onComplete = vi.fn();
    const ac = new AbortController();
    ac.abort();
    await expect(routeRequest(userReq(), one, cfg(), { signal: ac.signal, onComplete })).rejects.toBeDefined();
    expect(calls).toHaveLength(0);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("aborting while waiting for headers cancels fetch and rejects", async () => {
    const { calls } = mockFetch((c) => new Promise((_, rej) => c.signal!.addEventListener("abort", () => rej(new DOMException("x", "AbortError")))));
    const onComplete = vi.fn();
    const ac = new AbortController();
    const p = routeRequest(userReq({ stream: true }), one, cfg(), { signal: ac.signal, onComplete });
    await sleep(10);
    ac.abort();
    await expect(p).rejects.toBeDefined();
    expect(calls[0].signal!.aborted).toBe(true);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("break out of for-await → return() cancels the reader and fires onComplete once", async () => {
    const up = controlledSSE();
    mockFetch(() => up.response);
    const onComplete = vi.fn();
    up.push(sseBody([openaiChunk(), openaiChunk()]));
    const gen = (await routeRequest(userReq({ stream: true }), one, cfg(), { onComplete })) as AsyncGenerator<any>;
    for await (const _ of gen) break;
    expect(up.state.cancelled).toBe(true);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][0].aborted).toBe(true);
  });

  it("return() before the first next() still cleans up (unstarted-generator trap)", async () => {
    const up = controlledSSE();
    mockFetch(() => up.response);
    const onComplete = vi.fn();
    up.push(sseBody([openaiChunk()]));
    const gen = (await routeRequest(userReq({ stream: true }), one, cfg(), { onComplete })) as AsyncGenerator<any>;
    await gen.return(undefined);
    expect(up.state.cancelled).toBe(true);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("onComplete fires exactly once on a normal finish, with usage, attempts and latency", async () => {
    const up = controlledSSE();
    mockFetch(() => up.response);
    const onComplete = vi.fn();
    up.push(sseBody([openaiChunk(), usage, "[DONE]"]));
    up.close();
    const gen = (await routeRequest(userReq({ stream: true }), one, cfg(), { onComplete })) as AsyncGenerator<any>;
    await collect(gen);
    await gen.next();
    await gen.return(undefined);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][0]).toMatchObject({
      provider: "OpenAI", model: "gpt-4o", requested_model: "gpt-4o",
      usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
      attempts: [expect.objectContaining({ ok: true })],
    });
    expect(typeof onComplete.mock.calls[0][0].latency_ms).toBe("number");
    expect(onComplete.mock.calls[0][0].error).toBeUndefined();
  });

  it("onComplete fires once with `error` when every route fails; config and per-request callbacks both fire", async () => {
    mockFetch(() => new Response("bad", { status: 401 }));
    const fromConfig = vi.fn();
    const fromRequest = vi.fn();
    await routeRequest(userReq(), one, cfg({ onComplete: fromConfig }), { onComplete: fromRequest }).catch(() => {});
    for (const fn of [fromConfig, fromRequest]) {
      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn.mock.calls[0][0]).toMatchObject({ requested_model: "gpt-4o", error: expect.objectContaining({ status: 401 }) });
    }
  });

  it("a throwing onComplete never breaks the response", async () => {
    mockFetch(() => jsonResponse({ id: "x", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    const res: any = await routeRequest(userReq(), one, cfg(), { onComplete: () => { throw new Error("billing db down"); } });
    expect(res.choices[0].message.content).toBe("ok");
  });
});

describe("timeouts (E)", () => {
  it("idle timeout fires when upstream stalls after the first chunk", async () => {
    const up = controlledSSE();
    const { calls } = mockFetch(() => up.response);
    const onComplete = vi.fn();
    up.push(sseBody([openaiChunk()]));
    const gen = (await routeRequest(userReq({ stream: true }), one, cfg(), { idleTimeoutMs: 60, onComplete })) as AsyncGenerator<any>;
    await gen.next();
    const err: any = await gen.next().catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.kind).toBe("timeout");
    expect(err.retryable).toBe(true);
    expect(up.state.cancelled).toBe(true);
    expect(calls[0].signal!.aborted).toBe(true);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][0].error).toMatchObject({ code: "PROVIDER_ERROR" });
  });

  it("a long, healthy stream is NOT cut off by timeout / timeoutMs (no total-duration limit)", async () => {
    const up = controlledSSE();
    mockFetch(() => up.response);
    up.push(sseBody([openaiChunk({ choices: [{ index: 0, delta: { content: "0" }, finish_reason: null }] })]));
    const gen = (await routeRequest(userReq({ stream: true }), one, cfg({ timeout: 80 }), { timeoutMs: 80, idleTimeoutMs: 120 })) as AsyncGenerator<any>;
    (async () => {
      for (let i = 1; i <= 12; i++) {
        await sleep(30);
        up.push(sseBody([openaiChunk({ choices: [{ index: 0, delta: { content: String(i) }, finish_reason: null }] })]));
      }
      up.push(sseBody([usage, "[DONE]"]));
      up.close();
    })();
    const started = Date.now();
    const chunks = await collect(gen);
    expect(Date.now() - started).toBeGreaterThan(300); // well past every configured limit
    expect(chunks.filter((c) => c.choices[0]?.delta?.content).length).toBe(13);
    expect(chunks[chunks.length - 1].usage?.total_tokens).toBe(3);
  });

  it("`timeout` still bounds non-stream calls (including reading the body)", async () => {
    mockFetch((c) => new Promise((_, rej) => c.signal!.addEventListener("abort", () => rej(new DOMException("x", "AbortError")))));
    const err: any = await routeRequest(userReq(), one, cfg({ timeout: 50 })).catch((e) => e);
    expect(err.errors?.[0]?.kind ?? err.kind).toBe("timeout");
  });

  it("non-stream: a stalled body is also cut off by `timeout`", async () => {
    const up = controlledSSE();
    mockFetch(() => up.response);
    const err: any = await routeRequest(userReq(), one, cfg({ timeout: 50 })).catch((e) => e);
    expect(err.errors?.[0]?.kind ?? err.kind).toBe("timeout");
    expect(up.state.cancelled).toBe(true);
  });
});
