import { describe, it, expect } from "vitest";
import { resolveProvider, toAnthropicRequest, fromAnthropicResponse } from "../src/router.js";
import { userReq } from "./helpers.js";

const tools = [{ type: "function" as const, function: { name: "get_weather", description: "Weather", parameters: { type: "object", properties: { city: { type: "string" } } } } }];

describe("default provider routing", () => {
  it.each([
    ["gpt-5", "OpencodeZen"],
    ["GPT-5-mini", "OpencodeZen"],
    ["gpt-5.5", "Lumos"],
    ["gpt-4o", "OpenAI"],
  ])("routes %s to %s", (model, provider) => {
    expect(resolveProvider(model)).toBe(provider);
  });
});

describe("toAnthropicRequest audit (B)", () => {
  it("extracts system, maps tools, tool_choice, assistant tool_calls history and tool results", () => {
    const body = toAnthropicRequest(
      userReq({
        model: "claude-3-5-sonnet",
        messages: [
          { role: "system", content: "Be terse." },
          { role: "user", content: "Weather in Paris?" },
          { role: "assistant", content: "Let me look.", tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Paris"}' } }] },
          { role: "tool", tool_call_id: "call_1", content: "sunny" },
        ],
        tools,
        tool_choice: { type: "function", function: { name: "get_weather" } },
      }),
      true
    );
    expect(body.system).toBe("Be terse.");
    expect(body.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(body.messages[1].content).toEqual([
      { type: "text", text: "Let me look." },
      { type: "tool_use", id: "call_1", name: "get_weather", input: { city: "Paris" } },
    ]);
    expect(body.messages[2].content).toEqual([{ type: "tool_result", tool_use_id: "call_1", content: "sunny" }]);
    expect(body.tools).toEqual([{ name: "get_weather", description: "Weather", input_schema: tools[0].function.parameters }]);
    expect(body.tool_choice).toEqual({ type: "tool", name: "get_weather" });
    expect(body.stream).toBe(true);
  });

  it("routes the legacy Sonnet 4 alias to Anthropic's supported replacement", () => {
    expect(toAnthropicRequest(userReq({ model: "claude-sonnet-4" })).model).toBe("claude-sonnet-4-6");
    expect(toAnthropicRequest(userReq({ model: "claude-sonnet-5" })).model).toBe("claude-sonnet-5");
  });

  it("always sets max_tokens (Anthropic requires it); honours the caller's value", () => {
    expect(toAnthropicRequest(userReq({ model: "claude-3-5-sonnet" })).max_tokens).toBeGreaterThan(0);
    expect(toAnthropicRequest(userReq({ model: "claude-3-5-sonnet", max_tokens: 77 })).max_tokens).toBe(77);
  });

  it.each([
    ["auto", { type: "auto" }],
    ["required", { type: "any" }],
    ["none", { type: "none" }],
  ])("tool_choice %s → %j", (tc, expected) => {
    expect(toAnthropicRequest(userReq({ model: "claude-3-5-sonnet", tools, tool_choice: tc as any })).tool_choice).toEqual(expected);
  });

  it("clamps OpenAI's 0-2 temperature into Anthropic's 0-1 and never sends temperature together with top_p", () => {
    const body = toAnthropicRequest(userReq({ model: "claude-3-5-sonnet", temperature: 1.7, top_p: 0.9 }));
    expect(body.temperature).toBe(1);
    expect(body.top_p).toBeUndefined();
    expect(toAnthropicRequest(userReq({ model: "claude-3-5-sonnet", top_p: 0.9 })).top_p).toBe(0.9);
  });

  it("maps stop → stop_sequences and json_schema response_format → system instruction carrying the schema", () => {
    const body = toAnthropicRequest(
      userReq({ model: "claude-3-5-sonnet", stop: "END", response_format: { type: "json_schema", json_schema: { name: "x", schema: { type: "object", properties: { a: { type: "number" } } } } } } as any)
    );
    expect(body.stop_sequences).toEqual(["END"]);
    expect(body.system).toContain("JSON");
    expect(body.system).toContain('"a"');
  });
});

describe("fromAnthropicResponse audit (B)", () => {
  const base = { id: "msg_1", type: "message", role: "assistant", model: "claude-3-7-sonnet-20250219", stop_sequence: null } as const;

  it("returns tool_calls and finish_reason tool_calls on non-stream responses", () => {
    const r = fromAnthropicResponse({
      ...base, stop_reason: "tool_use", usage: { input_tokens: 3, output_tokens: 4 },
      content: [{ type: "tool_use", id: "t1", name: "f", input: { a: 1 } }],
    });
    expect(r.choices[0].finish_reason).toBe("tool_calls");
    expect(r.choices[0].message.content).toBeNull();
    expect(r.choices[0].message.tool_calls).toEqual([{ id: "t1", type: "function", function: { name: "f", arguments: '{"a":1}' } }]);
  });

  it("maps cache usage and folds cached input into prompt_tokens", () => {
    const r = fromAnthropicResponse({
      ...base, stop_reason: "end_turn", content: [{ type: "text", text: "hi" }],
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 40 },
    });
    expect(r.usage).toEqual({
      prompt_tokens: 150, completion_tokens: 5, total_tokens: 155,
      prompt_tokens_details: { cached_tokens: 100, cache_creation_input_tokens: 40 },
    });
  });

  it("without cache fields the usage shape is exactly the 3.0.x shape", () => {
    const r = fromAnthropicResponse({ ...base, stop_reason: "end_turn", content: [{ type: "text", text: "hi" }], usage: { input_tokens: 2, output_tokens: 3 } });
    expect(r.usage).toEqual({ prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 });
  });
});
