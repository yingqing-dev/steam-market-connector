# AGENTS.md — steam-market-connector

Repository-level guidelines for AI coding agents working on `steam-market-connector`.

## Architecture invariants

- **One authoritative core, three thin entries**: `src/` exposes MCP HTTP, MCP stdio, and the thin `src/cli.ts` client. Do not duplicate auth, fee checks, session state, or trade execution logic in the CLI.
- **No surprise daemons**: CLI commands (`fee`, `doctor`) run offline; server-backed CLI commands report a clear error when the server is unreachable instead of spawning background processes.
- **Session privacy**: Steam cookies stay strictly in memory by default. Encrypted SQLite persistence (`encrypted_sessions` table, AES-256-GCM) is strictly opt-in via `STEAM_CONNECTOR_SESSION_KEY`, and `logout` always deletes any persisted row.
- **Trade safety**: Keep two-phase plans (`prepare` -> `execute` -> `reconcile`). Never auto-retry writes. Never conflate `verified` (present in active listings) with completed sales (`steam_trade_history`).

## Directory conventions

- `src/` — application source only; **no `*.test.ts` files inside `src/`**.
- `tests/` — all unit, integration, and consistency tests (including `tests/consistency.test.ts`).
- `skills/steam-market-connector/` — canonical Agent Skill bundled with the repo (`bun run link` symlinks it into `~/.agents/skills/`).
- `scripts/install-local.ts` — invoked via `bun run link` (does not override built-in `bun link`); runs `bun link` + symlinks the bundled Skill into `~/.agents/skills/`. **Always use `bun run link`, not bare `bun link`**, so the global CLI and Skill stay linked together.
- `scripts/admin.ts` — operator CLI for users, tokens, and Steam ID links only.

## Versioning & consistency

- Single source of truth for version: `package.json` (imported via `src/version.ts`). Never hardcode version numbers in `src/config.ts` or `src/cli.ts`.
- Keep `README.md` version string (`当前版本：**x.y.z**`) in sync with `package.json`; `tests/consistency.test.ts` enforces this as well as 1:1 parity between registered MCP tools and CLI `COMMAND_TO_TOOL`.
- During early `0.1.x` development, bump patch versions (`0.1.1`, `0.1.2`, ...) unless explicitly instructed otherwise.

## Verification

Before committing any change:

```sh
bun run check
bun test
```

Never commit `data/`, `*.sqlite*`, `.env`, tokens, cookies, or real account/listing records.
