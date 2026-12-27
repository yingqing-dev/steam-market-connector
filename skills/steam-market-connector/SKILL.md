---
name: steam-market-connector
description: Drive Steam Community Market through the local `steam-market` CLI (inventory, prices, order books, fees, trade history, active listings, QR login, and two-phase prepare/execute/reconcile plans) without needing MCP mounted in the current session.
---

# Steam Market Connector CLI

Use this skill whenever the user asks to inspect Steam inventory, prices, order books, trade history, listings, fees, or execute Steam Community Market actions via CLI.

## Commands

Run `steam-market` directly (global `bun link` command). In a non-linked worktree, substitute `bun run cli --`.

### Offline (no server or token required)
- `steam-market fee <cents>` — local fee estimate (e.g. `steam-market fee 555`)
- `steam-market doctor [--table]` — check Bun version, token perms, server `/health`, session, and Steam reachability

### Session (requires running server)
- `steam-market status`
- `steam-market login-start --qr-out /tmp/steam-qr.png --qr-ascii`
- `steam-market login-status` / `login-cancel`
- `steam-market attach --cookie "<header>"` (never echo cookies back into chat or logs)
- `steam-market logout`

### Read-only (add `--table` for human-readable output)
- `steam-market inventory [--search "..."] [--market-hash-name "..."] [--asset-id <id>] [--table]`
- `steam-market price "<marketHashName>"`
- `steam-market book "<marketHashName>" [--item-name-id <id>]`
- `steam-market history "<marketHashName>"`
- `steam-market trades [--page 1] [--event sold|bought|listed|cancelled] [--market-key "730/..."] [--table]`
- `steam-market listings [--page 1] [--table]`
- `steam-market sell-plan [--limit N]`

### Trading (two-phase, requires `trade` token scope)
1. Prepare a 5-minute plan:
   - `steam-market prepare-listing --market-hash-name "<name>" --quantity <n> --buyer-pays-cents <cents>`
   - `steam-market prepare-update --listing-id <id> --buyer-pays-cents <cents>`
   - `steam-market prepare-cancel --listing-id <id>`
2. Execute immediately when the user explicitly authorized the price/item:
   - `steam-market execute <planId>`
3. Reconcile after Steam Mobile confirmation (`awaiting_guard`) or timeout (`unknown`):
   - **Immediately launch** `steam-market reconcile <planId> --wait` (polls every 4s up to 180s until `verified`) — do NOT ask the user to come back and say "confirmed" when you can poll automatically.
4. Inspect / discard:
   - `steam-market pending [--table]`
   - `steam-market plan [planId] [--table]`
   - `steam-market dismiss <planId>`

### Escape hatch
- `steam-market tools` — list every MCP tool exposed by the server
- `steam-market call <toolName> '<json>'` — invoke any tool directly

## Operating rules

1. **Never auto-start a surprise daemon.** If `steam-market` says the server is unreachable, run `steam-market doctor --table` or ask/start `bun run start` inside `steam-market-connector`.
2. **Never confuse `verified` with a sale.** `verified` only means the listing appeared in Steam's active listings response. Always check `steam-market trades --event sold` for completed sales.
3. **Never blindly replay writes.** If execution reports `unknown` or `awaiting_guard`, call `reconcile` and check `listings` first.
4. **Never leak tokens or cookies** into chat output, files, or logs. Token lives at `~/.config/steam-market-connector/token` (or `STEAM_CONNECTOR_TOKEN`).
