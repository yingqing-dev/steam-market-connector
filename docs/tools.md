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
| `steam_item_price` | same filter fields + `currency` |
| `steam_order_book` | same filter fields + `itemNameId`, `currency` |
| `steam_price_history` | same filter fields |
| `steam_trade_history` | filter fields + `page`, `event`, `marketKey` |
| `steam_my_listings` | `page` |
| `steam_fee_calculate` | `buyerPaysCents`, `steamRate`, `publisherRate`, `minimum`, `increment` |
| `steam_sell_plan` | filter fields + `limit`, `currency` |

`steam_trade_history` filters apply only to the requested page. `marketKey` looks like `730/Fever Case`. Recognized event values are `sold`, `bought`, `listed`, `cancelled` and `unknown`. A `sold` event can include the net `amountCents` and `currency`; a bought event may not expose its purchase amount.

`steam_item_price` reports the public price overview and the order book separately. A 429 on one is not converted into a zero price; the error is returned in `priceError` or `bookError`. The order book currency can differ from the requested currency if the session is not in CNY.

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
