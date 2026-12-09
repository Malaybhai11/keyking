# KeyKing AI

**Route Claude Code, Codex, and OpenAI-compatible apps through one local AI gateway with encrypted API keys and automatic provider fallback.**

[![Latest Release](https://img.shields.io/github/v/release/Malaybhai11/keyking?style=flat-square)](https://github.com/Malaybhai11/keyking/releases/latest)
[![License: MIT](https://img.shields.io/github/license/Malaybhai11/keyking?style=flat-square)](LICENSE)
[![Built with Rust & Tauri](https://img.shields.io/badge/Rust-Tauri%202%20%2B%20Axum-orange?style=flat-square)](apps/desktop/src-tauri)
[![TypeScript SDK](https://img.shields.io/badge/SDK-keyking--sdk-3178C6?style=flat-square)](apps/sdk)

[Website](https://keyking.ledgion.in) · [Documentation](https://keyking.ledgion.in/docs) · [Desktop Downloads](https://github.com/Malaybhai11/keyking/releases/latest) · [Security Model](SECURITY.md)

![A KeyKing SDK request hits a simulated HTTP 429 on its primary route and streams from the backup](docs/media/keyking-failover.gif)

The demo above is a recorded [SDK failover test](apps/sdk/test/failover.test.ts) using mocked upstreams: when the primary route returns HTTP 429, KeyKing switches routes before the first response chunk reaches the client.

---

## Install

### Desktop Gateway (macOS / Linux / Windows)

```bash
curl -fsSL https://keyking.ledgion.in/install.sh | bash
```

On Windows, download the installer directly from [GitHub Releases](https://github.com/Malaybhai11/keyking/releases/latest).

### Serverless SDK (Node / Edge / CI)

```bash
npm install keyking-sdk
```

---

## Why KeyKing AI?

- **Local key custody** — provider keys live encrypted at rest on your machine (`AES-256-GCM` + `PBKDF2-HMAC-SHA256`), never in plaintext `.env` files scattered across repos.
- **One local endpoint** — point OpenAI-compatible clients and CLI coding agents at `http://127.0.0.1:8787/v1`.
- **Priority Ladder fallback** — define ordered `(provider, model)` pairs and fail over automatically on eligible `429` rate limits or upstream failures.
- **Coding-agent workflows** — terminal wrappers for Claude Code, Codex, Aider, Cursor, and OpenCode (`keyking-claude`, `keyking-codex`, `keyking-aider`, `keyking-cursor`, `keyking-opencode`).
- **Session context handoffs** — seal coding-agent sessions when they finish so the next session can resume with explicit opt-in replay.
- **Multi-provider catalog** — bring your own keys across OpenAI, Anthropic, Groq, Gemini, Mistral, and more.

---

## Quick Usage

### 1. Coding Agent CLI Wrappers

Launch your preferred coding harness through the local KeyKing gateway:

```bash
keyking claude
# or: keyking codex | keyking aider | keyking cursor | keyking opencode
```

### 2. Any OpenAI-Compatible Client

Start the local proxy, then point the client base URL at `http://127.0.0.1:8787/v1`:

```ts
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "http://127.0.0.1:8787/v1",
  apiKey: "your-local-keyking-token",
});

const response = await client.chat.completions.create({
  model: "gpt-4o",
  messages: [{ role: "user", content: "Hello from KeyKing AI" }],
});
```

### 3. Priority Ladder (Serverless SDK)

Use `keyking-sdk` with an exported encrypted vault when running without the desktop proxy:

```ts
import { KeyKing } from "keyking-sdk";

const keyking = new KeyKing({
  vault: process.env.KEYKING_VAULT,
  password: process.env.KEYKING_PASSWORD,
  routingRules: [
    { provider: "Groq", model: "llama-3.3-70b-versatile" },
    { provider: "Anthropic", model: "claude-3-5-sonnet-20241022" },
    { provider: "OpenAI", model: "gpt-4o" },
  ],
});
```

---

## Architecture

```mermaid
flowchart LR
  A[Claude Code / Codex / App] --> B[KeyKing local proxy :8787]
  V[Encrypted local vault] --> B
  B --> C{Priority Ladder}
  C --> D[OpenAI]
  C --> E[Anthropic]
  C --> F[Groq / Gemini / Mistral]
```

| Layer | Implementation |
| :--- | :--- |
| **Desktop shell** | Tauri 2 + Rust + React |
| **Local HTTP proxy** | Axum + Tokio (`127.0.0.1:8787`) |
| **Vault encryption** | AES-256-GCM (12-byte random nonce) + zeroized plaintext |
| **Key derivation** | PBKDF2-HMAC-SHA256 (`310,000` local / `100,000` portable export) |
| **Serverless SDK** | TypeScript (`apps/sdk`, `keyking-sdk`) |
| **Web & docs** | Next.js (`apps/web`) |

### Compatibility Routes

| Interface | Local Route |
| :--- | :--- |
| OpenAI Chat Completions | `/v1/chat/completions` |
| OpenAI Responses (Codex) | `/v1/responses` |
| Anthropic Messages (Claude Code) | `/v1/messages` |

---

## Repository Layout

| Path | Contents |
| :--- | :--- |
| [`apps/desktop`](apps/desktop) | Desktop UI and Rust Tauri backend ([proxy](apps/desktop/src-tauri/src/proxy) & [vault](apps/desktop/src-tauri/src/vault)) |
| [`apps/cli`](apps/cli) | Terminal wrappers (`keyking-claude`, `keyking-codex`, etc.) and session handoffs |
| [`apps/sdk`](apps/sdk) | Zero-trust serverless TypeScript SDK (`keyking-sdk`) & Vitest suite |
| [`apps/web`](apps/web) | Documentation & website (`keyking.ledgion.in`) |
| [`packages/shared-types`](packages/shared-types) | Generated provider catalog and shared types |
| [`tests/benchmarks`](tests/benchmarks) | Latency benchmarks |

---

## Security Boundaries

Provider credentials remain encrypted at rest in the local vault and are decrypted in memory only when dispatching an upstream call. The selected upstream provider receives the prompt and credential needed to serve the request. KeyKing isolates keys from client applications on disk, but cannot defend against malware with host-level access.

See the [full security explanation](https://keyking.ledgion.in/security) and the [Security Review Checklist](SECURITY.md).

---

## Build & Verify Locally

```bash
# SDK unit & failover tests
cd apps/sdk && npm install && npm test && npm run check

# Rust backend & vault crypto tests
cd apps/desktop/src-tauri && cargo test
```

## Documentation

- [AI API key manager overview](https://keyking.ledgion.in/ai-api-key-manager)
- [Use Claude Code with KeyKing AI](https://keyking.ledgion.in/guides/claude-code)
- [KeyKing AI vs LiteLLM](https://keyking.ledgion.in/compare/litellm)
- [Machine-readable LLM context](https://keyking.ledgion.in/llms.txt)

## Contributing & License

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Please never include real credentials, vault passwords, or private prompts in issues or pull requests.

Licensed under [MIT](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for provider catalog attribution.
