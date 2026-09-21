/**
 * Secret scrubbing for anything that leaves the SDK as text: error messages,
 * debug logs, and `onComplete` info. Upstream providers regularly echo the
 * Authorization header or a (masked) key back in their error bodies.
 */

export type Redactor = (text: string) => string;

const MIN_SECRET_LENGTH = 4;
const REPLACEMENT = "[REDACTED]";

// Shapes of credentials we don't hold verbatim (masked keys echoed by providers, etc.).
const GENERIC_PATTERNS: RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+\/=*-]{6,}/gi,
  /\b(?:sk|gsk|xai|pplx|hf|nvapi|r8|cohere)[-_][A-Za-z0-9._*-]{6,}/g,
  /\bAIza[0-9A-Za-z_*-]{10,}/g,
  /KK_VAULT_[A-Za-z0-9+\/=]+/g,
];

/** Build a function that removes every given secret (and credential-shaped strings) from text. */
export function makeRedactor(secrets: Iterable<string | undefined | null>): Redactor {
  const list = [...new Set([...secrets].filter((s): s is string => typeof s === "string" && s.length >= MIN_SECRET_LENGTH))]
    // Longest first so a secret that contains another is removed whole.
    .sort((a, b) => b.length - a.length);

  return (text: string): string => {
    let out = text;
    for (const secret of list) {
      if (out.includes(secret)) out = out.split(secret).join(REPLACEMENT);
      // The same secret as it would appear inside a JSON string.
      const json = JSON.stringify(secret).slice(1, -1);
      if (json !== secret && out.includes(json)) out = out.split(json).join(REPLACEMENT);
    }
    for (const re of GENERIC_PATTERNS) out = out.replace(re, REPLACEMENT);
    return out;
  };
}

/** Cap upstream text (error bodies) so a huge or hostile body can't bloat messages/logs. */
export function truncate(text: string, max = 500): string {
  return text.length > max ? `${text.slice(0, max)}… [truncated ${text.length - max} chars]` : text;
}
