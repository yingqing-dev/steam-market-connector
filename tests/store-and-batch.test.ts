import { expect, test } from "bun:test";
import { parseCliArgs, runCli } from "../src/cli";
import { suggestValidPrices } from "../src/steam/fees";
import { parseAccountHistory, searchStoreGames } from "../src/steam/store";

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
