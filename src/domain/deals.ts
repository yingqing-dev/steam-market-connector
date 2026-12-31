import type { GameDetails } from "../steam/public-client";

export interface DealFilters {
  minDiscount?: number;
  simplifiedChineseOnly?: boolean;
  fullControllerOnly?: boolean;
  maxPriceCents?: number;
  limit?: number;
}

export interface DealCandidate {
  appId: number;
  name: string;
  onWishlist?: boolean;
}

export interface DealResult {
  appId: number;
  name: string;
  discountPercent: number;
  priceCents?: number;
  priceFormatted?: string;
  simplifiedChinese: boolean;
  controllerSupport: GameDetails["controllerSupport"];
  minimumRequirements?: string;
  storeUrl: string;
  onWishlist: boolean;
}

export interface DealDeps {
  getOwned: () => Promise<Array<{ appId: number }>>;
  getWishlist: () => Promise<Array<{ appId: number }>>;
  getCandidates: () => Promise<DealCandidate[]>;
  getDetails: (appId: number) => Promise<GameDetails>;
}

export async function findDealsForMe(
  filters: DealFilters,
  deps: DealDeps,
): Promise<{ rows: DealResult[]; excludedOwned: number }> {
  const [owned, wishlist, candidates] = await Promise.all([
    deps.getOwned(),
    deps.getWishlist(),
    deps.getCandidates(),
  ]);
  const ownedIds = new Set(owned.map((g) => g.appId));
  const wishlistIds = new Set(wishlist.map((g) => g.appId));
  const minDiscount = filters.minDiscount ?? 30;
  const limit = Math.max(1, Math.min(filters.limit ?? 10, 20));
  const seen = new Set<number>();
  const fresh: DealCandidate[] = [];
  let excludedOwned = 0;
  for (const item of candidates) {
    if (!Number.isInteger(item.appId) || item.appId < 1 || seen.has(item.appId))
      continue;
    seen.add(item.appId);
    if (ownedIds.has(item.appId)) {
      excludedOwned++;
      continue;
    }
    fresh.push({ ...item, onWishlist: wishlistIds.has(item.appId) });
  }

  const rows: DealResult[] = [];
  // Bound Steam Store appdetails calls and keep them in small batches.
  for (const batch of fresh
    .slice(0, 16)
    .reduce<DealCandidate[][]>((acc, item, i) => {
      if (i % 4 === 0) acc.push([]);
      acc[acc.length - 1]!.push(item);
      return acc;
    }, [])) {
    const details = await Promise.all(
      batch.map(async (item) => {
        try {
          return await deps.getDetails(item.appId);
        } catch {
          return null;
        }
      }),
    );
    for (let i = 0; i < batch.length; i++) {
      const d = details[i];
      if (!d) continue;
      if (d.type && d.type !== "game") continue;
      if ((d.discountPercent ?? 0) < minDiscount) continue;
      if (filters.simplifiedChineseOnly !== false && !d.simplifiedChinese)
        continue;
      if (
        filters.fullControllerOnly !== false &&
        d.controllerSupport !== "full"
      )
        continue;
      if (
        filters.maxPriceCents !== undefined &&
        (d.finalCents ?? Infinity) > filters.maxPriceCents
      )
        continue;
      rows.push({
        appId: d.appId,
        name: d.name,
        discountPercent: d.discountPercent ?? 0,
        priceCents: d.finalCents,
        priceFormatted: d.priceFormatted,
        simplifiedChinese: d.simplifiedChinese,
        controllerSupport: d.controllerSupport,
        minimumRequirements: d.minimumRequirements,
        storeUrl: d.storeUrl,
        onWishlist: Boolean(batch[i]!.onWishlist),
      });
      if (rows.length >= limit) return { rows, excludedOwned };
    }
  }
  return { rows, excludedOwned };
}
