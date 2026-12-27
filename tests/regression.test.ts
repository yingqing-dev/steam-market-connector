import { expect, test } from "bun:test";
import { calculateFees, estimate } from "../src/steam/fees";
import { Trades } from "../src/domain/trades";
import { openDatabase } from "../src/storage/database";
import { UserStore } from "../src/auth/users";
import { PlanStore } from "../src/domain/plans";
import type { MarketTransport } from "../src/steam/types";
import { SteamClient } from "../src/steam/client";

function testStore() {
  const db = openDatabase(":memory:");
  const user = new UserStore(db).createUser({ name: "test" });
  return new PlanStore(db, user.id);
}

for (const [gross, net] of [
  [555, 483],
  [699, 609],
  [600, 522],
  [520, 453],
  [159, 139],
  [168, 147],
  [400, 349],
  [3, 1],
  [119, 104],
]) {
  test("CS2 buyer price " + gross, () => {
    const f = calculateFees(gross);
    expect(f.sellerReceivesCents).toBe(net);
    expect(net + f.steamFeeCents + f.publisherFeeCents).toBe(
      gross === 159 ? 158 : gross,
    );
  });
}
test("minimum and zero publisher fee", () => {
  expect(() => calculateFees(2)).toThrow();
  expect(calculateFees(2, 0.05, 0).sellerReceivesCents).toBe(1);
});
test("coalesce duplicate prices and honor cooldown across items", async () => {
  let calls = 0;
  const steam = new SteamClient({
    fetchImpl: (async () =>
      ++calls === 1
        ? Response.json({ success: true })
        : new Response(null, {
            status: 429,
            headers: { "Retry-After": "120" },
          })) as unknown as typeof fetch,
  });
  await Promise.all([steam.getPrice(730, "A"), steam.getPrice(730, "A")]);
  expect(calls).toBe(1);
  await expect(steam.getPrice(730, "B")).rejects.toThrow("120s");
  await expect(steam.getPrice(730, "C")).rejects.toThrow("429");
  expect(calls).toBe(2);
});
// Historical listings: preserve discrepancies until the fee breakdown is available.
for (const [gross, net] of [
  [140, 121],
  [150, 130],
  [135, 117],
  [120, 103],
]) {
  test(
    "July sample uses Steam preview over local estimate " + gross,
    async () => {
      const transport = {
        connected: true,
        async call(method: string) {
          if (method === "account") return { steamId: "123" };
          if (method === "inventory")
            return {
              success: 1,
              assets: [
                {
                  appid: 730,
                  contextid: "2",
                  assetid: "12",
                  amount: "1",
                  classid: "42",
                  instanceid: "0",
                },
              ],
              descriptions: [
                {
                  classid: "42",
                  instanceid: "0",
                  name: "Capsule",
                  market_hash_name: "Capsule",
                  marketable: 1,
                },
              ],
            };
          if (method === "preview")
            return { buyerPaysCents: gross, sellerReceivesCents: net };
          throw Error("unexpected action");
        },
      } as unknown as MarketTransport;
      const trades = new Trades(
        new SteamClient({ transport }),
        testStore(),
        transport,
      );
      const plan = await trades.prepare({
        assetId: "12",
        buyerPaysCents: gross,
      });
      expect(estimate(gross).estimateOnly).toBe(true);
      expect(plan.items[0].quote.sellerReceivesCents).toBe(net);
    },
  );
}

test("price gaps are not assigned to the Steam fee", () => {
  expect(estimate(159)).toMatchObject({
    sellerReceivesCents: 139,
    steamFeeCents: 6,
    publisherFeeCents: 13,
    exact: false,
    effectiveBuyerPaysCents: 158,
  });
  expect(
    estimate(550, 0.05, 0.1, { minimum: 10, increment: 10 }),
  ).toMatchObject({
    sellerReceivesCents: 480,
    steamFeeCents: 20,
    publisherFeeCents: 50,
  });
});
const cnyBook = {
  marketKey: "730/Fever Case",
  currencyId: 23,
  currency: "CNY",
  asks: [[509, 3]],
  bids: [[494, 30]],
};
test("overview keeps the successful CNY price text and currency", async () => {
  const steam = new SteamClient({
    fetchImpl: (async () =>
      Response.json({
        success: true,
        lowest_price: "¥ 5.09",
        median_price: "¥ 5.07",
        volume: "39,959",
      })) as unknown as typeof fetch,
    transport: {
      connected: true,
      call: async () => cnyBook,
    } as unknown as MarketTransport,
  });
  const result = await steam.overview(730, "Fever Case", 23);
  expect(result.price).toMatchObject({
    success: true,
    lowest_price: "¥ 5.09",
    median_price: "¥ 5.07",
    volume: "39,959",
    currency: 23,
  });
  expect(result.book).toMatchObject({ currency: "CNY", currencyId: 23 });
  expect(result.priceError).toBeUndefined();
});
test("overview falls back to the book after a 429 without inventing a price", async () => {
  const steam = new SteamClient({
    fetchImpl: (async () =>
      new Response(null, {
        status: 429,
        headers: { "Retry-After": "60" },
      })) as unknown as typeof fetch,
    transport: {
      connected: true,
      call: async () => cnyBook,
    } as unknown as MarketTransport,
  });
  const result = await steam.overview(730, "Fever Case", 23);
  expect(result.price).toBeUndefined();
  expect(result.priceError).toContain("429");
  expect(result.book).toMatchObject({ currency: "CNY", currencyId: 23 });
});
test("overview reports both failures instead of empty data", async () => {
  const steam = new SteamClient({
    fetchImpl: (async () =>
      new Response(null, { status: 429 })) as unknown as typeof fetch,
    transport: {
      connected: true,
      call: async () => {
        throw Error("Steam order book unavailable");
      },
    } as unknown as MarketTransport,
  });
  await expect(steam.overview(730, "Fever Case", 23)).rejects.toThrow(
    "Steam order book unavailable",
  );
});
test("price overview avoids Bun's default compressed accept-encoding", async () => {
  const seen: { encoding?: string | null } = {};
  const steam = new SteamClient({
    fetchImpl: (async (_url: string, init: RequestInit) => {
      seen.encoding = new Headers(init.headers).get("accept-encoding");
      return Response.json({
        success: true,
        lowest_price: "¥ 5.08",
        median_price: "¥ 5.07",
        volume: "39,959",
      });
    }) as unknown as typeof fetch,
  });
  const price = await steam.getPrice(730, "Fever Case", 23);
  expect(seen.encoding).toBe("identity");
  expect(price).toMatchObject({ success: true, lowest_price: "¥ 5.08" });
});
test("lossless cursor, IDs and asset to description association", async () => {
  let count = 0;
  const cursor = "90071992547409933";
  const steam = new SteamClient({
    fetchImpl: (async (url: string) => {
      if (count++) expect(url).toEndWith("start_assetid=" + cursor);
      return Response.json({
        success: 1,
        assets: [
          {
            appid: 730,
            assetid: count === 1 ? cursor : "2",
            amount: "1",
            contextid: "2",
            classid: "123",
            instanceid: "0",
          },
        ],
        descriptions: [
          {
            classid: "123",
            instanceid: "0",
            market_hash_name: "Case",
            marketable: 1,
          },
        ],
        more_items: count === 1,
        last_assetid: cursor,
      });
    }) as unknown as typeof fetch,
  });
  const items = await steam.getInventory("123", 730);
  expect(items.map((i) => i.assetid)).toEqual([cursor, "2"]);
  expect(items[1].market_hash_name).toBe("Case");
});
