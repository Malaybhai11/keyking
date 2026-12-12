import type { FailureKind } from "./types.js";

/** Error envelopes may carry a status as a number or a three-digit string. */
export function errorStatus(error: { status?: unknown; code?: unknown }): number | undefined {
  for (const code of [error.status, error.code]) {
    if ((typeof code === "number" || typeof code === "string") && /^[45]\d{2}$/.test(String(code))) {
      return Number(code);
    }
  }
  return undefined;
}

/** Map an upstream HTTP status (+ body) to a circuit-breaker failure kind. */
export function classifyHttpFailure(status: number, body: string): FailureKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "ratelimit";
  if (status >= 500) return "server";
  if (status === 404) return "model";
  if (status === 400 && /\bmodel\b/i.test(body) && /(not found|does not exist|no such|invalid model|unknown model|not supported)/i.test(body)) {
    return "model";
  }
  return "client";
}
