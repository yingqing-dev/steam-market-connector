---
name: steam-market-connector
description: Drive Steam Community Market through the local `steam-market` CLI (inventory, prices, order books, fees, trade history, active listings, QR login, and two-phase prepare/execute/reconcile plans) without needing MCP mounted in the current session.
---

# Steam Market Connector CLI

Use this skill whenever the user asks to inspect Steam inventory, prices, order books, trade history, listings, fees, or execute Steam Community Market actions via CLI.

## Commands

Run `steam-market` directly (installed with `bun run link`). In a non-linked worktree, substitute `bun run cli --`.

### Standalone (doctor checks network and token when available)
- `steam-market fee <cents>` — local fee estimate (e.g. `steam-market fee 555`)
- `steam-market doctor [--table]` — check Bun version, token perms, server `/health`, session, and Steam reachability

### Session (local by default, --url for HTTP Server)

Keep the same database path across calls. Local key precedence is STEAM_CONNECTOR_SESSION_KEY, config.json sessionKey, then private session.key beside config.json. Without a key local login disappears on exit. Check doctor before login. Use --wait in the same local process. Older cookies may need one new scan. If decryption fails check the key first. Never print keys or refresh tokens.
- `steam-market status`
- `steam-market login-start --wait --qr-ascii`
- `steam-market login-status` / `login-cancel`
- `steam-market attach --cookie "<header>"` (never echo cookies back into chat or logs)
- `steam-market logout`

### Read-only (add `--table` for human-readable output)
- `steam-market inventory [--search "..."] [--market-hash-name "..."] [--asset-id <id>] [--table]`
- `steam-market price "<marketHashName>"`
- `steam-market book "<marketHashName>" [--item-name-id <id>]`
- `steam-market history "<marketHashName>" [--summary]` — prefer summary for complete-hour statistics.
- `steam-market analyze "<marketHashName>" [--mine] [--target-price-cents 340] [--table]` — use --mine to review existing listings. Check quality.sources, currency, coveragePct and previousCoveragePct. Missing data is unknown. Use below and same separately. Never interpret belowTo24hPct as time to sell. Respect retryAt even with --fresh. Exact-name price can use public data with a connector token and no Steam login.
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
