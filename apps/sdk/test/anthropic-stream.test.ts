import { describe, it, expect } from "vitest";
import { routeRequest } from "../src/router.js";
import { ProviderError } from "../src/types.js";
import { mockFetch, sseBody, sseResponse, controlledSSE, userReq, cfg, vault, collect, accumulateToolCalls } from "./helpers.js";

const start = (usage: Record<string, number> = { input_tokens: 25, output_tokens: 1 }) => ({
  event: "message_start",
  data: { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-3-7-sonnet-20250219", content: [], usage } },
});
const blockStart = (index: number, content_block: any) => ({ event: "content_block_start", data: { type: "content_block_start", index, content_block } });
const blockDelta = (index: number, delta: any) => ({ event: "content_block_delta", data: { type: "content_block_delta", index, delta } });
const blockStop = (index: number) => ({ event: "content_block_stop", data: { type: "content_block_stop", index } });
const msgDelta = (stop_reason: string, usage: Record<string, number> = { output_tokens: 15 }) => ({
  event: "message_delta",
  data: { type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage },
});
const stop = { event: "message_stop", data: { type: "message_stop" } };
const ping = { event: "ping", data: { type: "ping" } };

const run = async (events: any[], req = userReq({ model: "claude-3-5-sonnet", stream: true })) => {
  const m = mockFetch(() => sseResponse(sseBody(events)));
  const gen = (await routeRequest(req, vault(["Anthropic", "sk-ant-test"]), cfg())) as AsyncGenerator<any>;
  return { ...m, chunks: await collect(gen) };
};

describe("real Anthropic streaming (B)", () => {
  it("calls Anthropic with stream:true and translates text incrementally", async () => {
    const { calls, chunks } = await run([
      start(), ping,
      blockStart(0, { type: "text", text: "" }),
      blockDelta(0, { type: "text_delta", text: "Hel" }),
      blockDelta(0, { type: "text_delta", text: "lo" }),
      blockStop(0),
      msgDelta("end_turn"), stop,
    ]);
    expect(calls[0].body.stream).toBe(true);
    expect(calls[0].url).toContain("api.anthropic.com/v1/messages");

    expect(chunks[0].choices[0].delta.role).toBe("assistant");
    const text = chunks.map((c) => c.choices[0]?.delta?.content ?? "").join("");
    expect(text).toBe("Hello");
    // incremental: two separate content chunks, not one blob
    expect(chunks.filter((c) => c.choices[0]?.delta?.content).length).toBe(2);

    expect(chunks.find((c) => c.choices[0]?.finish_reason)?.choices[0].finish_reason).toBe("stop");
    const last = chunks[chunks.length - 1];
    expect(last.choices).toEqual([]);
    expect(last.usage).toEqual({ prompt_tokens: 25, completion_tokens: 15, total_tokens: 40 });
    expect(last._keyking).toMatchObject({ provider: "Anthropic", model: "claude-3-5-sonnet-20241022", requested_model: "claude-3-5-sonnet" });
    expect(chunks.every((c) => c.model === "claude-3-5-sonnet-20241022")).toBe(true);
  });

  it("yields a text delta while the Anthropic response is still open", async () => {
    const upstream = controlledSSE();
    const { calls } = mockFetch(() => upstream.response);
    upstream.push(sseBody([
      start(),
      blockStart(0, { type: "text", text: "" }),
      blockDelta(0, { type: "text_delta", text: "first" }),
    ]));

    const gen = await routeRequest(
      userReq({ model: "claude-3-5-sonnet", stream: true }),
      vault(["Anthropic", "sk-ant-test"]),
      cfg(),
    ) as AsyncGenerator;
    expect(calls[0].body.stream).toBe(true);
    expect((await gen.next()).value.choices[0].delta.role).toBe("assistant");
    expect((await gen.next()).value.choices[0].delta.content).toBe("first");
    expect(upstream.state.closed).toBe(false);

    upstream.push(sseBody([
      blockDelta(0, { type: "text_delta", text: " second" }),
      blockStop(0),
      msgDelta("end_turn"),
      stop,
    ]));
    upstream.close();
    const rest = await collect(gen);
    expect(rest.map((chunk) => chunk.choices[0]?.delta.content ?? "").join("")).toBe(" second");
  });

  it("two tool_use blocks → tool_calls deltas indexed 0,1 (tool calls only) that assemble into valid JSON", async () => {
    const { chunks } = await run([
      start(),
      blockStart(0, { type: "text", text: "" }),
      blockDelta(0, { type: "text_delta", text: "Checking." }),
      blockStop(0),
      blockStart(1, { type: "tool_use", id: "toolu_A", name: "get_weather", input: {} }),
      blockDelta(1, { type: "input_json_delta", partial_json: '{"city":' }),
      blockDelta(1, { type: "input_json_delta", partial_json: '"Paris"}' }),
      blockStop(1),
      blockStart(2, { type: "tool_use", id: "toolu_B", name: "get_time", input: {} }),
      blockDelta(2, { type: "input_json_delta", partial_json: '{"tz":"CET"}' }),
      blockStop(2),
      msgDelta("tool_use"), stop,
    ]);

    const firstToolChunk = chunks.find((c) => (c.choices[0]?.delta as any)?.tool_calls)!;
    expect((firstToolChunk.choices[0].delta as any).tool_calls[0]).toEqual({
      index: 0, id: "toolu_A", type: "function", function: { name: "get_weather", arguments: "" },
    });

    const calls = accumulateToolCalls(chunks);
    expect(Object.keys(calls)).toEqual(["0", "1"]);
    expect(calls[0]).toMatchObject({ id: "toolu_A", name: "get_weather", type: "function" });
    expect(calls[1]).toMatchObject({ id: "toolu_B", name: "get_time" });
    expect(JSON.parse(calls[0].args)).toEqual({ city: "Paris" });
    expect(JSON.parse(calls[1].args)).toEqual({ tz: "CET" });
    expect(chunks.find((c) => c.choices[0]?.finish_reason)?.choices[0].finish_reason).toBe("tool_calls");
  });

  it.each([
    ["end_turn", "stop"], ["tool_use", "tool_calls"], ["max_tokens", "length"], ["stop_sequence", "stop"],
  ])("maps stop_reason %s → finish_reason %s", async (reason, expected) => {
    const { chunks } = await run([start(), blockStart(0, { type: "text", text: "" }), blockDelta(0, { type: "text_delta", text: "x" }), msgDelta(reason), stop]);
    expect(chunks.find((c) => c.choices[0]?.finish_reason)?.choices[0].finish_reason).toBe(expected);
  });

  it("maps cache tokens into prompt_tokens_details; prompt_tokens includes cached + created input", async () => {
    const { chunks } = await run([
      start({ input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 100, cache_creation_input_tokens: 40 }),
      blockStart(0, { type: "text", text: "" }), blockDelta(0, { type: "text_delta", text: "x" }),
      msgDelta("end_turn", { output_tokens: 5 }), stop,
    ]);
    const usage = chunks[chunks.length - 1].usage;
    expect(usage).toEqual({
      prompt_tokens: 150,
      completion_tokens: 5,
      total_tokens: 155,
      prompt_tokens_details: { cached_tokens: 100, cache_creation_input_tokens: 40 },
    });
  });

  it("an `error` event mid-stream throws a typed ProviderError (not swallowed)", async () => {
    mockFetch(() =>
      sseResponse(sseBody([start(), blockStart(0, { type: "text", text: "" }), blockDelta(0, { type: "text_delta", text: "partial" }),
        { event: "error", data: { type: "error", error: { type: "overloaded_error", message: "Overloaded" } } }]))
    );
    const gen = (await routeRequest(userReq({ model: "claude-3-5-sonnet", stream: true }), vault(["Anthropic", "sk-ant-test"]), cfg())) as AsyncGenerator<any>;
    const err = await collect(gen).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.provider).toBe("Anthropic");
    expect(err.retryable).toBe(true);
    expect(err.message).toContain("Overloaded");
  });

  it("forwards tools and tool_choice on the streaming request", async () => {
    const { calls } = await run([start(), msgDelta("end_turn"), stop], userReq({
      model: "claude-3-5-sonnet", stream: true,
      tools: [{ type: "function", function: { name: "f", parameters: { type: "object" } } }],
      tool_choice: "required",
    }));
    expect(calls[0].body.tools[0].name).toBe("f");
    expect(calls[0].body.tool_choice).toEqual({ type: "any" });
  });
});
