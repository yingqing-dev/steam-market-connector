import { expect, test } from "bun:test";
import { parseCliArgs, runCli } from "../src/cli";
import { suggestValidPrices } from "../src/steam/fees";
import { parseAccountHistory, searchStoreGames } from "../src/steam/store";
import { parseOwnedGames, parseWishlist } from "../src/steam/library";
import {
  findPackageId,
  parseCart,
  STEAM_CHECKOUT_URL,
} from "../src/steam/cart";

test("suggestValidPrices catches Steam rounding gaps and suggests nearest valid totals", () => {
  expect(suggestValidPrices(333)).toEqual({ exact: true });
  expect(suggestValidPrices(332)).toEqual({
    exact: false,
    lower: 331,
    higher: 333,
  });
});

test("searchStoreGames parses Steam storesearch JSON response", async () => {
  const mockFetch = (async () =>
    new Response(
      JSON.stringify({
        items: [
          {
            id: 413150,
            name: "Stardew Valley",
            price: { currency: "CNY", final: 4800 },
          },
          {
            id: 730,
            name: "Counter-Strike 2",
            price: { currency: "CNY", final: 0 },
          },
        ],
      }),
      { status: 200 },
    )) as unknown as typeof fetch;
  const rows = await searchStoreGames("Stardew", { cc: "CN" }, mockFetch);
  expect(rows).toEqual([
    {
      id: 413150,
      name: "Stardew Valley",
      currency: "CNY",
      priceCents: 4800,
      priceFormatted: "¥48.00",
      storeUrl: "https://store.steampowered.com/app/413150/",
    },
    {
      id: 730,
      name: "Counter-Strike 2",
      currency: "CNY",
      priceCents: 0,
      priceFormatted: "Free",
      storeUrl: "https://store.steampowered.com/app/730/",
    },
  ]);
});

test("parseAccountHistory extracts wallet ledger rows", () => {
  const html = `
    <table>
      <tr class="wallet_table_row">
        <td class="wht_date">2026 年 12 月 26 日</td>
        <td class="wht_items">Steam 社区市场</td>
        <td class="wht_type">7 市场交易 钱包</td>
        <td class="wht_total">¥ 13.87 资金</td>
        <td class="wht_wallet_balance">¥ 35.49</td>
      </tr>
    </table>`;
  expect(parseAccountHistory(html)).toEqual([
    {
      date: "2026 年 12 月 26 日",
      item: "Steam 社区市场",
      type: "7 市场交易 钱包",
      total: "¥ 13.87 资金",
      balance: "¥ 35.49",
    },
  ]);
});

test("parseOwnedGames reads valve-ssr-data OwnedGames query and legacy rgGames", () => {
  const ssrData = {
    renderContext: {
      queryData: JSON.stringify({
        queries: [
          {
            queryKey: ["OwnedGames", "76561199179166024", "schinese"],
            state: {
              data: {
                games: [
                  {
                    appid: 413150,
                    name: "Stardew Valley",
                    playtime_forever: 60,
                    rtime_last_played: 1798700000,
                  },
                  {
                    appid: 730,
                    name: "Counter-Strike 2",
                    playtime_forever: 1980,
                  },
                ],
              },
            },
          },
        ],
      }),
    },
  };
  const ssrHtml = `<script type="application/json" id="valve-ssr-data">${JSON.stringify(ssrData)}</script>`;
  expect(parseOwnedGames(ssrHtml)).toEqual([
    {
      appId: 730,
      name: "Counter-Strike 2",
      playtimeMinutes: 1980,
      lastPlayedAt: null,
    },
    {
      appId: 413150,
      name: "Stardew Valley",
      playtimeMinutes: 60,
      lastPlayedAt: 1798700000,
    },
  ]);

  const legacyHtml = `var rgGames = [{"appid":322330,"name":"Don't Starve Together","playtime_forever":228}];`;
  expect(parseOwnedGames(legacyHtml)).toEqual([
    {
      appId: 322330,
      name: "Don't Starve Together",
      playtimeMinutes: 228,
      lastPlayedAt: null,
    },
  ]);
  expect(parseOwnedGames("<html>no game data</html>")).toEqual([]);
});

test("parseWishlist reads WishlistSortedFiltered SSR query", () => {
  const ssrData = {
    renderContext: {
      queryData: JSON.stringify({
        queries: [
          {
            queryKey: [
              "WishlistSortedFiltered",
              "76561199179166024",
              0,
              {},
              null,
            ],
            state: {
              data: {
                steamid: "76561199179166024",
                items: [{ appid: 996770, name: "Moving Out" }],
              },
            },
          },
        ],
      }),
    },
  };
  const html = `<script type="application/json" id="valve-ssr-data">${JSON.stringify(ssrData)}</script>`;
  expect(parseWishlist(html)).toEqual([{ appId: 996770, name: "Moving Out" }]);
  expect(parseWishlist("<html>no wishlist</html>")).toEqual([]);
});

test("parseCart reads shopping_cart SSR data and findPackageId extracts base subid", () => {
  const ssrData = {
    renderContext: {
      queryData: JSON.stringify({
        queries: [
          {
            queryKey: ["shopping_cart", "account", 123],
            state: {
              data: {
                line_items: [
                  {
                    line_item_id: "99",
                    packageid: 578554,
                    is_valid: true,
                    price_when_added: {
                      amount_in_cents: "2880",
                      formatted_amount: "¥ 28.80",
                    },
                  },
                ],
                subtotal: {
                  amount_in_cents: "2880",
                  formatted_amount: "¥ 28.80",
                  currency_code: 23,
                },
                is_valid: true,
              },
            },
          },
          {
            queryKey: ["validate_checkout", "account", 123],
            state: {
              data: {
                cart_items: [
                  {
                    line_item_id: "99",
                    store_item: { name: "A Little to the Left" },
                  },
                ],
              },
            },
          },
        ],
      }),
    },
  };
  const html = `<script type="application/json" id="valve-ssr-data">${JSON.stringify(ssrData)}</script>`;
  expect(parseCart(html)).toEqual({
    lineItems: [
      {
        lineItemId: "99",
        packageId: 578554,
        name: "A Little to the Left",
        priceCents: 2880,
        formattedPrice: "¥ 28.80",
      },
    ],
    subtotalCents: 2880,
    formattedSubtotal: "¥ 28.80",
    currencyCode: 23,
    isValid: true,
    checkoutUrl: STEAM_CHECKOUT_URL,
  });
  expect(findPackageId('<input name="subid" value="578554">')).toBe(578554);
  expect(findPackageId("<html>none</html>")).toBeUndefined();
});

test("batch-list and prepare-listing reject unreachable prices locally with zero network call", async () => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(
    [
      "batch-list",
      "--market-hash-name",
      "Fracture Case",
      "--prices",
      "332,336",
    ],
    {
      env: {},
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
    },
  );
  expect(code).toBe(1);
  expect(err.join("\n")).toContain("zero network call");
  expect(err.join("\n")).toContain("332");
  expect(err.join("\n")).toContain("331/333");

  const rec = parseCliArgs(["reconcile", "p1", "p2", "p3", "--wait"], {});
  expect(rec.planIds).toEqual(["p1", "p2", "p3"]);
  expect(rec.wait).toBe(true);
});
