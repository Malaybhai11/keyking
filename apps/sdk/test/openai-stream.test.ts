import { describe, it, expect, afterEach } from "vitest";
import { routeRequest } from "../src/router.js";
import { mockFetch, sseBody, sseResponse, openaiChunk, userReq, cfg, vault, collect } from "./helpers.js";

const finish = openaiChunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
const usageChunk = openaiChunk({
  choices: [],
  usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18, prompt_tokens_details: { cached_tokens: 4 } },
});

const stream = async (req = userReq({ stream: true }), v = vault(["OpenAI", "sk-test-openai"]), c = cfg()) =>
  (await routeRequest(req, v, c)) as AsyncGenerator<any>;

describe("OpenAI-compatible streaming usage (A)", () => {
  it("sends stream_options.include_usage and ends with a usage chunk carrying _keyking", async () => {
    const { calls } = mockFetch(() =>
      sseResponse(sseBody([openaiChunk(), finish, usageChunk, "[DONE]"]))
    );
    const chunks = await collect(await stream());

    expect(calls[0].body.stream).toBe(true);
    expect(calls[0].body.stream_options).toEqual({ include_usage: true });

    const last = chunks[chunks.length - 1];
    expect(last.usage).toEqual({
      prompt_tokens: 11,
      completion_tokens: 7,
      total_tokens: 18,
      prompt_tokens_details: { cached_tokens: 4 },
    });
    expect(last._keyking).toMatchObject({
      provider: "OpenAI",
      model: "gpt-4o",
      requested_model: "gpt-4o",
      fallback: false,
    });
    expect(last._keyking.attempts).toEqual([expect.objectContaining({ provider: "OpenAI", model: "gpt-4o", ok: true })]);
    expect(typeof last._keyking.latency_ms).toBe("number");
    expect(typeof last._keyking.ttfb_ms).toBe("number");
    expect(last._keyking.usage_missing).toBeUndefined();
  });

  it("every chunk reports the model actually used, not the upstream alias", async () => {
    mockFetch(() => sseResponse(sseBody([openaiChunk(), finish, usageChunk, "[DONE]"])));
    const chunks = await collect(await stream());
    expect(chunks.every((c) => c.model === "gpt-4o")).toBe(true);
  });

  it("keeps a caller-supplied stream_options untouched", async () => {
    const { calls } = mockFetch(() => sseResponse(sseBody([openaiChunk(), finish, "[DONE]"])));
    await collect(await stream(userReq({ stream: true, stream_options: { include_usage: false } } as any)));
    expect(calls[0].body.stream_options).toEqual({ include_usage: false });
  });

  it("does not send stream_options to a provider flagged as rejecting it (Mistral, Cohere)", async () => {
    const { calls } = mockFetch(() => sseResponse(sseBody([openaiChunk(), finish, "[DONE]"])));
    await collect(await stream(userReq({ model: "mistral-large-latest", stream: true }), vault(["Mistral", "m-key-1234"])));
    expect(calls[0].body.stream_options).toBeUndefined();
  });

  it("sends stream_options to Gemini's OpenAI-compat endpoint", async () => {
    const { calls } = mockFetch(() => sseResponse(sseBody([openaiChunk(), finish, "[DONE]"])));
    await collect(await stream(userReq({ model: "gemini-2.5-flash", stream: true }), vault(["Gemini", "AIza-test-key-000"])));
    expect(calls[0].body.stream_options).toEqual({ include_usage: true });
  });

  it("is not sent on non-stream requests", async () => {
    const { calls } = mockFetch(() => new Response("{}", { status: 200 }));
    await routeRequest(userReq(), vault(["OpenAI", "sk-test-openai"]), cfg()).catch(() => {});
    expect(calls[0].body.stream_options).toBeUndefined();
  });

  it("retries the same route once without stream_options if the provider rejects it (not a fallback)", async () => {
    const { calls } = mockFetch((c) =>
      c.body.stream_options
        ? new Response(JSON.stringify({ error: { message: "Unknown parameter: stream_options" } }), { status: 400 })
        : sseResponse(sseBody([openaiChunk(), finish, "[DONE]"]))
    );
    const chunks = await collect(await stream(userReq({ stream: true }), vault(["OpenAI", "sk-a"], ["Groq", "gsk-b"])));
    expect(calls).toHaveLength(2);
    expect(calls[1].url).toBe(calls[0].url);
    expect(calls[1].body.stream_options).toBeUndefined();
    expect(chunks[chunks.length - 1]._keyking.fallback).toBe(false);
  });

  it("does not invent usage: usage stays undefined and usage_missing is set", async () => {
    mockFetch(() => sseResponse(sseBody([openaiChunk(), finish, "[DONE]"])));
    const chunks = await collect(await stream());
    const last = chunks[chunks.length - 1];
    expect(last.usage).toBeUndefined();
    expect(last._keyking.usage_missing).toBe(true);
    expect(chunks.some((c) => c.usage !== undefined && c.usage !== null)).toBe(false);
  });

  it("reads Groq's x_groq.usage when top-level usage is absent", async () => {
    mockFetch(() =>
      sseResponse(
        sseBody([
          openaiChunk(),
          { ...finish, x_groq: { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } } },
          "[DONE]",
        ])
      )
    );
    const chunks = await collect(await stream(userReq({ model: "llama-3.3-70b-versatile", stream: true }), vault(["Groq", "gsk-x"])));
    expect(chunks[chunks.length - 1].usage).toEqual({ prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 });
  });

  it("a finish chunk that already carries usage (DeepSeek/Mistral style) is delivered last, with _keyking", async () => {
    mockFetch(() =>
      sseResponse(sseBody([openaiChunk(), { ...finish, usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }, "[DONE]"]))
    );
    const chunks = await collect(await stream());
    const last = chunks[chunks.length - 1];
    expect(last.choices[0]?.finish_reason).toBe("stop");
    expect(last.usage?.total_tokens).toBe(2);
    expect(last._keyking.provider).toBe("OpenAI");
    expect(chunks.filter((c) => c._keyking).length).toBeLessThanOrEqual(2); // first + final
  });

  it("non-stream responses carry _keyking, usage_missing when absent, and keep _keyking_provider", async () => {
    mockFetch(() =>
      new Response(
        JSON.stringify({ id: "x", object: "chat.completion", created: 1, model: "gpt-4o-2024-08-06", choices: [{ index: 0, message: { role: "assistant", content: "yo" }, finish_reason: "stop" }] }),
        { status: 200 }
      )
    );
    const res: any = await routeRequest(userReq(), vault(["OpenAI", "sk-test-openai"]), cfg());
    expect(res._keyking_provider).toBe("OpenAI");
    expect(res._keyking).toMatchObject({ provider: "OpenAI", model: "gpt-4o", requested_model: "gpt-4o", fallback: false, usage_missing: true });
    expect(typeof res._keyking.latency_ms).toBe("number");
  });
});
