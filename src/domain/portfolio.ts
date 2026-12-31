import { suggestValidPrices } from "../steam/fees";

export interface PortfolioInventoryItem {
  market_hash_name?: string;
  amount?: string | number;
  marketable?: number;
}

export interface PortfolioListing {
  listingId: string;
  marketKey: string;
  name: string;
  buyerPaysCents: number;
  sellerReceivesCents: number;
  quantity?: number;
}

export interface PortfolioSale {
  marketKey?: string;
  name?: string;
  event: string;
  amountCents?: number;
  date?: string;
}

export interface PortfolioQuote {
  lowestAskCents?: number;
  highestBidCents?: number;
}

export interface RepriceRow {
  listingId: string;
  marketKey: string;
  name: string;
  buyerPaysCents: number;
  lowestAskCents: number;
  deltaCents: number;
  suggestedCents: number;
}

export interface PortfolioResult {
  inventory: Array<{ marketKey: string; quantity: number }>;
  listings: Array<
    PortfolioListing & {
      lowestAskCents?: number;
      position: "below" | "at" | "above" | "unknown";
    }
  >;
  reprice: RepriceRow[];
  summary: {
    inventoryItems: number;
    activeListings: number;
    activeAskCents: number;
    activeProceedsCents: number;
    soldCount: number;
    soldNetCents: number;
  };
}

function snapPrice(cents: number): number {
  const valid = suggestValidPrices(cents);
  return valid.exact ? cents : (valid.lower ?? valid.higher ?? cents);
}

export function buildPortfolio(input: {
  inventory: PortfolioInventoryItem[];
  listings: PortfolioListing[];
  sales: PortfolioSale[];
  quotes: Record<string, PortfolioQuote>;
}): PortfolioResult {
  const inv = new Map<string, number>();
  for (const item of input.inventory) {
    if (!item.market_hash_name || item.marketable === 0) continue;
    const key = `730/${item.market_hash_name}`;
    const qty = Number(item.amount ?? 1);
    inv.set(key, (inv.get(key) ?? 0) + (Number.isFinite(qty) ? qty : 1));
  }

  const listings = input.listings.map((l) => {
    const quote = input.quotes[l.marketKey];
    const ask = quote?.lowestAskCents;
    const position =
      ask === undefined
        ? "unknown"
        : l.buyerPaysCents < ask
          ? "below"
          : l.buyerPaysCents === ask
            ? "at"
            : "above";
    return {
      ...l,
      lowestAskCents: ask,
      position,
    } as PortfolioResult["listings"][number];
  });

  const reprice = listings
    .filter(
      (
        l,
      ): l is PortfolioListing & {
        lowestAskCents: number;
        position: "above";
      } => l.position === "above" && typeof l.lowestAskCents === "number",
    )
    .map((l) => ({
      listingId: l.listingId,
      marketKey: l.marketKey,
      name: l.name,
      buyerPaysCents: l.buyerPaysCents,
      lowestAskCents: l.lowestAskCents,
      deltaCents: l.buyerPaysCents - l.lowestAskCents,
      suggestedCents: snapPrice(l.lowestAskCents - 1),
    }))
    .sort((a, b) => b.deltaCents - a.deltaCents);

  const sold = input.sales.filter((s) => s.event === "sold");
  return {
    inventory: [...inv.entries()].map(([marketKey, quantity]) => ({
      marketKey,
      quantity,
    })),
    listings,
    reprice,
    summary: {
      inventoryItems: [...inv.values()].reduce((a, b) => a + b, 0),
      activeListings: listings.length,
      activeAskCents: listings.reduce(
        (sum, l) => sum + l.buyerPaysCents * (l.quantity ?? 1),
        0,
      ),
      activeProceedsCents: listings.reduce(
        (sum, l) => sum + l.sellerReceivesCents * (l.quantity ?? 1),
        0,
      ),
      soldCount: sold.length,
      soldNetCents: sold.reduce(
        (sum, s) =>
          sum + (typeof s.amountCents === "number" ? s.amountCents : 0),
        0,
      ),
    },
  };
}
