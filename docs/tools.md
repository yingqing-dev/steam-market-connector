# MCP tools

All tools return JSON in standard MCP text content. `steam_login_start` additionally returns a QR image. Tool errors are standard MCP tool errors (`isError: true`).

Common defaults and types:

- `appId`: default `730` (CS2).
- `contextId`: default `"2"`.
- `currency`: default `23` (CNY).
- `steamId` defaults to the signed-in Steam account.
- `assetId`, `listingId`, `itemNameId`, `steamId`: decimal strings; keep large ids as strings.
- `page`: default `1`, max `10000`.
- `buyerPaysCents`: buyer's exact total per unit in fen (555 = ¥5.55).
- `planId`: id returned by a `steam_prepare_*` call.

## Local login

The CLI uses in-process MCP by default. Use `--url` for a running HTTP service. Keep the same working directory or set `STEAM_MCP_DB` to an absolute database path (default `data/steam-market.sqlite`).

1. Configure persistence before local QR login. Key precedence is `STEAM_CONNECTOR_SESSION_KEY`, then `sessionKey` in config.json, then an existing `session.key` beside config.json (default `~/.config/steam-market-connector/`, owner-only 0600 on Unix, no symlinks). Keep the key private and stable. Server and stdio only use the environment key. Without a key, sessions live only in memory.
2. Run `steam-market login-start --wait --qr-ascii` and scan with Steam Mobile. Local polling must stay in the same process. Use `steam-market status` in a second process to check recovery.
3. Run `steam-market doctor --table` to distinguish network reachability from market HTTP status. Local checks run against a database snapshot. A successful diagnostic refresh does not persist changes.
4. Account commands try to renew rejected sessions using the encrypted QR refresh token and verify the Steam ID before saving. Older and manually attached sessions may need a new QR login. Retry transient failures later. Check the key before replacing unreadable credentials. `steam-market logout` removes saved credentials. Never replay a trade to test recovery.

## Session tools

| Tool | Inputs | Notes |
| --- | --- | --- |
| `steam_session_status` | none | Shows the MCP user, linked Steam id, verified session and QR login state |
| `steam_login_start` | none | Starts QR login; returns a PNG QR and `s.team` URL |
| `steam_login_status` | none | `idle`, `pending`, `waiting`, `authenticated`, `failed` or `expired` |
| `steam_login_cancel` | none | Cancel a pending QR login; leaves an attached session alone |
| `steam_attach_session` | `cookie` | Accepts a community cookie containing `steamLoginSecure`; `sessionid` is optional |
| `steam_logout` | none | Drops the session and expires pending plans |

## Read tools

| Tool | Inputs |
| --- | --- |
| `steam_inventory` | `steamId`, `appId`, `contextId`, `assetId`, `marketHashName`, `search` |
| `steam_owned_games` | `search`, `fresh` |
| `steam_wishlist` | `search`, `fresh` |
| `steam_deals_for_me` | `search`, `category`, `minDiscount`, `maxPriceCents`, `simplifiedChineseOnly`, `fullControllerOnly`, `limit`, `fresh` |
| `steam_portfolio` | `fresh` |
| `steam_item_price` | same filter fields + `currency` |
| `steam_order_book` | same filter fields + `itemNameId`, `currency` |
| `steam_price_history` | filter fields + `fresh`, `summary` |
| `steam_market_analysis` | filter fields + `currency`, `fresh`, `mine`, `targetPriceCents` |
| `steam_trade_history` | filter fields + `page`, `event`, `marketKey` |
| `steam_my_listings` | `page` |
| `steam_fee_calculate` | `buyerPaysCents`, `steamRate`, `publisherRate`, `minimum`, `increment` |
| `steam_sell_plan` | filter fields + `limit`, `currency` |

`steam_trade_history` filters apply only to the requested page. `marketKey` looks like `730/Fever Case`. Recognized event values are `sold`, `bought`, `listed`, `cancelled` and `unknown`. A `sold` event can include the net `amountCents` and `currency`; a bought event may not expose its purchase amount.

`steam_item_price` reports the public price overview and the order book separately. A 429 on one is not converted into a zero price; the error is returned in `priceError` or `bookError`. The order book currency can differ from the requested currency if the session is not in CNY.

### Market analysis

