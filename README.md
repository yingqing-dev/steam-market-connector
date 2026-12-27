# Steam Market Connector

Current version: **0.1.0**

Bun-based, multi-user **Steam Community Market AI Connector** exposing **one shared core server** through both **MCP** (Streamable HTTP + optional stdio) and a **thin CLI client**. Every user has an isolated in-memory Steam session, scoped Bearer tokens, and isolated trade plans.

- **Mounted MCP clients** (Claude Desktop, Cursor, Antigravity, etc.) connect directly to `/mcp` or stdio.
- **Unmounted mid-session agents, terminal users, and scripts** use the `steam-market` CLI — a thin client over the exact same `/mcp` endpoint with the exact same token, auth scopes, fee checks, and audit trail.

## Requirements

- Bun 1.5+
- A Steam account with access to the Community Market
- A network path to `steamcommunity.com` (from mainland China this normally requires a proxy)

## Quick start

```sh
mise exec -- bun install --frozen-lockfile --ignore-scripts

# Create a user and a trade-capable token. Keep the token file private.
mise exec -- bun run admin -- user create \
  --name yingqing \
  --scope read,trade \
  --token-label local \
  --token-out "$HOME/.config/steam-market-connector/token"

# Start the shared HTTP server (default 127.0.0.1:8787)
mise exec -- bun run start
```

Health check: `GET http://127.0.0.1:8787/health`.
MCP endpoint: `http://127.0.0.1:8787/mcp`.

## Using via CLI (no MCP mount required)

The CLI reads `STEAM_CONNECTOR_TOKEN` / `STEAM_MCP_TOKEN`, or `~/.config/steam-market-connector/token` (falls back to `~/.config/steam-market-mcp/token`).

```sh
# List all server tools
mise exec -- bun run cli -- tools

# Read examples
mise exec -- bun run cli -- status
mise exec -- bun run cli -- fee 555
mise exec -- bun run cli -- inventory --search "Recoil Case"
mise exec -- bun run cli -- price "Recoil Case"
mise exec -- bun run cli -- listings

# Trade examples (requires 'trade' scope)
mise exec -- bun run cli -- prepare-listing --market-hash-name "Recoil Case" --quantity 1 --buyer-pays-cents 185
mise exec -- bun run cli -- execute <planId>
mise exec -- bun run cli -- reconcile <planId>

# Raw generic call
mise exec -- bun run cli -- call steam_fee_calculate '{"buyerPaysCents":555}'
```

Run `mise exec -- bun run cli -- --help` for all commands and flags.

## Using via MCP

For an MCP client that supports headers:

```json
{
  "url": "http://127.0.0.1:8787/mcp",
  "headers": {
    "Authorization": "Bearer <the-token-from-file>"
  }
}
```

For a local stdio client:

```sh
STEAM_MCP_TOKEN="$(cat "$HOME/.config/steam-market-connector/token")" \
  mise exec -- bun run stdio
```

## Login and sessions

There is no terminal input prompt and no automatic QR start. Attach a Steam session once per server process:

1. **QR login.** Call `steam_login_start` (or `cli -- login-start`). Display the returned QR image / `qrUrl` to the user and poll `steam_login_status` until `authenticated`.
2. **Attach an existing community session.** Call `steam_attach_session` (or `cli -- attach --cookie <header>`) with a cookie header containing `steamLoginSecure` (and optionally `sessionid`).

Sessions live only in process memory and are never written to SQLite, logs, or tool output. A server restart clears sessions and expires pending plans.

## Tools

