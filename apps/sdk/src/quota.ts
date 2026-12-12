import type { Provider, FailureKind } from "./types.js";

export type CircuitState =
  | { status: "Closed" }
  | { status: "Open"; until: number; failureDuration: number }
  | { status: "HalfOpen"; failureDuration: number; owner?: symbol };

/** ±15% random jitter so a fleet of keys tripped at once don't all recover on the same tick. */
function withJitter(ms: number): number {
  const spread = ms * 0.15;
  return Math.round(ms - spread + Math.random() * spread * 2);
}

/** Base cooldown (ms) for the first failure of each kind. Doubles on repeat, capped per kind. */
const COOLDOWN_BASE: Record<FailureKind, number> = {
  auth: 300_000, // 5 min — a bad credential won't fix itself quickly
  ratelimit: 30_000, // used only when the provider gives no Retry-After
  timeout: 5_000, // usually transient; probe again soon
  network: 5_000,
  server: 30_000, // 5xx — back off but keep trying
  model: 0, // handled by the per-model lockout, not the key breaker
  client: 60_000, // 4xx that isn't auth/ratelimit (bad request shape)
};

const COOLDOWN_CAP: Record<FailureKind, number> = {
  auth: 300_000,
  ratelimit: 300_000,
  timeout: 60_000,
  network: 60_000,
  server: 300_000,
  model: 0,
  client: 300_000,
};

export class CircuitBreaker {
  private states = new Map<string, CircuitState>();
  /** key → (wire model → unix-ms the lock lifts). A missing model must not disable the key. */
  private modelLocks = new Map<string, Map<string, number>>();

  trip(keyId: string, durationMs: number, providerDirected = false) {
    const d = Math.max(0, durationMs);
    const until = Date.now() + (providerDirected ? d : withJitter(d));
    // Concurrent requests can finish out of order. A shorter backoff must not
    // invalidate a longer, still-active Retry-After.
    const previous = this.states.get(keyId);
    if (previous?.status === "Open" && previous.until > until) return;
    this.states.set(keyId, { status: "Open", until, failureDuration: d });
  }

  /** A local wait hint, never a reservation. An in-flight probe has no known end. */
  retryAfterMs(keyId: string, model: string): number | undefined {
    const state = this.states.get(keyId);
    if (state?.status === "HalfOpen") return undefined;
    const lockedUntil = this.modelLocks.get(keyId)?.get(model.toLowerCase()) ?? 0;
    return Math.max(0, Math.max(lockedUntil, state?.status === "Open" ? state.until : 0) - Date.now());
  }

  /**
   * Pure read — does NOT mutate state. Safe to call inside `Array.filter`.
   * A key whose Open window has elapsed reads as available here; call `probe()`
   * to actually transition it to HalfOpen before an attempt.
   */
  isAvailable(keyId: string): boolean {
    const state = this.states.get(keyId);
    return !state || state.status === "Closed" || (state.status === "Open" && Date.now() >= state.until);
  }

  /**
   * Transition an elapsed-Open key to HalfOpen and report whether it may be tried.
   * Called just before dispatch so only one request probes a recovering key.
   */
  probe(keyId: string, owner?: symbol): boolean {
    const state = this.states.get(keyId);
    if (!state || state.status === "Closed") return true;
    if (state.status === "HalfOpen") return false;
    if (Date.now() >= state.until) {
      this.states.set(keyId, { status: "HalfOpen", failureDuration: state.failureDuration, owner });
      return true;
    }
    return false;
  }

  /** Cancellation, a bad request or a model lock tells us nothing about key health. */
  releaseProbe(keyId: string, owner?: symbol) {
    const state = this.states.get(keyId);
    if (state?.status === "HalfOpen" && state.owner === owner) {
      this.states.set(keyId, { status: "Open", until: 0, failureDuration: state.failureDuration });
    }
  }

  recordSuccess(keyId: string, owner?: symbol) {
    const state = this.states.get(keyId);
    // An older in-flight response must not release someone else's probe.
    if (state?.status === "HalfOpen" && state.owner === owner) {
      this.states.set(keyId, { status: "Closed" });
    }
  }

