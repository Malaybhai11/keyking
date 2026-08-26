# KeyKing Provider Expansion Plan — Port OmniRoute's 250+ Providers

> **Audience note:** this document is written to be executed literally, step by step,
> by an AI coding model with weak architectural judgment (e.g. Gemini Flash tier).
> Do NOT skip steps, do NOT invent file paths not listed here, do NOT "improve"
> the design. If a step says "run this exact command," run that exact command
> and paste the output before continuing to the next step. If any assumption in
> this document turns out to be false (a file doesn't exist, a line number is
> off), STOP and report the mismatch instead of guessing.

## 0. Ground truth (verified by reading the actual files — do not re-derive, just trust this)

Two repos on this machine:

- `/home/malay/Data/Data/keyking` — the target app (Tauri desktop, Rust backend + React frontend). This is what you will edit.
- `/home/malay/Data/Data/omniroute` — the source of provider data. **You will only ever read from this repo, never edit it.**

### 0.1 OmniRoute's provider registry (source of truth to copy from)

- Single source of truth file: `omniroute/open-sse/config/providers/index.ts`
  - It imports one `RegistryEntry` object per provider from `omniroute/open-sse/config/providers/registry/<provider-id>/index.ts` (252 subdirectories, one per provider — some providers have nested variants like `registry/glm/t/index.ts` for `glmt`).
  - It exports `export const REGISTRY: Record<string, RegistryEntry> = { ... }` — a plain object literal mapping provider id → its imported entry.
- Type definitions live in `omniroute/open-sse/config/providers/shared.ts`. The important fields on `RegistryEntry` (there are more, but these are the ones you need):
  ```ts
  export interface RegistryEntry {
    id: string;
    alias?: string;
    format: string;        // "openai" | "claude" | "gemini" | others — the wire protocol
    executor: string;
    baseUrl?: string;
    baseUrls?: string[];
    testKeyBaseUrl?: string;
    testKeyModelsUrl?: string;
    responsesBaseUrl?: string;
    messagesUrl?: string;
    urlSuffix?: string;
    urlBuilder?: (base: string, model: string, stream: boolean) => string; // a FUNCTION — cannot be serialized to JSON, must be dropped
    authType: string;      // e.g. "apikey", "oauth"
    authHeader: string;    // e.g. "bearer", "x-api-key", or a raw header name
    authPrefix?: string;
    headers?: Record<string, string>;
    extraHeaders?: Record<string, string>;
    models: RegistryModel[]; // array of { id, name, contextLength?, maxOutputTokens?, unsupportedParams?, ... }
  }
  ```
- Two real examples you can pattern-match against (already verified to exist):
  - `omniroute/open-sse/config/providers/registry/ai21/index.ts` — plain OpenAI-compatible provider.
  - `omniroute/open-sse/config/providers/registry/anthropic/index.ts` — Anthropic `format: "claude"` provider with a `headers` block and a real `models` array.

**Important nuance:** this registry is TypeScript, not JSON. Many entries reference imported constants (like `CHAT_OPENAI_COMPAT_MODELS.ai21` for models, or shared header constants). A naive regex/text scraper (like matching `id: "..."` with a regex) will silently produce garbage for any provider whose fields come from imported constants instead of inline literals. **Do not write a regex-based scraper.** Instead, follow the "extraction via ts-node/tsx" method in Section 2 — it imports the real `REGISTRY` object and lets TypeScript itself resolve all the constants, then dumps the resolved values to JSON. This is the only reliable way.

### 0.2 KeyKing's current (small, hardcoded) provider support

Confirmed by reading the files directly — line numbers are current as of this writing, re-verify with `grep -n` before editing since edits shift lines:

- `apps/desktop/src-tauri/src/proxy/router.rs` (1524 lines total)
  - `fn provider_url(provider: &str) -> &'static str` at line 144 — a `match` statement hardcoding ~18 provider names to base URLs.
  - `model_to_provider()` at line 32 — guesses which provider a model name belongs to via substring matching (this is fragile and provider-guessing logic; expansion must not make this worse).
  - Per-provider special-casing scattered at lines ~488, ~646–650, ~893–894, ~1362–1363 (auth header shape, model name remapping, dispatch to the right adapter).
