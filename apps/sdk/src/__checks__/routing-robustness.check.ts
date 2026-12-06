/**
 * Standalone check for the Tier-1 routing robustness work:
 *   - Retry-After honoured on 429
 *   - per-model lockout (429/404 on one model doesn't sideline the key)
 *   - pure isAvailable() + single HalfOpen probe
 *   - jittered, kind-aware circuit-breaker cooldowns
 *   - QuotaMap.sortKeys is a real total order
 *   - getFallbackProviders puts vault providers first
 *   - toAnthropicRequest maps response_format json → system instruction
 *   - routeRequest surfaces structured `_keyking` metadata (+ on first and final stream chunks)
 *
 * No unit-test framework in this repo. Build first (`npm run build`) then:
 *   node dist/__checks__/routing-robustness.check.js
 */

import {
  CircuitBreaker,
  QuotaMap,
  parseRetryAfter,
} from "../quota.js";
import {
  getFallbackProviders,
  classifyHttpFailure,
  toAnthropicRequest,
  routeRequest,
} from "../router.js";
import type { ChatCompletionRequest, ChatCompletionChunk, VaultEntry } from "../types.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string): void {
  if (cond) console.log(`PASS ${name}`);
  else { failures++; console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`); }
}

async function run(): Promise<void> {

// ── parseRetryAfter ─────────────────────────────────────────────────────────
check("parseRetryAfter delta-seconds", parseRetryAfter("2") === 2000);
check("parseRetryAfter missing → undefined", parseRetryAfter(null) === undefined);
check("parseRetryAfter http-date ~", (() => {
  const ms = parseRetryAfter(new Date(Date.now() + 5000).toUTCString());
  return typeof ms === "number" && ms > 1000 && ms <= 5000;
})());

// ── classifyHttpFailure ─────────────────────────────────────────────────────
check("classify 401 → auth", classifyHttpFailure(401, "") === "auth");
check("classify 429 → ratelimit", classifyHttpFailure(429, "") === "ratelimit");
check("classify 503 → server", classifyHttpFailure(503, "") === "server");
check("classify 404 → model", classifyHttpFailure(404, "") === "model");
check(
  "classify 400 'model does not exist' → model",
  classifyHttpFailure(400, `{"error":{"message":"The model 'x' does not exist"}}`) === "model"
);
check("classify 400 generic → client", classifyHttpFailure(400, "bad json") === "client");

// ── CircuitBreaker: Retry-After honoured ────────────────────────────────────
{
  const cb = new CircuitBreaker();
  cb.recordFailure("k1", "ratelimit", 1200);
  check("ratelimit w/ Retry-After: key unavailable now", cb.isAvailable("k1") === false);
  // Simulate time passing past the (jittered ~1.2s) window.
  const st: any = (cb as any).states.get("k1");
  check("ratelimit cooldown ≈ Retry-After (not fixed 60s)", st.failureDuration === 1200);
}

// ── CircuitBreaker: kind-aware base cooldowns ───────────────────────────────
{
  const cb = new CircuitBreaker();
  cb.recordFailure("t", "timeout");
  cb.recordFailure("a", "auth");
  const timeoutMs = (cb as any).states.get("t").failureDuration;
  const authMs = (cb as any).states.get("a").failureDuration;
  check("timeout cools briefly (≤ 10s)", timeoutMs <= 10_000, String(timeoutMs));
  check("auth cools for minutes (≥ 60s)", authMs >= 60_000, String(authMs));
}

// ── CircuitBreaker: isAvailable is pure; probe transitions once ─────────────
{
  const cb = new CircuitBreaker();
  cb.trip("p", -1); // already elapsed
  const before = JSON.stringify((cb as any).states.get("p"));
  const avail = cb.isAvailable("p");
  const after = JSON.stringify((cb as any).states.get("p"));
  check("isAvailable() does not mutate state", before === after && avail === true);
  const probed = cb.probe("p");
  check("probe() flips elapsed-Open → HalfOpen and allows", probed === true &&
    (cb as any).states.get("p").status === "HalfOpen");
}

// ── CircuitBreaker: per-model lockout ──────────────────────────────────────
{
  const cb = new CircuitBreaker();
  cb.lockModel("key9", "gpt-4o", 5000);
  check("model locked for that pair", cb.isModelLocked("key9", "gpt-4o") === true);
  check("same key, different model still free", cb.isModelLocked("key9", "claude-3-5-sonnet") === false);
  check("key breaker itself untouched by model lock", cb.isAvailable("key9") === true);
}

// ── QuotaMap.sortKeys total order ─────────────────────────────────────────
{
  const qm = new QuotaMap();
  qm.update("a", { provider: "OpenAI", remaining_requests: 0, last_updated: 0 });
  qm.update("b", { provider: "OpenAI", remaining_requests: 0, last_updated: 0 });
  qm.update("c", { provider: "OpenAI", remaining_tokens: 500, last_updated: 0 });
  qm.update("d", { provider: "OpenAI", remaining_tokens: 5000, last_updated: 0 });
  const sorted = qm.sortKeys(["a", "b", "c", "d"]);
  check("sortKeys: headroom first, exhausted last", sorted[0] === "d" && sorted[3] !== "d" &&
    (sorted[2] === "a" || sorted[2] === "b") && (sorted[3] === "a" || sorted[3] === "b"),
    JSON.stringify(sorted));
  // Deterministic + stable regardless of input order.
  check("sortKeys stable across input permutations",
    JSON.stringify(qm.sortKeys(["d", "c", "b", "a"])) === JSON.stringify(sorted));
}

// ── getFallbackProviders: vault providers first ───────────────────────────
{
  const order = getFallbackProviders("OpenAI", ["DeepSeek", "Mistral"]);
  const iDeep = order.indexOf("DeepSeek");
  const iMistral = order.indexOf("Mistral");
  const iCohere = order.indexOf("Cohere"); // curated-only, not in vault
  check("vault providers appear", iDeep >= 0 && iMistral >= 0);
  check("vault providers precede curated-only ones", Math.max(iDeep, iMistral) < iCohere,
    JSON.stringify(order.slice(0, 8)));
  check("primary not in fallback list", order.indexOf("OpenAI") === -1);
}

// ── toAnthropicRequest: response_format json → system nudge ───────────────
{
  const r = toAnthropicRequest({
    model: "claude-3-5-sonnet",
    messages: [{ role: "user", content: "give me json" }],
    response_format: { type: "json_object" },
  } as ChatCompletionRequest);
  check("json mode injects a system instruction", !!r.system && /json/i.test(r.system));
}

// ── routeRequest: structured _keyking metadata + model-lock cascade ───────
{
  const realFetch = globalThis.fetch;
  const calls: string[] = [];
  // OpenAI 404s the model; DeepSeek succeeds.
  globalThis.fetch = (async (url: any, init: any) => {
    const body = JSON.parse(init.body);
    calls.push(`${url}::${body.model}`);
    if (String(url).includes("openai.com")) {
      return new Response(JSON.stringify({ error: { message: "model 'x' does not exist" } }), { status: 404 });
    }
    return new Response(JSON.stringify({
      id: "cmpl-1", object: "chat.completion", created: 0, model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as any;

  const vault: VaultEntry[] = [
    { provider: "OpenAI", key: "sk-openai" },
    { provider: "DeepSeek", key: "sk-deepseek" },
  ];
  const cb = new CircuitBreaker();
  try {
    const res: any = await routeRequest(
      { model: "gpt-4o", messages: [{ role: "user", content: "hey" }] } as ChatCompletionRequest,
      vault,
      { timeout: 5000, maxRetries: 0, debug: false, circuitBreaker: cb, quotaMap: new QuotaMap() }
    );
    check("routeRequest cascaded past the 404 model to DeepSeek", res._keyking?.provider === "DeepSeek",
      JSON.stringify(res._keyking));
    check("_keyking.attempts records the failed OpenAI attempt first",
      res._keyking.attempts.length === 2 && res._keyking.attempts[0].provider === "OpenAI" &&
      res._keyking.attempts[0].statusCode === 404);
    check("_keyking.latencyMs is a number", typeof res._keyking.latencyMs === "number");
    check("404-model did NOT trip the OpenAI key breaker", cb.isAvailable("sk-openai") === true);
    check("404-model DID lock the (key, model) pair", cb.isModelLocked("sk-openai", "gpt-4o") === true);
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ── routeRequest: streaming carries _keyking on the first and final chunks ─────
{
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    const sse =
      `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta: { content: "a" }, finish_reason: null }] })}\n\n` +
      `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n` +
      `data: [DONE]\n\n`;
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as any;
  try {
    const gen = (await routeRequest(
      { model: "gpt-4o", messages: [{ role: "user", content: "x" }], stream: true } as ChatCompletionRequest,
      [{ provider: "OpenAI", key: "sk" }],
      { timeout: 5000, maxRetries: 0, debug: false, circuitBreaker: new CircuitBreaker(), quotaMap: new QuotaMap() }
    )) as AsyncGenerator<ChatCompletionChunk>;
    const chunks: ChatCompletionChunk[] = [];
    for await (const c of gen) chunks.push(c);
    check("stream: first chunk has _keyking metadata", !!chunks[0]._keyking && chunks[0]._keyking.provider === "OpenAI");
    // 3.1.0: the final chunk also carries the complete `_keyking` (with usage); middle chunks still omit it.
    check("stream: only the first and final chunks carry _keyking",
      chunks.slice(1, -1).every((c) => c._keyking === undefined) && !!chunks[chunks.length - 1]._keyking);
    check("stream: a terminal finish_reason was seen",
      chunks.some((c) => c.choices[0]?.finish_reason === "stop"));
  } finally {
    globalThis.fetch = realFetch;
  }
}

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((e) => {
  console.error("check script crashed:", e);
  process.exit(1);
});
