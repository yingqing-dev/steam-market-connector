import { expect, test } from "bun:test";
import { parseTradeOffers, parseWalletBalance } from "../src/steam/account";
import { openDatabase } from "../src/storage/database";
import { MarketCache } from "../src/storage/market-cache";

test("parseWalletBalance parses modern SPA label and classic g_rgWalletInfo", () => {
  const spaHtml = `{"label":"View my wallet: \\u003c1\\u003e¥35.49\\u003c/1\\u003e","href":"https://store.steampowered.com/steamaccount/"}`;
  expect(parseWalletBalance(spaHtml)).toEqual({
    currency: "CNY",
    balanceCents: 3549,
    formatted: "¥35.49",
    source: "market_page",
  });

  const classicHtml = `<script>var g_rgWalletInfo = {"wallet_currency":23,"wallet_balance":"12345"};</script>`;
  expect(parseWalletBalance(classicHtml)).toEqual({
    currency: "CNY",
    balanceCents: 12345,
    formatted: "¥123.45",
    source: "market_page",
  });

  expect(() => parseWalletBalance("<html>no wallet here</html>")).toThrow(
    "wallet balance",
  );
});

test("parseTradeOffers extracts partner, date, direction, and filters by search", () => {
  const html = `
    <div class="tradehistoryrow">
      <div class="tradehistory_date">13 Dec, 2026<div class="tradehistory_timestamp">2:40am</div></div>
      <div class="tradehistory_event_description">You traded with "Alice".</div>
      <div class="tradehistory_items_plusminus">+</div>
      <div>Fracture Case</div>
    </div>
    <div class="tradehistoryrow">
      <div class="tradehistory_date">10 Dec, 2026<div class="tradehistory_timestamp">7:33am</div></div>
      <div class="tradehistory_event_description">You traded with "Bob".</div>
      <div class="tradehistory_items_plusminus">-</div>
      <div>Recoil Case</div>
    </div>
  `;
  const all = parseTradeOffers(html);
  expect(all.length).toBe(2);
  expect(all[0]).toMatchObject({
    partner: "Alice",
    received: true,
    sent: false,
  });
  expect(all[1]).toMatchObject({ partner: "Bob", received: false, sent: true });

  const filtered = parseTradeOffers(html, { search: "Fracture Case" });
  expect(filtered.length).toBe(1);
  expect(filtered[0]!.partner).toBe("Alice");
});

test("MarketCache caches values, respects TTL, and supports fresh bypass", async () => {
  const db = openDatabase(":memory:");
  const cache = new MarketCache(db);
  let calls = 0;
  const fetcher = async () => ({ n: ++calls });

  const first = await cache.getOrFetch("k1", 60_000, fetcher);
  expect(first.cached).toBe(false);
  expect(first.value).toEqual({ n: 1 });

  const second = await cache.getOrFetch("k1", 60_000, fetcher);
  expect(second.cached).toBe(true);
  expect(second.value).toEqual({ n: 1 });
  expect(calls).toBe(1);

  // Bypass cache with fresh=true
  const bypassed = await cache.getOrFetch("k1", 60_000, fetcher, {
    fresh: true,
  });
  expect(bypassed.cached).toBe(false);
  expect(bypassed.value).toEqual({ n: 2 });

  // Expired entries are evicted cleanly
  cache.set("expired", { ok: true }, -10);
  expect(cache.get("expired")).toBeUndefined();
  db.close();
});