- `apps/desktop/src-tauri/src/adapters/` — only 3 wire-format adapters exist: `openai.rs`, `anthropic.rs`, `groq.rs` (`groq.rs` is OpenAI-compatible in practice). There is no `gemini.rs` adapter yet.
- `apps/desktop/src-tauri/src/commands.rs`
  - `async fn check_key(provider: &str, key: &str) -> Result<bool, String>` at line 32 — a giant `match` statement, one hardcoded arm per provider, each manually calling `GET {base}/models` with a hardcoded auth header. ~20 arms today.
  - `add_key` (line 382) and `validate_key` (line 418) both call `check_key`.
- `apps/desktop/src/pages/KeysPage.tsx`, line 35:
  ```ts
  const providers = ['OpenAI', 'Groq', 'Gemini', 'Mistral', 'Anthropic', 'xAI', 'DeepSeek', 'OpenRouter', 'Cohere', 'Cerebras', 'Sambanova', 'Cloudflare', 'Github', 'Nvidia', 'OpencodeZen', 'Lumos', 'TokenRouter', 'Zai', 'ModelScope', 'SiliconFlow', 'Requesty', 'Chutes', 'OllamaCloud']
  ```
  This is a flat hardcoded JS array — the entire provider picker UI. 23 providers today, all with **PascalCase names that do not match OmniRoute's kebab-case ids** (this matters — see Section 4, naming bridge).

### 0.3 The gap

KeyKing hardcodes ~20–23 providers across 3 files with 3 different naming conventions (`"OpenAI"` in Rust match arms, `'OpenAI'` in the TS array — but OmniRoute calls it `openai`). OmniRoute has 252 providers defined data-first in one TypeScript registry. The fix is **not** "write 250 more match arms" — it is "replace the match arms with a data table, generate that table once from OmniRoute, and load it at runtime."

---

## 1. Target architecture (what you are building)

```
omniroute/open-sse/config/providers/index.ts  (252 providers, TS, source of truth)
              │
              │  (one-time + re-runnable) extraction script, Section 2
              ▼
keyking/packages/shared-types/providers.generated.json   (NEW FILE — plain JSON, no functions)
              │
              ├──► keyking/apps/desktop/src-tauri/src/proxy/catalog.rs   (NEW — loads JSON via include_str!, replaces provider_url() match)
              │         │
              │         ├──► router.rs: provider_url() calls catalog instead of match statement
              │         └──► commands.rs: check_key() calls a single generic HTTP probe using catalog data instead of ~20 hardcoded match arms
              │
              └──► keyking/apps/desktop/src/data/providers.generated.json (COPY — same file, for the frontend)
                        │
                        └──► KeysPage.tsx: reads this JSON instead of the hardcoded `providers` array; adds category tabs + search
```

Key design decision: **JSON, not a live TS→Rust bridge.** The JSON file is committed to the KeyKing repo. Re-run the extraction script manually whenever you want to pull in OmniRoute updates — do not try to build a live sync at runtime. This keeps KeyKing's "zero Docker, single binary" property intact (no dependency on OmniRoute's repo existing on the end user's machine).

Only 2 wire formats matter for now: `openai` (the vast majority) and `claude`/`anthropic` (used by Anthropic-native providers). KeyKing already has adapters for both (`openai.rs`, `anthropic.rs`). Do **not** attempt Gemini-native (`format: "gemini"`), OAuth-flow providers, or web-cookie/session providers in this pass — see Section 6 "Explicitly out of scope."

---

## 2. Step-by-step: extraction script

### 2.1 Create the script

File to create: `keyking/scripts/extract-omniroute-providers.mjs`

This script must be run with `tsx` (a TypeScript runner) because it imports real `.ts` files from OmniRoute. Do not try to run it with plain `node`.

