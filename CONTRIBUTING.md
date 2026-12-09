# Contributing to KeyKing AI

Thank you for contributing to KeyKing AI!

## Repository Layout

| Directory | Purpose |
| :--- | :--- |
| `apps/desktop` | Tauri 2 + React desktop app and Rust Axum/Tokio local proxy + AES-256-GCM vault (`src-tauri/`) |
| `apps/cli` | Terminal wrappers & session handoff CLI (`keyking`, `keyking-claude`, `keyking-codex`, `keyking-aider`, `keyking-cursor`, `keyking-opencode`) |
| `apps/sdk` | Zero-trust serverless TypeScript SDK (`keyking-sdk`) with Vitest test suite |
| `apps/web` | Marketing site and documentation (`keyking.ledgion.in`) |
| `apps/control-plane` | Optional control-plane service |
| `packages/shared-types` | Generated provider catalog and shared TypeScript types |
| `tests/benchmarks` | Latency benchmark scripts |

## Running Tests Locally

### Serverless SDK (`apps/sdk`)

```bash
cd apps/sdk
npm install
npm test
npm run check
```

### Rust Desktop Backend & Local Proxy (`apps/desktop/src-tauri`)

```bash
cd apps/desktop/src-tauri
cargo test
```

## Pull Request Guidelines

1. Keep PRs focused and include tests for routing, crypto, or protocol changes.
2. Follow [SECURITY.md](SECURITY.md): never commit real API keys, vault passphrases, `.env` files, or private prompts in fixtures or logs.
3. Prefer adding verification under `apps/sdk/test/`, `apps/desktop/src-tauri/src/`, or `tests/` rather than scratch files in the repository root.
