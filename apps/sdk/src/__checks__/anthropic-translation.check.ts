/**
 * Standalone check for the Anthropic-format translation fixes (bugs S1, S2, S7, S13).
 *
 * Not a unit-test-framework file (the repo has none). Build the package first
 * (`npm run build`) then run the emitted JS:
 *
 *   node dist/__checks__/anthropic-translation.check.js
 *
 * Prints PASS/FAIL lines and exits non-zero if any assertion fails.
 */

import { toAnthropicRequest, fromAnthropicResponse, parseAnthropicSSE } from "../router.js";
import type { ChatCompletionRequest, ChatCompletionChunk } from "../types.js";

let failures = 0;

function check(name: string, cond: boolean, detail?: string): void {
  if (cond) {
    console.log(`PASS ${name}`);
  } else {
    failures++;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

// ─── (1) toAnthropicRequest: tools + tool_choice + tool_calls history + tool result ──

const req: ChatCompletionRequest = {
  model: "gpt-4o",
  messages: [
    { role: "system", content: "You are a weather bot." },
    { role: "system", content: "Be terse." },
    { role: "user", content: "Weather in Paris and London?" },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Paris"}' } },
        { id: "call_2", type: "function", function: { name: "get_weather", arguments: "not-json" } },
      ],
    },
    { role: "tool", tool_call_id: "call_1", content: "Paris: sunny 25C" },
    { role: "tool", tool_call_id: "call_2", content: "London: rain 14C" },
  ],
  tools: [
    {
      type: "function",
      function: {
        name: "get_weather",
        description: "Get weather for a city",
        parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
      },
    },
  ],
  tool_choice: "required",
};

const body = toAnthropicRequest(req);
const dump = JSON.stringify(body, null, 2);

check("system extracted to top-level", body.system === "You are a weather bot.\nBe terse.", dump);
check("tools translated to Anthropic shape",
  Array.isArray(body.tools) &&
  body.tools.length === 1 &&
  body.tools[0].name === "get_weather" &&
  body.tools[0].description === "Get weather for a city" &&
  !!body.tools[0].input_schema &&
  (body.tools[0].input_schema as any).type === "object" &&
  !("function" in (body.tools[0] as any)),
  dump);
check('tool_choice "required" → {type:"any"}',
  JSON.stringify(body.tool_choice) === JSON.stringify({ type: "any" }), dump);

const assistantMsg = body.messages.find((m) => m.role === "assistant");
const assistantBlocks = Array.isArray(assistantMsg?.content) ? (assistantMsg!.content as any[]) : [];
const toolUse = assistantBlocks.filter((b) => b.type === "tool_use");
check("assistant message carries tool_use blocks",
  toolUse.length === 2 &&
  toolUse[0].id === "call_1" &&
  toolUse[0].name === "get_weather" &&
  JSON.stringify(toolUse[0].input) === JSON.stringify({ city: "Paris" }),
  dump);
check("unparseable tool arguments fall back to {}",
  JSON.stringify(toolUse[1].input) === "{}", dump);

const lastMsg = body.messages[body.messages.length - 1];
const lastBlocks = Array.isArray(lastMsg.content) ? (lastMsg.content as any[]) : [];
const toolResults = lastBlocks.filter((b) => b.type === "tool_result");
check("tool results merged into one trailing user message",
  lastMsg.role === "user" &&
  toolResults.length === 2 &&
  toolResults[0].tool_use_id === "call_1" &&
  toolResults[0].content === "Paris: sunny 25C" &&
  toolResults[1].tool_use_id === "call_2",
  dump);

let consecutive = false;
for (let i = 1; i < body.messages.length; i++) {
  if (body.messages[i].role === body.messages[i - 1].role) consecutive = true;
}
check("no consecutive same-role messages", !consecutive,
  body.messages.map((m) => m.role).join(","));

check("no system message left in messages array",
  !body.messages.some((m) => (m.role as string) === "system"), dump);

// ─── fromAnthropicResponse: tool_use blocks → OpenAI tool_calls ──

const oai = fromAnthropicResponse({
  id: "msg_x",
  type: "message",
  role: "assistant",
  model: "claude-3-5-sonnet-20241022",
  content: [
    { type: "text", text: "Let me check." },
    { type: "tool_use", id: "toolu_1", name: "get_weather", input: { city: "Paris" } },
  ],
  stop_reason: "tool_use",
  stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 5 },
});
check("fromAnthropicResponse maps tool_use → tool_calls",
  oai.choices[0].finish_reason === "tool_calls" &&
  !!oai.choices[0].message.tool_calls &&
  oai.choices[0].message.tool_calls![0].id === "toolu_1" &&
  oai.choices[0].message.tool_calls![0].function.name === "get_weather" &&
  oai.choices[0].message.tool_calls![0].function.arguments === '{"city":"Paris"}',
  JSON.stringify(oai));

// ─── (2) parseAnthropicSSE: synthetic error event must not be swallowed ──

function sseResponse(text: string): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
  return new Response(stream);
}

async function run(): Promise<void> {
  // 2a: error event surfaces as a throw
  const errStream = sseResponse(
    'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n'
  );
  let threw = false;
  let sawChunkBeforeThrow = false;
  try {
    for await (const _c of parseAnthropicSSE(errStream, "claude-3-5-sonnet-20241022", "Anthropic")) {
      sawChunkBeforeThrow = true;
    }
  } catch (e) {
    threw = true;
    check("SSE error event surfaces (not silently swallowed)",
      e instanceof Error && /Overloaded/.test((e as Error).message),
      (e as Error).message);
  }
  if (!threw) {
    check("SSE error event surfaces (not silently swallowed)", false,
      `generator completed without throwing (yielded chunk: ${sawChunkBeforeThrow})`);
  }

  // 2b: stream that closes without message_stop still yields a terminal chunk
  const truncated = sseResponse(
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1"}}\n\n' +
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}\n\n'
  );
  const chunks: ChatCompletionChunk[] = [];
  for await (const c of parseAnthropicSSE(truncated, "claude-3-5-sonnet-20241022", "Anthropic")) {
    chunks.push(c);
  }
  const last = chunks[chunks.length - 1];
  check("terminal chunk guaranteed on unclean close",
    chunks.length >= 2 && last.choices[0].finish_reason !== null,
    JSON.stringify(chunks));
  check("streaming path preserves _keyking_provider (S13)",
    chunks.every((c) => c._keyking_provider === "Anthropic"),
    JSON.stringify(chunks.map((c) => c._keyking_provider)));

  // 2c: clean stream maps message_delta.stop_reason
  const clean = sseResponse(
    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}\n\n' +
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"}}\n\n' +
      'event: message_stop\ndata: {"type":"message_stop"}\n\n'
  );
  const cleanChunks: ChatCompletionChunk[] = [];
  for await (const c of parseAnthropicSSE(clean, "m", "Anthropic")) cleanChunks.push(c);
  check("message_delta stop_reason tool_use → finish_reason tool_calls",
    cleanChunks.some((c) => c.choices[0].finish_reason === "tool_calls"),
    JSON.stringify(cleanChunks));

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((e) => {
  console.error("check script crashed:", e);
  process.exit(1);
});