```js
// keyking/scripts/extract-omniroute-providers.mjs
//
// Run with: npx tsx scripts/extract-omniroute-providers.mjs
//
// Imports OmniRoute's real REGISTRY object (TypeScript resolves all the
// imported constants for us) and dumps a JSON-safe subset of fields.
// Functions (like urlBuilder) are dropped — they cannot be serialized.

import fs from "node:fs";
import path from "node:path";

const OMNI_REGISTRY_PATH =
  "/home/malay/Data/Data/omniroute/open-sse/config/providers/index.ts";

async function main() {
  const mod = await import(OMNI_REGISTRY_PATH);
  const REGISTRY = mod.REGISTRY;

  if (!REGISTRY || typeof REGISTRY !== "object") {
    throw new Error(
      "REGISTRY export not found — the omniroute source file may have changed shape. STOP and re-check Section 0.1 of the plan before continuing."
    );
  }

  // Only keep providers whose wire format KeyKing already knows how to speak.
  const SUPPORTED_FORMATS = new Set(["openai", "claude"]);

  const out = {};
  let skipped = 0;

  for (const [id, entry] of Object.entries(REGISTRY)) {
    if (!SUPPORTED_FORMATS.has(entry.format)) {
      skipped++;
      continue;
    }
    // Skip providers with no baseUrl and no baseUrls — these are typically
    // OAuth/session/local-only providers that need bespoke handling.
    if (!entry.baseUrl && !(entry.baseUrls && entry.baseUrls.length)) {
      skipped++;
      continue;
    }

    out[id] = {
      id: entry.id,
      alias: entry.alias ?? id,
      format: entry.format,
      base_url: entry.baseUrl ?? entry.baseUrls[0],
      auth_type: entry.authType ?? "apikey",
      auth_header: entry.authHeader ?? "bearer",
      auth_prefix: entry.authPrefix ?? null,
      headers: entry.headers ?? {},
      models: (entry.models ?? []).map((m) => ({
        id: m.id,
        name: m.name ?? m.id,
        context_length: m.contextLength ?? null,
      })),
    };
  }

  const outPath = path.join(
    process.cwd(),
    "packages/shared-types/providers.generated.json"
  );
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));

  console.log(
    `Wrote ${Object.keys(out).length} providers to ${outPath} (skipped ${skipped} unsupported-format/no-baseUrl providers)`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

### 2.2 Run it

```bash
cd /home/malay/Data/Data/keyking
npx tsx scripts/extract-omniroute-providers.mjs
```

If `tsx` is not installed, install it first: `npm install --save-dev tsx` (run inside `keyking/`, check `package.json` first to see which workspace should own this devDependency).

**If the import fails** (module resolution errors, because omniroute's `index.ts` imports relative files like `../antigravityUpstream.ts` that assume they're running inside the omniroute project): this is expected — TypeScript path/module resolution may not work when importing across repos. If `tsx` cannot resolve the cross-repo imports, fall back to running the script **from inside the omniroute repo** instead, importing local, and writing the JSON output to an absolute path back into keyking:

```bash
cd /home/malay/Data/Data/omniroute
npx tsx /home/malay/Data/Data/keyking/scripts/extract-omniroute-providers.mjs
```

and change `outPath` in the script to an absolute path:
`"/home/malay/Data/Data/keyking/packages/shared-types/providers.generated.json"`.

Try the first approach; if it errors with module-not-found, switch to this fallback. Do not spend more than 2 attempts debugging module resolution — just switch to the fallback.

### 2.3 Verify the output

```bash
cd /home/malay/Data/Data/keyking
node -e "const d = require('./packages/shared-types/providers.generated.json'); console.log(Object.keys(d).length, 'providers'); console.log(JSON.stringify(d.openai, null, 2)); console.log(JSON.stringify(d.anthropic, null, 2));"
```

Expected: a count somewhere in the 100–200 range (most of the 252 are openai/claude format with a baseUrl; some are OAuth/local/web-cookie and get filtered out). `d.openai` and `d.anthropic` should print real objects with `base_url`, `models` arrays, etc. If either is `undefined`, the extraction failed — stop and report, don't proceed to Section 3.

### 2.4 Copy the JSON into the frontend too

```bash
cp packages/shared-types/providers.generated.json apps/desktop/src/data/providers.generated.json
```

(Create the `apps/desktop/src/data/` directory first if it doesn't exist.)

---

## 3. Rust backend changes

### 3.1 New file: `apps/desktop/src-tauri/src/proxy/catalog.rs`

```rust
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use once_cell::sync::Lazy;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CatalogModel {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub context_length: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CatalogEntry {
    pub id: String,
    pub alias: String,
    pub format: String,       // "openai" | "claude"
    pub base_url: String,
    pub auth_type: String,
    pub auth_header: String,  // "bearer" | "x-api-key" | raw header name
    pub auth_prefix: Option<String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub models: Vec<CatalogModel>,
}

// Embedded at compile time — no runtime file dependency, keeps the
// "single binary, zero external files" property KeyKing already has.
const CATALOG_JSON: &str =
    include_str!("../../../../../packages/shared-types/providers.generated.json");

pub static CATALOG: Lazy<HashMap<String, CatalogEntry>> = Lazy::new(|| {
    serde_json::from_str(CATALOG_JSON).unwrap_or_default()
});

pub fn lookup(provider_id: &str) -> Option<&'static CatalogEntry> {
    CATALOG.get(provider_id)
}

