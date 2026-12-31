import { expect, test } from "bun:test";
import { buildPortfolio } from "../src/domain/portfolio";

test("buildPortfolio aggregates inventory, listings, sales and reprice suggestions", () => {
  const result = buildPortfolio({
    inventory: [
      { market_hash_name: "Fever Case", amount: "2", marketable: 1 },
      { market_hash_name: "Storage Unit", amount: "1", marketable: 0 },
    ],
    listings: [
      {
        listingId: "1",
        marketKey: "730/Fever Case",
        name: "热潮武器箱",
        buyerPaysCents: 699,
        sellerReceivesCents: 610,
      },
      {
        listingId: "2",
        marketKey: "730/Recoil Case",
        name: "反冲武器箱",
        buyerPaysCents: 197,
        sellerReceivesCents: 171,
      },
    ],
    sales: [
      { marketKey: "730/Fever Case", event: "sold", amountCents: 453 },
      { marketKey: "730/Recoil Case", event: "listed", amountCents: 197 },
    ],
    quotes: {
      "730/Fever Case": { lowestAskCents: 508 },
      "730/Recoil Case": { lowestAskCents: 197 },
    },
  });

  expect(result.inventory).toEqual([
    { marketKey: "730/Fever Case", quantity: 2 },
  ]);
  expect(result.listings.map((l) => l.position)).toEqual(["above", "at"]);
  expect(result.reprice).toHaveLength(1);
  expect(result.reprice[0]!.listingId).toBe("1");
  expect(result.reprice[0]!.deltaCents).toBe(191);
  expect(result.reprice[0]!.suggestedCents).toBe(507);
  expect(result.summary).toEqual({
    inventoryItems: 2,
    activeListings: 2,
    activeAskCents: 896,
    activeProceedsCents: 781,
    soldCount: 1,
    soldNetCents: 453,
  });
});
