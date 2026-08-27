# Automatic Context Injection — Design Spec

Status: Approved (design phase) — 2026-08-27

## Problem

KeyKing's "Context Manager" is supposed to make coding agents (Claude Code, Aider,
OpenCode, Codex, Cursor) automatically aware of a registered project's codebase, so
the user doesn't have to spend tool calls / tokens having the agent rediscover the
repo from scratch every session. In its current form it does neither reliably:

1. **"Derive from Codebase" is not idempotent.** `derive_codebase_context`
   (`apps/desktop/src-tauri/src/commands.rs:1302`) always *inserts* new
   `ProjectArtifactRecord`s with fresh UUIDs into `artifacts.json`. Clicking the
   button N times produces up to 3N duplicate "AI-Derived" artifacts that never get
   cleaned up.
2. **Derived context almost never reaches the running agent.** There are two
   separate, disconnected context pipelines:
   - Rust: LLM-derived artifacts (see above) plus a `synthesized_markdown` string
     (`scan_project_context`) that is only ever returned to the frontend for
     display/copy — nothing consumes it automatically.
   - Node CLI (`apps/cli/src/context.js::synthesizeContext`): a separate,
     non-LLM markdown synthesizer that is used **only** for the `cursor` harness,
     where it's written to a `.cursorrules` file in the repo.
   - The harnesses people actually use most (`claude`, `aider`, `opencode`,
     `codex`) get only `buildKickoffPrompt()` — a 4-line stub — and only if the
     user explicitly passes a `task` string at launch. Running `keyking-claude`
     with no arguments (the common case) injects nothing at all.
   - When a task is given, it's passed to Claude Code via `-p` (print/one-shot
     non-interactive mode), which is the wrong mode for priming an interactive
     session.
   - The `.cursorrules` auto-write also contradicts the "do not write dotfiles
     into the repository" guideline that is itself baked into the generated
     markdown.
3. **No freshness/caching model.** Every derive click re-scans the filesystem and
   re-calls an LLM from scratch with no notion of whether anything changed.

## Goals

- Running any wrapped harness (`keyking-claude`, `keyking-aider`,
  `keyking-opencode`, `keyking-codex`, `keyking-cursor`) with **no extra flags**
  automatically gives the agent a compact, accurate project briefing before its
  first turn — zero tool calls spent rediscovering the repo.
- Injected exactly **once per session**, not on every request — bounded, small
  token cost.
- No dotfiles written into the user's repository.
- "Derive from Codebase" becomes idempotent — clicking it repeatedly updates the
  same artifacts instead of duplicating them.
- Single source of truth for context assembly (delete the redundant Node
  implementation).
- Fully backward compatible: unregistered / non-project usage of KeyKing (the
  existing `kk-zero-config` static key) behaves exactly as it does today.

## Non-goals

- Mid-session re-injection when the codebase changes (branch switch, new
  commits) while an agent session is running. Explicitly out of scope for this
  pass — revisit only if it becomes a real complaint.
- Persisting artifact version history. Upsert overwrites in place.
- Any change to the actual LLM-based provider routing/proxy logic beyond adding
  the injection step described below.

## Architecture

### 1. Session identity: encode project in the API key

Each harness wrapper (`apps/cli/src/harness.js`) currently exports a fixed
`kk-zero-config` key for `ANTHROPIC_API_KEY`/`OPENAI_API_KEY`. Change this to a
per-launch key of the form:

```
kk-proj-<project_id>-<session_nonce>
```

- `session_nonce`: 8 random alphanumeric chars, generated fresh on every harness
  launch.
- This value still flows through every harness unmodified as a normal
  `Authorization: Bearer ...` / `x-api-key` header — no per-harness custom
  header support required, since every OpenAI/Anthropic-compatible client
  already forwards whatever key it's given.
- Multiple concurrent sessions in different project directories get distinct
  keys and therefore distinct, non-colliding context injection.
- Any request bearing a key that does **not** match the `kk-proj-<id>-<nonce>`
  pattern (including the existing static `kk-zero-config`) skips context
  injection entirely and is proxied exactly as today.

### 2. Deterministic context assembler (Rust, single source of truth)