/// Builds the (header_name, header_value) pair for a given provider + raw key.
pub fn auth_header(entry: &CatalogEntry, key: &str) -> (String, String) {
    match entry.auth_header.as_str() {
        "x-api-key" => ("x-api-key".to_string(), key.to_string()),
        "bearer" => ("Authorization".to_string(), format!("Bearer {}", key)),
        other => (other.to_string(), key.to_string()),
    }
}

/// Best-effort derivation of a GET /models endpoint from a chat-completions
/// base URL, for key validation. Not all providers expose this; callers
/// must treat failures as "unknown" not "invalid" — see Section 3.3.
pub fn models_probe_url(entry: &CatalogEntry) -> String {
    let base = entry.base_url.trim_end_matches('/');
    if base.ends_with("/chat/completions") {
        base.replace("/chat/completions", "/models")
    } else if base.ends_with("/messages") {
        base.replace("/messages", "/models")
    } else {
        format!("{}/models", base)
    }
}
```

**Before writing this file**, check whether `once_cell` is already a dependency: `grep once_cell apps/desktop/src-tauri/Cargo.toml`. If not present, add `once_cell = "1"` to `[dependencies]` in that `Cargo.toml`. (KeyKing might already use `std::sync::OnceLock` elsewhere instead — grep for `OnceLock` too, and prefer whatever pattern is already used in the codebase over introducing a new dependency.)

**The `include_str!` relative path must be verified**, not assumed — `apps/desktop/src-tauri/src/proxy/catalog.rs` is 5 directories deep from the repo root (`src-tauri/src/proxy/` → `src-tauri/src/` → `src-tauri/` → `desktop/` → `apps/` → repo root). Count the `../` segments yourself against the real repo root before compiling; get it wrong and the build fails with a clear "file not found," which is fine to iterate on.

### 3.2 Wire it into `router.rs`

Register the new module. Find where other modules are declared (likely near the top of `apps/desktop/src-tauri/src/proxy/mod.rs` — check that file for `pub mod openai;`-style lines or similar, and add `pub mod catalog;` alongside them).

Then in `router.rs`, change `fn provider_url` (currently at line 144, re-verify with `grep -n "fn provider_url"`) from a hardcoded match to:

```rust
fn provider_url(provider: &str) -> String {
    if let Some(entry) = crate::proxy::catalog::lookup(provider) {
        return entry.base_url.clone();
    }
    // Fallback: keep the existing hardcoded match as a legacy path for the
    // ~20 providers KeyKing already ships (their ids may not exactly match
    // OmniRoute's kebab-case ids — see Section 4). Do not delete the
    // existing match arms; keep them as the fallback below this line.
    match provider {
        // ...(existing match arms stay here unchanged)...
        _ => "https://api.openai.com/v1/chat/completions",
    }
}
```

Note the return type changes from `&'static str` to `String` (since catalog lookups return an owned `String` from JSON, not a compile-time constant). **Every call site of `provider_url()` must be updated to handle `String` instead of `&str`** — grep for `provider_url(` across the whole `src-tauri/src/` directory and check each call site compiles (e.g. a call site expecting `&str` may need `.as_str()` or `&provider_url(...)`).

