import { describe, it, expect } from "vitest";
import { routeRequest } from "../src/router.js";
import { mockFetch, sseBody, sseResponse, openaiChunk, userReq, cfg, vault, collect, accumulateToolCalls } from "./helpers.js";

const gem = vault(["Gemini", "AIza-test-key-0000000"]);

describe("Gemini OpenAI-compat normalisation (F)", () => {
  it("streamed tool_calls without index/id/type get index, id and type:function", async () => {
    mockFetch(() =>
      sseResponse(
        sseBody([
          openaiChunk({ choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ function: { name: "get_weather", arguments: '{"city":"Paris"}' } }] }, finish_reason: null }] }),
          openaiChunk({ choices: [{ index: 0, delta: { tool_calls: [{ function: { name: "get_time", arguments: '{"tz":"CET"}' } }] }, finish_reason: "stop" }] }),
          "[DONE]",
        ])
      )
    );
    const chunks = await collect((await routeRequest(userReq({ model: "gemini-2.5-flash", stream: true }), gem, cfg())) as AsyncGenerator<any>);

    const entries = chunks.flatMap((c) => (c.choices[0]?.delta as any)?.tool_calls ?? []);
    expect(entries).toHaveLength(2);
    for (const e of entries) {
      expect(typeof e.index).toBe("number");
      expect(e.id).toMatch(/\S/);
      expect(e.type).toBe("function");
    }
    expect(entries.map((e: any) => e.index)).toEqual([0, 1]);
    expect(entries[0].id).not.toBe(entries[1].id);

    const acc = accumulateToolCalls(chunks);
    expect(JSON.parse(acc[0].args)).toEqual({ city: "Paris" });
    // Gemini reports "stop" for tool calls; OpenAI clients expect "tool_calls".
    expect(chunks.find((c) => c.choices[0]?.finish_reason)?.choices[0].finish_reason).toBe("tool_calls");
  });

  it("spec-conformant streams (index present, args split across chunks) pass through untouched", async () => {
    mockFetch(() =>
      sseResponse(
        sseBody([
          openaiChunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "f", arguments: "" } }] }, finish_reason: null }] }),
          openaiChunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"a":' } }] }, finish_reason: null }] }),
          openaiChunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: "1}" } }] }, finish_reason: "tool_calls" }] }),
          "[DONE]",
        ])
      )
    );
    const chunks = await collect((await routeRequest(userReq({ stream: true }), vault(["OpenAI", "sk-1"]), cfg())) as AsyncGenerator<any>);
    const acc = accumulateToolCalls(chunks);
    expect(Object.keys(acc)).toEqual(["0"]);
    expect(acc[0]).toMatchObject({ id: "call_1", name: "f" });
    expect(JSON.parse(acc[0].args)).toEqual({ a: 1 });
  });

  it("handles CRLF-delimited SSE frames", async () => {
    mockFetch(() => sseResponse(sseBody([openaiChunk(), "[DONE]"]).replace(/\n/g, "\r\n")));
    const chunks = await collect((await routeRequest(userReq({ stream: true }), vault(["OpenAI", "sk-1"]), cfg())) as AsyncGenerator<any>);
    expect(chunks[0].choices[0].delta.content).toBe("hi");
  });
});

describe("parameter forwarding / mapping (F)", () => {
  const send = async (req: any, provider: string, key = "k-0000000") => {
    const { calls } = mockFetch(() => sseResponse(sseBody([openaiChunk(), "[DONE]"])));
    const gen = (await routeRequest({ ...req, stream: true }, vault([provider, key]), cfg())) as AsyncGenerator<any>;
    const chunks = await collect(gen);
    return { body: calls[0].body, meta: chunks[chunks.length - 1]._keyking };
  };

  it("forwards response_format, tools, tool_choice, temperature, max_tokens, stop untouched to OpenAI", async () => {
    const tools = [{ type: "function", function: { name: "f", parameters: { type: "object" } } }];
    const { body } = await send(
      userReq({ tools, tool_choice: "auto", temperature: 0.3, max_tokens: 50, stop: ["END"], response_format: { type: "json_object" } } as any),
      "OpenAI"
    );
    expect(body).toMatchObject({ tools, tool_choice: "auto", temperature: 0.3, max_tokens: 50, stop: ["END"], response_format: { type: "json_object" } });
  });

  it("OpenAI reasoning models: max_tokens → max_completion_tokens, unsupported sampling params dropped and reported", async () => {
    const { body, meta } = await send(userReq({ model: "o3-mini", max_tokens: 100, temperature: 0.2, top_p: 0.9 }), "OpenAI");
    expect(body.max_completion_tokens).toBe(100);
    expect(body.max_tokens).toBeUndefined();
    expect(body.temperature).toBeUndefined();
    expect(body.top_p).toBeUndefined();
    expect(meta.dropped_params).toEqual(expect.arrayContaining(["temperature", "top_p"]));
  });

  it("drops params a provider is documented to reject, and reports them", async () => {
    const { body, meta } = await send(
      userReq({ model: "command-r-plus", n: 2, logit_bias: { "1": 1 }, seed: 1 } as any),
      "Cohere"
    );
    expect(body.n).toBeUndefined();
    expect(body.logit_bias).toBeUndefined();
    expect(body.seed).toBe(1);
    expect(meta.dropped_params).toEqual(expect.arrayContaining(["n", "logit_bias"]));
  });

  it("Cohere uses its documented compatibility endpoint", async () => {
    const { calls } = mockFetch(() => sseResponse(sseBody([openaiChunk(), "[DONE]"])));
    await collect((await routeRequest(userReq({ model: "command-r-plus", stream: true }), vault(["Cohere", "co-key-0000"]), cfg())) as AsyncGenerator<any>);
    expect(calls[0].url).toBe("https://api.cohere.ai/compatibility/v1/chat/completions");
  });

  it("Gemini no longer has stream_options stripped but still drops its unsupported fields", async () => {
    const { body } = await send(userReq({ model: "gemini-2.5-flash", presence_penalty: 0.5, user: "u1" } as any), "Gemini", "AIza-test-key-0000000");
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body.presence_penalty).toBeUndefined();
    expect(body.user).toBeUndefined();
  });
});
