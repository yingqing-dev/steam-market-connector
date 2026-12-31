import { expect, test } from "bun:test";
import { findDealsForMe } from "../src/domain/deals";
import type { GameDetails } from "../src/steam/public-client";

function detail(
  appId: number,
  overrides: Partial<GameDetails> = {},
): GameDetails {
  return {
    appId,
    name: `Game ${appId}`,
    isFree: false,
    discountPercent: 50,
    finalCents: 2000,
    priceFormatted: "¥ 20.00",
    developers: [],
    publishers: [],
    simplifiedChinese: true,
    controllerSupport: "full",
    storeUrl: `https://store.steampowered.com/app/${appId}/`,
    ...overrides,
  };
}

test("findDealsForMe excludes owned games and applies language/controller/price filters", async () => {
  const details: Record<number, GameDetails> = {
    1: detail(1),
    2: detail(2, { simplifiedChinese: false }),
    3: detail(3, { controllerSupport: "none" }),
    4: detail(4, { finalCents: 6000, discountPercent: 80 }),
    5: detail(5, { discountPercent: 20 }),
  };
  const result = await findDealsForMe(
    { minDiscount: 30, maxPriceCents: 4000, limit: 10 },
    {
      getOwned: async () => [{ appId: 99 }],
      getWishlist: async () => [{ appId: 1 }],
      getCandidates: async () => [
        { appId: 99, name: "Owned" },
        { appId: 1, name: "Game 1" },
        { appId: 2, name: "Game 2" },
        { appId: 3, name: "Game 3" },
        { appId: 4, name: "Game 4" },
        { appId: 5, name: "Game 5" },
      ],
      getDetails: async (appId) => details[appId]!,
    },
  );
  expect(result.excludedOwned).toBe(1);
  expect(result.rows.map((r) => r.appId)).toEqual([1]);
  expect(result.rows[0]!.onWishlist).toBe(true);
});