- `steam-market price "Fracture Case"` accepts an exact name with a connector token even without Steam login. Asset resolution needs login. Missing overview fields trigger authenticated history fallback when available. Original price and book fields retain their own units.
- `steam-market history "Fracture Case" --summary` returns 1, 6, 24, 168 and 720 hour windows. Omit the flag for full JSON.
- `steam-market analyze "Fracture Case" --mine --target-price-cents 340 --table` compares a target and all matching active listings across pages. Omit --mine to skip personal records. Omit --table for sources, timestamps and detailed metrics. Requires read scope. No order is submitted.

Windows end at the last completed UTC hour at data acquisition. The open hour appears as partialHour. Older daily buckets are included only when fully contained. Coverage counts observed hours. Incomplete totals are observed subtotals. Volume comparisons require complete adjacent windows and a positive denominator. Prices are in wallet units. Low, high, change and range use nonzero-volume bucket medians. weightedMedianEstimate is their volume-weighted mean, not a trade-level VWAP.

Book prices use minor units. Spread percentage uses lowest ask. Ask depth sums quantities up to 1%, 3%, 5% and 10% above it. Positions distinguish strictly cheaper quantity (below) from same-price quantity (same). belowTo24hPct divides cheaper volume by complete 24-hour turnover, without forecasting execution time. Currency mismatch disables price comparisons.

Check quality.sources for individual status, cache time and retryAt. An unavailable listings source means positions may be incomplete. Public prices and direct books cache for 60s, history for 30 minutes. --fresh skips data caches but honors 429 cooldowns. All sources failing returns an error.

## Trade tools

| Tool | Inputs | Requires `trade` |
| --- | --- | --- |
| `steam_prepare_listing` | `assetId` or `assetIds` or `marketHashName` + `quantity`, `buyerPaysCents`, plus account/game fields | yes |
| `steam_prepare_update` | `listingId`, `buyerPaysCents`, plus `appId`/`contextId` | yes |
| `steam_prepare_cancel` | `listingId`, plus `appId`/`contextId` | yes |
| `steam_execute_plan` | `planId` | yes |
| `steam_dismiss_plan` | `planId` | yes |
| `steam_pending_plans` | none | no |
| `steam_plan_status` | optional `planId` | no |
| `steam_reconcile` | `planId` | no |

A prepared plan is valid for five minutes. `steam_execute_plan` re-checks the account, inventory or listing, and the live fee quote before sending. It never retries a write. Steam Mobile confirmation can cause `awaiting_guard`; call `steam_reconcile` after the user confirms.

Plan statuses:

- `pending`: prepared and ready to execute, within the five-minute window.
- `checking`: claimed by an execution.
- `sending`: an item was sent; an interrupted one becomes `unknown` after restart.
- `accepted`: Steam accepted the request; not a sale.
- `awaiting_guard`: waiting for Steam Mobile confirmation.
- `rejected`, `blocked`, `skipped`, `unknown`: see the item message.
- `partial`: a batch stopped partway.
- `verified`: the listing was verified in the current listing response.
- `expired` / `dismissed`: not executable.

`verified` is not a sale status. Use `steam_my_listings` for current active listings and `steam_trade_history` for completed sales.

## Cart and purchase tools

| Tool | Inputs | Requires `trade` |
| --- | --- | --- |
| `steam_cart` | none | no |
| `steam_prepare_purchase` | `appId`, `expectedCents` | no |
| `steam_execute_purchase` | `planId`, `confirm: true` | yes |

`steam_prepare_purchase` is read-only: it checks the live CNY price against `expectedCents`, reads wallet balance and owned games, and returns a 5-minute plan id. `steam_execute_purchase` re-checks the price and only adds the package to the Steam cart; final payment must be completed in the browser at `checkoutUrl` because `checkout.steampowered.com` requires checkout-domain cookies.

## Examples

```json
{"name":"steam_session_status","arguments":{}}
```

```json
{"name":"steam_prepare_listing","arguments":{"marketHashName":"Recoil Case","quantity":3,"buyerPaysCents":185}}
```

The response contains a plan `id`; pass it to execution:

```json
{"name":"steam_execute_plan","arguments":{"planId":"<plan id>"}}
```

A typical signed-in result includes the user's linked Steam id. Never pass a token or session cookie into a chat message; the MCP client should be configured with the token header.
