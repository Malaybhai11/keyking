# Session Context Handoff — Design Spec

Status: Implemented — 2026-08-31

## Problem

Automatic context injection (see `2026-08-27-automatic-context-injection-design.md`)
gave agents a *spatial* briefing: tech stack, file tree, git state, HIGH-priority
artifacts. It answers "what does this repo look like right now?"

It has no *temporal* memory. Every session starts amnesiac about the session
before it, so the user re-explains by hand:

- what was decided last time and why,
- what was deliberately left alone,
- what was half-finished when they stopped.

The most expensive case is the last one. An agent that does not know work was
left uncommitted in the tree will happily rewrite it. The injected git status
shows *that* files are dirty, but nothing about the intent behind them.

Artifacts do not solve this. They are curated, long-lived documents the user
maintains deliberately; a session handoff is disposable, automatic, and about a
specific window of time. Filing every session as an artifact would drown the
HIGH-priority bundle in noise.

## Goals

- When an agent session ends, seal what happened into a durable record without
  the user doing anything.
- With replay enabled, include recent records in the existing context block at
  the start of the next session in that workspace.
- Capture and store records locally by default. Replay and AI summaries are separate opt-ins.
- Bounded token cost — handoffs share the existing context budget and have their
  own place in its truncation cascade.
- Never break a coding session. Every failure path degrades to "no handoff".

## Non-goals

- Storing conversation transcripts. Assistant output and tool results are never
  captured. Only the user's own stated intent plus what git already records.
- Cross-project handoffs. Records are scoped to one `project_id`.
- Mid-session re-injection when a handoff is sealed elsewhere.

## Architecture

### 1. Live session ledger

`ProxyRouter` holds `live_sessions: HashMap<String, LiveSession>`, keyed by the
full `kk-proj-<project_id>-<nonce>` session key that already identifies a session.

A `LiveSession` records the git HEAD sha and branch **at launch** — the anchor
for the eventual delta — plus turn count, models seen, the session objective, and
the latest user turn.

Sessions open two ways:

- **Wrapper announcement** (preferred). `POST /session/open` from
  `apps/cli/src/harness.js` at launch. This is the only way to know *which
  harness* is running and to anchor the git delta before the agent touches
  anything.
- **Lazily**, on the first proxied request bearing an unseen `kk-proj-*` key.
  Covers clients pointed at the gateway without a KeyKing wrapper; harness is
  recorded as `unknown`.

Every proxied turn calls `track_turn`, not just the injected first one, so turn
counts and latest intent stay accurate.

### 2. Sealing

Sealing converts a `LiveSession` into a `HandoffRecord` using only local git:

| Field | Source |
| --- | --- |
| `commits` | `git log --oneline <head_at_start>..HEAD` |
| `files_touched` | `git diff --name-only <range>` plus dirty paths |
| `diff_stat` | `git diff --shortstat <range>` |
| `uncommitted` | `git status --short` |
| `branch_start` / `branch_end` | HEAD at launch vs. at seal |
| `objective` | the session's first user turn |
| `turn_count`, `models_used` | observed proxy traffic |

Non-git directories seal successfully with empty deltas rather than failing.

Three triggers:

1. **Wrapper exit** — `POST /session/seal` when the agent process exits. The
   precise boundary. Cursor is excluded: it is a GUI editor whose process exiting
   says nothing about whether the chat session is over.
2. **Idle timeout** — a 60-second sweeper seals sessions quiet for longer than
   `idle_timeout_secs` (default 30 min). Backstops crashes, `kill -9`, and
   wrapper-less clients.
3. **Manual** — `keyking handoff seal`.

A session with no commits, no touched files, no objective, and no real turns is
discarded rather than stored (`is_substantive`). Re-sealing the same session key
updates the record in place, preserving the pin and any user note.

### 3. Storage and retention

`handoffs.json` in the vault data dir, beside `projects.json` and
`artifacts.json`. Per project, the newest `MAX_HANDOFFS_PER_PROJECT` (20)
unpinned records are kept. Pinned records are exempt from eviction and take
priority when replay is enabled. File updates use a shared lock and atomic
replacement. A failed write leaves the session available for retry.