| Tool | CLI shortcut | Scope | Purpose |
| --- | --- | --- | --- |
| `steam_session_status` | `status` | authenticated | Show user, linked Steam id, session and QR login state |
| `steam_login_start` | `login-start` | authenticated | Start QR login; returns a QR image |
| `steam_login_status` | `login-status` | authenticated | Poll QR login state |
| `steam_login_cancel` | `login-cancel` | authenticated | Cancel a pending QR login |
| `steam_attach_session` | `attach` | authenticated | Attach a community cookie session |
| `steam_logout` | `logout` | authenticated | Drop the Steam session and pending plans |
| `steam_inventory` | `inventory` | authenticated | List inventory assets with filters |
| `steam_item_price` | `price` | authenticated | Price overview plus direct order book |
| `steam_order_book` | `book` | authenticated | Bid/ask levels by asset, name or `itemNameId` |
| `steam_price_history` | `history` | authenticated | Median sale series and volume |
| `steam_trade_history` | `trades` | authenticated | Signed-in market history with filters |
| `steam_my_listings` | `listings` | authenticated | Current active listings |
| `steam_fee_calculate` | `fee` | authenticated | Local fee estimate (no session needed) |
| `steam_sell_plan` | `sell-plan` | authenticated | Group marketable inventory with current prices |
| `steam_prepare_listing` | `prepare-listing` | `trade` | Prepare a sell plan using live fees |
| `steam_prepare_update` | `prepare-update` | `trade` | Prepare a price-change plan |
| `steam_prepare_cancel` | `prepare-cancel` | `trade` | Prepare a cancellation plan |
| `steam_execute_plan` | `execute` | `trade` | Recheck and execute a prepared plan |
| `steam_dismiss_plan` | `dismiss` | `trade` | Discard an unexecuted plan |
| `steam_pending_plans` | `pending` | authenticated | List unexecuted plans |
| `steam_plan_status` | `plan` | authenticated | Read a plan, or recent plans |
| `steam_reconcile` | `reconcile` | authenticated | Recheck a plan's listings without submitting again |

Plans expire after five minutes. `verified` means the listing was found in Steam's listing page; it is **not** a sale status. Check `steam_trade_history` for sales. When Steam asks for Mobile confirmation, the plan stays `awaiting_guard` until reconciled.

## Admin CLI

`bun run admin` manages users, tokens, and Steam ID links only:

```sh
mise exec -- bun run admin -- user create --name alice --scope read,trade --token-out /path/to/token
mise exec -- bun run admin -- user list
mise exec -- bun run admin -- user link-steam <user-id> --steam-id <steam-id>
mise exec -- bun run admin -- user unlink-steam <user-id>
mise exec -- bun run admin -- token create --user <user-id> --scope read --token-out /path/to/token
mise exec -- bun run admin -- token list --user <user-id>
mise exec -- bun run admin -- token revoke <token-id>
```

## Security model

- Default binding is `127.0.0.1`. For remote multi-user access, put TLS and access control in front.
- Tokens are stored as SHA-256 hashes; grant `trade` scope only to agents/scripts that should prepare or execute market actions.
- Steam session cookies remain strictly in memory and are never persisted or echoed in errors.
- Steam Guard / Mobile confirmation remains Steam's own final human check when requested.

## Development

```sh
mise exec -- bun run check   # TypeScript
mise exec -- bun test        # unit + MCP HTTP + CLI tests
```

## Repository layout

```
src/
  index.ts             HTTP / stdio server entrypoint
  cli.ts               thin CLI client over the shared MCP HTTP server
  config.ts            environment configuration
  app.ts               app wiring (DB, users, sessions, logins)
  auth/users.ts        users, hashed tokens, scopes, Steam-id links
  storage/database.ts  SQLite schema and opening
  domain/plans.ts      per-user plan store and recovery
  domain/sessions.ts   per-user Steam session manager
  domain/logins.ts     per-user QR login manager
  domain/trades.ts     prepare/execute/recheck/reconcile
  steam/               Steam HTTP, market parsing, fees, cookies, login
  mcp/                 MCP server/tool registration, HTTP and stdio transports
scripts/
  admin.ts             user/token CLI
  migrate-legacy.ts    one-way legacy plan migration
tests/                 TypeScript tests (auth, cookie, plans, MCP HTTP, CLI)
docs/                  architecture and tool reference
```

See [docs/architecture.md](docs/architecture.md) and [docs/tools.md](docs/tools.md).