New function in `apps/desktop/src-tauri/src/proxy/` (e.g. `context.rs`),
callable both from the proxy's injection path and from the existing
`scan_project_context` Tauri command (which keeps serving the UI's "Copy
Context" button). It assembles, purely from local disk/git — **no LLM call**:

- Tech stack detection (reuse existing logic from `commands.rs`)
- Shallow file tree (existing depth/ignore-list logic, capped at current
  limits)
- Git branch, short status, last 3 commits (reuse `getGitStatus`-equivalent
  logic, ported from `context.js` into Rust)
- Stored artifacts for the project, **filtered to `priority: "HIGH"` only**,
  each truncated to a fixed max length
- A hard cap on total assembled size (target ~3–4K tokens equivalent). If
  over budget, drop sections in this order: full file tree (replace with
  top-level dirs only) → MEDIUM-priority artifact overflow (already excluded)
  → truncate git log to 1 entry. Architecture/tech-stack summary and HIGH
  artifacts are never dropped.

This function becomes the only implementation of context synthesis in the
codebase. `apps/cli/src/context.js` (`synthesizeContext`, `getFileTreeSummary`,
`getGitStatus`, `detectTechStack`) is deleted — the Node CLI no longer builds
context itself.

### 3. Injection point in the proxy

The proxy (`apps/desktop/src-tauri/src/proxy/router.rs`) already parses every
incoming request body before forwarding it (see existing `sanitize_json_schema`
and header-injection logic). Add:

- An in-memory `HashSet<String>` (or small LRU) of session keys already
  injected this process lifetime, held in shared proxy state.
- On each incoming request: parse the API key. If it matches
  `kk-proj-<project_id>-<nonce>` **and** that exact key string is not yet in
  the injected set:
  - Look up the project by `project_id`.
  - Call the assembler from §2.
  - Prepend a clearly delimited block (e.g. wrapped in
    `[KeyKing Project Context] ... [/KeyKing Project Context]`) to the
    request's system prompt:
    - Anthropic-style body (`system` field): prepend to existing `system`
      string (or set it if absent).
    - OpenAI-style body (`messages` array): insert a new leading
      `{"role": "system", "content": ...}` message if none exists, or
      prepend to the existing first system message's content if one does.
  - Add the key string to the injected set.
- Every subsequent request with the same key is passed through unmodified —
  this is what bounds the token cost to "once per session."
- If project lookup fails (stale/unknown project_id) or assembly errors for
  any reason, log and pass the request through unmodified rather than failing
  the request — context injection must never be able to break a coding
  session.

### 4. Fix `derive_codebase_context` to be idempotent

Change from insert to upsert. Dedup key: `(project_id, artifact_type)` where
`artifact_type ∈ {"architecture", "spec"}` **and** the artifact is tagged
`#AI-Derived` (the existing tag already applied to these records). On each
run:
- Look up existing artifacts matching `(project_id, artifact_type,
  "#AI-Derived" in tags)`.
- If found, overwrite `content`, `distilled_content`, `updated_at` in place
  (same `id`, same position in `artifacts.json`).
- If not found, insert as today.
- User-created artifacts (no `#AI-Derived` tag) are never touched by this
  path.

This makes the button safe to click repeatedly, and its output becomes a real
input to §2's HIGH-priority artifact bundle instead of a write-only side
effect.

### 5. Harness wrapper changes (`apps/cli/src/harness.js`)

- Generate the `kk-proj-<project_id>-<nonce>` key (§1) instead of the static
  key, for every harness, whenever a registered project is active.
- Remove the `.cursorrules`-writing branch for the `cursor` case entirely —
  Cursor gets the same proxy-injected context as every other harness (it
  already supports custom base URL + API key overrides).
- Remove `buildKickoffPrompt()` / the `-p`-based priming path for Claude Code.
  If the user supplies an explicit `task`, it should be passed via a normal
  interactive first message, not `-p` (print/one-shot mode) — confirm the
  correct flag for "start interactive, seed first message" with Claude Code's
  actual CLI surface during implementation; if no such flag exists, drop the
  task-seeding feature rather than misusing `-p`.

### 6. What stays manual

The Context Manager's on-screen synthesized markdown / "Copy Context" button
keeps working (now backed by the same §2 assembler via
`scan_project_context`), for pasting into tools KeyKing doesn't wrap directly
(e.g. a web chat UI).

## Data flow (happy path)

1. User runs `keyking-claude` inside a registered project directory.
2. Wrapper generates `kk-proj-<project_id>-<nonce>`, sets it as
   `ANTHROPIC_API_KEY`, spawns `claude`.
3. Claude Code sends its first request to the local proxy with that key.
4. Proxy sees an un-injected `kk-proj-*` key, calls the assembler, prepends
   the context block to the system prompt, forwards to the real provider,
   marks the key as injected.
5. Claude responds already knowing the stack/layout/git state/architecture —
   no tool calls spent on discovery.
6. All subsequent requests in the session carry the same key and pass through
   unmodified.

## Error handling

- Missing/unregistered project_id in key → pass through, no injection, no
  error surfaced to the user.
- Assembler failure (fs error, git not available, etc.) → log, pass through
  unmodified.
- Oversized context → truncate per the priority order in §2, never fail the
  request.
- Proxy restart mid-session → injected-set resets; the next request from an
  existing session key gets re-injected once. Acceptable (matches "once per
  process/session" intent closely enough) and simpler than persisting the
  set.

## Testing

- Rust unit tests for the assembler: stack detection, file tree capping, git
  status parsing (including non-git directories), artifact filtering by
  priority, total-size budget truncation ordering.
- Rust unit tests for `derive_codebase_context` upsert: second call on the
  same project replaces rather than duplicates; user-created artifacts
  untouched; verify `artifacts.json` record count stays constant across
  repeated calls.
- Rust unit/integration tests for the proxy injection step: key-pattern
  matching, one-time-only injection per key, correct prepending for both
  Anthropic `system` field and OpenAI `messages` array (including when a
  system message already exists), pass-through behavior on lookup/assembly
  failure.
- Manual verification: run `keyking-claude` in a real registered project with
  `debug` logging on, confirm the injected block appears in the first
  outbound request and not in the second; run two concurrent sessions in two
  different project directories and confirm no cross-contamination.
