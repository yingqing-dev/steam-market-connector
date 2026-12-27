# Steam Market Connector

Current version: **0.1.2** · License: [MIT](LICENSE)

Bun-based, multi-user **Steam Community Market AI Connector**. One clean core engine exposes both **MCP** and **CLI** interfaces with scoped Bearer tokens, isolated in-memory Steam sessions, and audited trade plans.

## Choose the mode you need

Most users only need **one** of these three modes — they share the same core logic without forcing unused infrastructure on you:

| Mode | Best for | Needs a background server? | Command |
| --- | --- | --- | --- |
| **CLI mode** | Terminal users, shell scripts, mid-session agents without MCP mounted | **No** for offline commands (`fee`); connects to an existing server for session/market commands (never auto-starts a daemon) | `steam-market ...` / `bun run cli -- ...` |
| **MCP stdio mode** | Desktop hosts (Claude Desktop, Cursor) that manage the child process for you | **No** (host spawns and stops it automatically) | `bun run stdio` |
| **Server mode** (HTTP MCP) | Multi-user setups, persistent in-memory Steam sessions, shared by multiple agents/CLIs | **Yes** (run manually or manage with `launchd`/`systemd`) | `bun run start` |

## Requirements

- Bun 1.5+
- A Steam account with access to the Community Market
- A network path to `steamcommunity.com` (from mainland China this normally requires a proxy)

## Quick start

```sh
bun install --frozen-lockfile --ignore-scripts

# Optional: install the global 'steam-market' command AND symlink the Agent Skill into ~/.agents/skills/
bun run link
# Note: `bun link` points to this directory's code (re-running it in another
# clone/worktree overwrites the link), while the Bun version at runtime comes
# from whichever directory you invoke `steam-market` from (`#!/usr/bin/env bun`).

# Create a user and a trade-capable token (kept private)
bun run admin -- user create \
  --name yingqing \
  --scope read,trade \
  --token-label local \
  --token-out "$HOME/.config/steam-market-connector/token"

# Start the HTTP server (default 127.0.0.1:8787) only when using Server / remote CLI mode
bun run start
```

Health check: `GET http://127.0.0.1:8787/health`.
MCP endpoint: `http://127.0.0.1:8787/mcp`.

## CLI usage

Reads `STEAM_CONNECTOR_TOKEN` / `STEAM_CONNECTOR_URL`, or `~/.config/steam-market-connector/token`.

```sh
# Works offline — no server or token required
steam-market fee 555
steam-market doctor --table

# Session & market commands (connect to your running server)
steam-market status
steam-market login-start --qr-out /tmp/steam-qr.png --qr-ascii
steam-market inventory --search "Recoil Case" --table
steam-market price "Recoil Case"
steam-market listings --table
steam-market trades --event sold --table

# Trade commands (require 'trade' token scope)
steam-market prepare-listing --market-hash-name "Recoil Case" --quantity 1 --buyer-pays-cents 185
steam-market execute <planId>
steam-market reconcile <planId>

# Escape hatch for any MCP tool
steam-market tools
steam-market call steam_fee_calculate '{"buyerPaysCents":555}'
```

If you didn't run `bun link`, replace `steam-market` with `bun run cli --`.

## MCP usage

### Streamable HTTP (Server mode)

```json
{
  "url": "http://127.0.0.1:8787/mcp",
  "headers": {
    "Authorization": "Bearer <token>"
  }
}
```

### Stdio (no background server)

```sh
STEAM_MCP_TOKEN="$(cat "$HOME/.config/steam-market-connector/token")" bun run stdio
```

## Tools

| Tool | CLI shortcut | Scope | Purpose |
| --- | --- | --- | --- |
| `steam_session_status` | `status` | authenticated | Show user, linked Steam id, session and QR login state |
| `steam_login_start` | `login-start` | authenticated | Start QR login; save PNG with `--qr-out <path>` in CLI |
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
| `steam_fee_calculate` | `fee` | none (CLI) / authenticated (MCP) | Local fee estimate |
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
bun run admin -- user create --name alice --scope read,trade --token-out /path/to/token
bun run admin -- user list
bun run admin -- user link-steam <user-id> --steam-id <steam-id>
bun run admin -- user unlink-steam <user-id>
bun run admin -- token create --user <user-id> --scope read --token-out /path/to/token
bun run admin -- token list --user <user-id>
bun run admin -- token revoke <token-id>
```

## Security model

- Default binding is `127.0.0.1`. For remote multi-user access, put TLS and access control in front.
- Tokens are stored as SHA-256 hashes; grant `trade` scope only to callers that should prepare or execute market actions.
- Steam session cookies remain strictly in memory by default and are never logged or echoed in errors. To opt into encrypted persistence across restarts using the existing SQLite database, set `STEAM_CONNECTOR_SESSION_KEY` (AES-256-GCM); logging out immediately deletes the stored ciphertext.
- Steam Guard / Mobile confirmation remains Steam's own final human check when requested.

## Development

```sh
bun run check   # TypeScript
bun test        # unit + MCP HTTP + CLI tests
```

See [docs/architecture.md](docs/architecture.md) and [docs/tools.md](docs/tools.md).