  /**
   * Record a failed attempt. Cooldown length depends on `kind`:
   * a rate-limit honors the provider's `Retry-After`; a timeout/network blip cools
   * for seconds; an auth failure quarantines for minutes.
   */
  recordFailure(keyId: string, kind: FailureKind, retryAfterMs?: number) {
    if (kind === "model") return; // not a key-level fault

    if (kind === "ratelimit" && retryAfterMs && retryAfterMs > 0) {
      this.trip(keyId, retryAfterMs, true);
      return;
    }

    const prev = this.states.get(keyId);
    const base = COOLDOWN_BASE[kind];
    const cap = COOLDOWN_CAP[kind];

    let duration: number;
    if (!prev || prev.status === "Closed") {
      duration = base;
    } else {
      duration = Math.min((prev.failureDuration || base) * 2, cap);
    }
    this.trip(keyId, duration);
  }

  // ── Per-model lockout ────────────────────────────────────────────────────────

  /** Lock a single (key, model) pair — the key stays usable for every other model. */
  lockModel(keyId: string, model: string, durationMs: number) {
    let byModel = this.modelLocks.get(keyId);
    if (!byModel) {
      byModel = new Map();
      this.modelLocks.set(keyId, byModel);
    }
    byModel.set(model.toLowerCase(), Date.now() + withJitter(Math.max(0, durationMs)));
  }

  isModelLocked(keyId: string, model: string): boolean {
    const until = this.modelLocks.get(keyId)?.get(model.toLowerCase());
    if (until === undefined) return false;
    if (Date.now() >= until) {
      this.modelLocks.get(keyId)!.delete(model.toLowerCase());
      return false;
    }
    return true;
  }
}

export interface QuotaState {
  provider: Provider;
  remaining_requests?: number;
  remaining_tokens?: number;
  last_updated: number;
}

export class QuotaMap {
  private quotas = new Map<string, QuotaState>();

  update(keyId: string, state: QuotaState) {
    this.quotas.set(keyId, state);
  }

  get(keyId: string): QuotaState | undefined {
    return this.quotas.get(keyId);
  }

  /**
   * Order keys best-first: keys with known-exhausted request quota sink to the
   * bottom, the rest sort by descending remaining token headroom. Returns a
   * consistent total order (no `0`-less comparator surprises).
   */
  sortKeys(candidates: string[]): string[] {
    const score = (k: string): number => {
      const q = this.quotas.get(k);
      if (q?.remaining_requests === 0) return Number.NEGATIVE_INFINITY;
      return q?.remaining_tokens ?? Number.MAX_SAFE_INTEGER;
    };
    return [...candidates].sort((a, b) => {
      const sa = score(a);
      const sb = score(b);
      // Compare, never subtract — `-Infinity - -Infinity` is NaN and breaks sort.
      if (sa !== sb) return sb > sa ? 1 : -1; // descending headroom
      return a < b ? -1 : a > b ? 1 : 0; // stable, deterministic tiebreak
    });
  }
}

export const globalCircuitBreaker = new CircuitBreaker();
export const globalQuotaMap = new QuotaMap();

/** Parse an HTTP `Retry-After` header (delta-seconds or HTTP-date) to milliseconds. */
export function parseRetryAfter(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

export function extractQuotaHeaders(
  response: Response,
  provider: Provider,
  keyId: string,
  quotaMap: QuotaMap = globalQuotaMap
) {
  let remainingRequests: number | undefined;
  let remainingTokens: number | undefined;

  if (provider === "Anthropic") {
    const reqs = response.headers.get("anthropic-ratelimit-requests-remaining");
    const toks = response.headers.get("anthropic-ratelimit-tokens-remaining");
    if (reqs) remainingRequests = parseInt(reqs, 10);
    if (toks) remainingTokens = parseInt(toks, 10);
  } else {
    const reqs = response.headers.get("x-ratelimit-remaining-requests") || response.headers.get("ratelimit-remaining");
    const toks = response.headers.get("x-ratelimit-remaining-tokens");
    if (reqs) remainingRequests = parseInt(reqs, 10);
    if (toks) remainingTokens = parseInt(toks, 10);
  }

  if (remainingRequests !== undefined || remainingTokens !== undefined) {
    quotaMap.update(keyId, {
      provider,
      remaining_requests: Number.isNaN(remainingRequests) ? undefined : remainingRequests,
      remaining_tokens: Number.isNaN(remainingTokens) ? undefined : remainingTokens,
      last_updated: Date.now(),
    });
  }
}