Do the same pattern for auth header selection: find where `router.rs` currently branches on provider name to decide `x-api-key` vs `Authorization: Bearer` (search for `"x-api-key"` in router.rs — there's a Lumos-specific case at the `"Anthropic" | "Lumos"` line ~894), and route unknown/new providers through `catalog::auth_header()` instead of adding new match arms per provider.

### 3.3 Wire it into `commands.rs` — generic key validation

Do **not** delete the existing `check_key` match arms (they're the ~20 already-shipped providers and changing their behavior risks regressions). Instead add a fallback:

```rust
async fn check_key(provider: &str, key: &str) -> Result<bool, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    match provider {
        // ...(existing ~20 hardcoded arms stay exactly as they are today)...

        // NEW: fallback for every provider that comes from the generated
        // catalog and isn't already hardcoded above.
        _ => {
            if let Some(entry) = crate::proxy::catalog::lookup(provider) {
                let url = crate::proxy::catalog::models_probe_url(entry);
                let (header_name, header_val) = crate::proxy::catalog::auth_header(entry, key);
                let resp = client.get(&url)
                    .header(header_name.as_str(), header_val)
                    .send().await;
                return match resp {
                    Ok(r) => Ok(r.status().is_success()),
                    // Network error / provider has no GET /models endpoint:
                    // treat as "can't verify," not "invalid" — don't block
                    // the user from saving a key just because our probe failed.
                    Err(_) => Ok(true),
                };
            }
            Err(format!("Unknown provider: {}", provider))
        }
    }
}
```

### 3.4 New Tauri command: expose the catalog to the frontend

Add to `commands.rs`:

```rust
#[tauri::command]
pub async fn list_provider_catalog() -> Result<Vec<crate::proxy::catalog::CatalogEntry>, String> {
    Ok(crate::proxy::catalog::CATALOG.values().cloned().collect())
}
```

Register this command in the Tauri builder's `invoke_handler` — find where `add_key`, `list_keys`, etc. are registered (search `main.rs` or `lib.rs` for `generate_handler!`) and add `list_provider_catalog` to that list.

---

## 4. Naming bridge — the part that's easy to get wrong

KeyKing's existing ~20 providers use **PascalCase, hand-picked names** (`"OpenAI"`, `"Groq"`, `"Zai"`) that do **not** match OmniRoute's ids (`openai`, `groq`, `zai` — mostly matches lowercased, but not always: KeyKing's `"Github"` vs OmniRoute's `github`, KeyKing's `"Sambanova"` vs OmniRoute's `sambanova` — these do lowercase-match, but do not assume this holds for all 20; check each one).

**Do not rename KeyKing's existing 20 provider strings.** That would break every user's already-saved vault entries (the `provider` string is presumably the vault storage key — verify this by checking the `Vault`/`add_key` implementation, likely in a `vault.rs` file, before assuming). Renaming is a breaking migration and out of scope here.

Instead:
1. Existing ~20 providers keep their current PascalCase names, unchanged, working exactly as before (their match arms in `provider_url` and `check_key` are untouched, just moved to be checked before the catalog fallback — see 3.2/3.3, catalog lookup is the fallback, not the primary path).
2. New providers coming from the generated catalog are added under OmniRoute's **native lowercase-kebab ids** (`deepinfra`, `together`, `fireworks`, etc.) — do not try to rename them to match KeyKing's PascalCase style.
3. Frontend `KeysPage.tsx` must therefore render a merged list: the existing hardcoded array PLUS everything in `providers.generated.json`, de-duplicated by lowercase comparison (so `"OpenAI"` and `"openai"` don't both show up as separate tiles). See Section 5.2.

---

## 5. Frontend changes

### 5.1 Load the catalog

`KeysPage.tsx` currently hardcodes (line 35):
```ts
const providers = ['OpenAI', 'Groq', 'Gemini', ...]
```

Replace this with a fetch from the new Tauri command, merged with the existing list:

```ts
import { invoke } from '@tauri-apps/api/core' // check existing imports in this file for the correct invoke import path — KeyKing already calls invoke() elsewhere in this file for add_key/list_keys, copy that exact import statement instead of guessing

// existing hardcoded list — KEEP THIS, do not delete (these are the ~20
// providers with bespoke Rust-side handling and known-good validation)
const LEGACY_PROVIDERS = ['OpenAI', 'Groq', 'Gemini', 'Mistral', 'Anthropic', 'xAI', 'DeepSeek', 'OpenRouter', 'Cohere', 'Cerebras', 'Sambanova', 'Cloudflare', 'Github', 'Nvidia', 'OpencodeZen', 'Lumos', 'TokenRouter', 'Zai', 'ModelScope', 'SiliconFlow', 'Requesty', 'Chutes', 'OllamaCloud']

// NEW: catalog state, populated on mount
const [catalog, setCatalog] = useState<CatalogEntry[]>([])

useEffect(() => {
  invoke<CatalogEntry[]>('list_provider_catalog').then(setCatalog).catch(() => setCatalog([]))
}, [])

// Merge: legacy names win over catalog entries with the same lowercase id
const legacyLower = new Set(LEGACY_PROVIDERS.map(p => p.toLowerCase()))
const mergedProviders = [
  ...LEGACY_PROVIDERS,
  ...catalog.filter(c => !legacyLower.has(c.id.toLowerCase())).map(c => c.id),
]
```

Define a matching `CatalogEntry` TypeScript type near the top of the file (mirror the Rust struct fields from Section 3.1: `id`, `alias`, `format`, `base_url`, `auth_type`, `auth_header`, `models`).

Replace every use of the old `providers` variable in this file's JSX with `mergedProviders`. Read the rest of the file (all 711 lines) before doing this replace, to find every place `providers` is referenced (search-in-file for the exact token `providers` — do not use a blind find-and-replace across the whole file since `providers` may appear as a substring of other identifiers).

### 5.2 Category tabs + search (the DX upgrade)

This is optional polish, do it only after 5.1 works and compiles. If you attempt it: group `mergedProviders` by a simple heuristic derived from the catalog's `format` field and known lists (Frontier / Gateway / Regional / Free), add a text `<input>` that filters the rendered list by substring match on provider id or model name. Keep this simple — a client-side `.filter()` on an array already in memory, no new dependencies, no virtualization library. If in doubt, skip this step entirely and leave the flat list — a working flat list of 150+ providers is a strict improvement over 23 and is the priority; fancy UI is not.

---

## 6. Explicitly out of scope for this pass (do not attempt)

- **Gemini-native format** (`format: "gemini"`) — KeyKing has no Gemini adapter yet (only `openai.rs`, `anthropic.rs`, `groq.rs` exist). Skip all providers where `entry.format === "gemini"`; the extraction script in Section 2 already filters these out via `SUPPORTED_FORMATS`.
- **OAuth-flow providers** (Cursor, GitHub Copilot, etc.) — need a browser-based auth flow, not a pasted API key. Out of scope.
- **Web-cookie/session providers** (ChatGPT Web, Claude Web, Grok Web, etc.) — need cookie capture via an embedded webview, a separate feature entirely. Out of scope. If asked to build this later, it needs its own plan — do not improvise it as part of this task.
- **Renaming any of KeyKing's existing ~20 provider ids** — breaking change to stored vaults, see Section 4.
- **Priority/failover ladder UI, drag-and-drop reordering** — nice-to-have, not part of this plan. Don't build it unless separately asked.

---

## 7. Verification checklist (run all of these before declaring done)

1. `cd keyking && npx tsx scripts/extract-omniroute-providers.mjs` runs without error and produces `packages/shared-types/providers.generated.json` with 100+ entries.
2. `cat packages/shared-types/providers.generated.json | python3 -m json.tool > /dev/null` — confirms valid JSON (no leftover functions/undefined leaked in).
3. `cd apps/desktop/src-tauri && cargo build` — compiles clean. Fix every error before moving on; do not comment out failing code to make the build pass.
4. `cargo test` (if a test suite exists — check `src-tauri/` for a `tests/` dir or `#[test]` functions) — all still green, meaning the existing 20 hardcoded providers were not broken.
5. Run the actual desktop app (`npm run tauri dev` or equivalent — check `package.json` scripts), open the Keys page, and manually verify:
   - The existing 20 providers still show up and an existing saved key (if any test data exists) still validates.
   - At least 3 new catalog-sourced providers (e.g. `deepinfra`, `together`, `fireworks`) appear in the list.
   - Adding a real or fake key for one new provider triggers a network call to the right `models_probe_url` and returns a validity result without crashing.
6. Only after all 5 pass, report the task complete.