### 4. Replay

When automatic replay is enabled, `collect_recent_handoffs` renders the top `replay_count` (default 2) records —
pinned first, then newest — into a "Session Handoff" section of the same
`[KeyKing Project Context]` block that already carries the spatial briefing.

The budget cascade in `assemble_project_context` gains two steps. Full order:

1. File tree → top-level directories only
2. **Handoffs → most recent one only** (depth traded before detail)
3. Git log → 1 entry, status → 3 lines
4. Artifact bodies → 150 chars
5. **Handoff narrative → 200 chars** (deterministic facts kept whole)

### 5. Opt-in narrative pass

Off by default. When `llm_summary_enabled` is set, sealing spends one small call
— routed through KeyKing's own gateway like any other request — to produce
`summary`, `open_threads`, and `next_step` from the deterministic facts plus the
user's stated objective.

The prompt uses recorded Git details and can include the opening instruction
and latest user turn when prompt capture is enabled. The deterministic record
is saved first and remains available if the provider request fails.

### 6. Settings

`handoff_settings.json`, all values clamped on load:

| Setting | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Master switch for capture, sealing, and replay |
| `llm_summary_enabled` | `false` | Spend a call per seal on the narrative |
| `capture_objective` | `true` | Store the opening instruction locally |
| `replay_enabled` | `false` | Send recent handoffs with the first model request in the next session |
| `replay_count` | `2` | Maximum handoffs replayed per new session (1–5) |
| `idle_timeout_secs` | `1800` | Idle seal threshold (60s–24h) |
| `summary_model` | `gpt-4o-mini` | Model for the narrative pass |

## Surfaces

- **Desktop**: `HandoffTimeline` component, a fourth view mode in Context
  Manager. Browse, pin, annotate, delete, change settings, and preview the exact
  block the next session will receive.
- **CLI**: `keyking handoff [n]` (timeline plus live sessions),
  `keyking handoff seal`, `keyking handoff settings`.
- **Tauri commands**: `list_handoffs`, `delete_handoff`, `set_handoff_pinned`,
  `set_handoff_note`, `get_handoff_settings`, `save_handoff_settings`,
  `preview_handoff_replay`.

## Privacy

Handoff records are stored in the desktop user's app data directory. Automatic
replay and AI summaries are off by default. Enabling replay includes recorded
context in a later request to the configured model provider. Enabling AI
summaries sends context in a separate request after a session ends.

The prompt capture setting governs storage of the opening instruction and
collection of the latest user turn for summaries. Disabling it also omits the
stored objective from automatic replay. Assistant replies, tool calls, and
tool results are excluded from capture.

The loopback handoff API uses a per-process credential stored in a private
file under the desktop user's app data directory. Live listings return
session metadata and IDs for manual sealing.

## Error handling

- Unknown project id, missing project record, git unavailable, assembly failure
  → no handoff, request proxied unchanged.
- Seal on an unknown session key → no-op returning `sealed: false`.
- Gateway unreachable from the CLI → wrapper exits normally; the idle sweeper
  seals the session on the gateway's next tick.
- Proxy restart mid-session → the in-memory ledger is lost, so that session is
  not sealed. Previously sealed records remain available for replay.

## Testing

Handoff-specific coverage:

- Delta capture: commits made mid-session, uncommitted work, non-git
  directories, branch movement.
- Persistence: re-seal updates in place; pins and notes survive; retention
  evicts oldest unpinned only and never crosses projects.
- Lifecycle: every turn tracked; wrapper-declared harness survives turn one;
  lazy open without a wrapper; seal clears the ledger; unknown keys no-op.
- Replay: a sealed session's commits and objective appear in the next session's
  system prompt; a first-ever session is told there is no history.
- Idle sweeper seals only stale sessions.
- Opt-outs: `enabled: false` stops capture entirely; `capture_objective: false`
  stores no prompt text; non-project keys are never tracked.
- HTTP contract: the exact JSON field names `apps/cli/src/handoff.js` sends and
  reads, so a rename on either side fails loudly.
