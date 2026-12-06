import { describe, it, expect, vi } from "vitest";
import { pbkdf2Sync, randomBytes, createCipheriv } from "node:crypto";
import { KeyKing, decryptVault, ProviderError, AllProvidersFailedError } from "../src/index.js";
import { mockFetch, sseBody, sseResponse, openaiChunk } from "./helpers.js";

const PASSWORD = "correct-horse-battery-staple-9271";
const KEYS = { OpenAI: "sk-proj-AAAAbbbbCCCCdddd1234", Groq: "gsk_EEEEffffGGGGhhhh5678", DeepSeek: "sk-deadbeef0123456789abcdef" };

function makeVault(entries: unknown[], password = PASSWORD): string {
  const salt = randomBytes(32);
  const nonce = randomBytes(12);
  const key = pbkdf2Sync(password, salt, 100_000, 32, "sha256");
  const c = createCipheriv("aes-256-gcm", key, nonce);
  const ct = Buffer.concat([c.update(JSON.stringify(entries), "utf8"), c.final()]);
  return "KK_VAULT_" + Buffer.concat([salt, nonce, ct, c.getAuthTag()]).toString("base64");
}

const VAULT = makeVault(Object.entries(KEYS).map(([provider, key]) => ({ provider, key })));
const SECRETS = [...Object.values(KEYS), PASSWORD, VAULT, VAULT.slice(9, 60)];

function captureLogs() {
  const lines: string[] = [];
  for (const m of ["log", "error", "warn", "info", "debug"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
  }
  return lines;
}
const leaks = (text: string) => SECRETS.filter((s) => text.includes(s));

describe("secrets never leak (G)", () => {
  it("upstream error bodies that echo the key / auth header are redacted from ProviderError and logs", async () => {
    const lines = captureLogs();
    mockFetch((c) => {
      const auth = Object.values(c.headers).find((h) => String(h).includes("proj") || String(h).includes("gsk_") || String(h).includes("deadbeef")) as string;
      return new Response(
        JSON.stringify({ error: { message: `Incorrect API key provided: ${auth}. Authorization: Bearer ${auth}. vault ${VAULT} pw ${PASSWORD}` } }),
        { status: 401 }
      );
    });
    const onComplete = vi.fn();
    const kk = new KeyKing({ vault: VAULT, password: PASSWORD, debug: true, onComplete });

    const err: any = await kk.chat.completions.create({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(leaks(err.message + " " + err.stack + " " + JSON.stringify(err))).toEqual([]);
    expect(leaks(lines.join("\n"))).toEqual([]);
    expect(leaks(JSON.stringify(onComplete.mock.calls))).toEqual([]);
    expect(lines.length).toBeGreaterThan(0); // debug output really was captured
  });

  it("all-routes-failed errors and per-attempt info are clean too (5xx echo)", async () => {
    const lines = captureLogs();
    mockFetch((c) => new Response(`upstream said: ${JSON.stringify(c.headers)} ${JSON.stringify(c.body)}`, { status: 503 }));
    const kk = new KeyKing({ vault: VAULT, password: PASSWORD, debug: true });
    const err: any = await kk.chat.completions.create({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }).catch((e) => e);
    expect(err).toBeInstanceOf(AllProvidersFailedError);
    expect(leaks(err.message + JSON.stringify(err.attempts) + err.errors.map((e: Error) => e.message).join(""))).toEqual([]);
    expect(leaks(lines.join("\n"))).toEqual([]);
  });

  it("mid-stream error events that echo secrets are redacted", async () => {
    mockFetch(() => sseResponse(sseBody([openaiChunk(), { error: { message: `bad key ${KEYS.OpenAI}` } } as any])));
    const kk = new KeyKing({ vault: VAULT, password: PASSWORD });
    const gen = await kk.chat.completions.create({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }], stream: true });
    const err: any = await (async () => { for await (const _ of gen) { /* drain */ } })().catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(leaks(err.message)).toEqual([]);
  });

  it("network errors that include a key are redacted", async () => {
    mockFetch(() => { throw new TypeError(`connect ECONNREFUSED while sending ${KEYS.OpenAI}`); });
    const kk = new KeyKing({ vault: VAULT, password: PASSWORD, debug: true });
    const err: any = await kk.chat.completions.create({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }).catch((e) => e);
    expect(leaks(err.message + JSON.stringify(err.attempts ?? []))).toEqual([]);
  });

  it("debug logging never prints the vault string or password, even on success", async () => {
    const lines = captureLogs();
    mockFetch(() => new Response(JSON.stringify({ id: "x", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), { status: 200 }));
    const kk = new KeyKing({ vault: VAULT, password: PASSWORD, debug: true });
    await kk.chat.completions.create({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] });
    expect(leaks(lines.join("\n"))).toEqual([]);
  });

  it("a malformed vault entry's error does not echo the entry (which holds a key)", async () => {
    const bad = makeVault([{ provider: 42, key: KEYS.OpenAI }]);
    const err: any = await decryptVault(bad, PASSWORD).catch((e) => e);
    expect(err.message).toMatch(/Invalid vault entry/);
    expect(leaks(err.message)).toEqual([]);
  });

  it("wrong-password / bad-vault errors don't contain the password or vault", async () => {
    const err: any = await decryptVault(VAULT, "wrong-password-xyz").catch((e) => e);
    expect(leaks(err.message)).toEqual([]);
    expect(err.message).not.toContain("wrong-password-xyz");
  });
});
