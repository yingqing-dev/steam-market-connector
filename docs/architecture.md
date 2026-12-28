# Architecture

## Process model

`src/index.ts` opens the database and creates one `App`. The App owns:

- `UserStore`: users, hashed bearer tokens, scopes, Steam-id links.
- `SessionManager`: per-user verified Steam sessions with optional encrypted storage.
- `LoginManager`: per-user QR login attempts.
- `PlanStore` instances: created per user for plan isolation.

The HTTP entrypoint creates a fresh MCP server and a stateless Streamable HTTP transport for every authenticated request. The per-request server is bound to the resolved `Auth` context. Persistent state is split:

- SQLite: users, token hashes, Steam-id links, plans.
- Process memory: Steam cookies, verified market transports, QR login attempts.

Streamable HTTP sessions are stateless (`sessionIdGenerator` omitted). A client can therefore drop and reconnect without losing server-side user state, and restart recovery requires a configured key.

## Authentication and users

A bearer token is generated once by the admin CLI. The database stores only its SHA-256 hash. `read` is always implied; `trade` is an additional scope. `steam_prepare_*`, `steam_execute_plan` and `steam_dismiss_plan` require `trade`. Session management and read tools require only a valid token.

A user may link one Steam id. Linking is enforced as a unique database constraint and in `SessionManager.attach`; two MCP users cannot share a Steam account. A new session for the same user replaces the previous one.

## Steam sessions

- `steam_login_start` creates a `steam-session` WebBrowser login session, returns the QR challenge as a PNG plus the `s.team` URL, and stores per-user login state.
- `steam_attach_session` accepts a Steam Community cookie header. Only `steamLoginSecure` and `sessionid` are extracted. If `sessionid` is missing, the server requests the community landing page with the login cookie and reads the `sessionid` Steam issues.
- `SessionManager.attach` verifies the identity against `https://steamcommunity.com/market/?l=english`, binds the Steam id, and stores the session in memory.
- `steam_logout` and attaching a new session expire that user's `pending`/`review` plans.
- Startup calls `recoverInterruptedAll` and `invalidatePendingAll`: interrupted `sending` items become `unknown`, skipped items are marked, and old pending intent expires rather than being executed.

With a configured key, SQLite stores encrypted cookies and an optional QR refresh token. Recovery verifies the account before replacing credentials. A failed restore preserves the previous ciphertext. See [local login](tools.md#local-login). The old local-terminal approval gate is removed. The authenticated trade-scope MCP call is the agent action; Steam Mobile confirmation is still the final human gate when Steam asks.

## Plans and trading

`PlanStore` scopes every query by `user_id`. `Trades.prepare` validates the account, inventory/listing, live wallet/fee structure and produces a plan with a five-minute expiry. `Trades.execute`:

1. atomically claims the plan (`pending` → `checking`);
2. re-checks account, asset/listing and live quote;
3. submits one item at a time;
4. never auto-retries writes;
5. stops the batch after a non-`accepted` result;
6. reads back the listing when there is an accepted result.

`verified` means the listing was found in the current listing page. It is not a sale record. Sales are read from `steam_trade_history`; a later sale can remove the listing while the execution record remains `verified`.

Listing readback matches a market item by `marketKey` (`appId/marketHashName`) when present, because inventory descriptions can be English while Steam's listing page returns a localized item name. It falls back to name matching only when `marketKey` is unavailable.

## MCP layer

`src/mcp/server.ts` registers every tool with Zod schemas through the official `McpServer`. Read tools set `readOnlyHint`; execution has write/destructive annotations. `src/mcp/http.ts` enforces `Authorization: Bearer`, returns JSON errors for missing/invalid tokens, and creates a per-request stateless transport. `src/mcp/stdio.ts` uses the same tool registration with a single user resolved from `STEAM_MCP_TOKEN`.

The server exposes no resources or prompts; tools are the interface. Every tool result is JSON inside the standard MCP text content, except `steam_login_start`, which also returns the QR as standard MCP image content.

## Storage schema

- `users(id, name, steam_id UNIQUE, created_at, updated_at)`
- `tokens(id, user_id, token_hash UNIQUE, scopes, label, created_at, last_used_at, revoked_at)`
- `trade_plans(id, user_id, payload, status, created_at, expires_at, updated_at)`

## CLI decision

The admin CLI exists because users and tokens need an out-of-band bootstrap and token rotation. For trading and market queries, `src/cli.ts` is a thin client that uses the same MCP tools in process by default or over HTTP using the official `@modelcontextprotocol/sdk` client and the same Bearer token. It duplicates zero business logic, so CLI callers (humans, scripts, and unmounted mid-session agents) share the exact same auth, scopes, session management, fee checks, plan expiry, duplicate-write protection, and audit path as MCP clients.

## Market data

`App.market` coordinates public price overviews, account order books and wallet-denominated histories. SQLite shares public prices by app, name and currency. Direct data and cooldowns are scoped to the Steam account. Personal listing rows are fetched live. MarketCache coalesces in-flight requests per key. Market analysis is pure and uses the history acquisition time as its cutoff. Trading code never consumes an estimated price as an executable quote.
