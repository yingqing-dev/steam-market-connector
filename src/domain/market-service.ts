import { SteamClient } from "../steam/client";
import { RateLimit, errorText } from "../steam/validation";
import type { MarketCache, CacheResult } from "../storage/market-cache";
import type { SteamSession } from "./sessions";
import { depth, position, summarize } from "./market-analysis";

type Query = {
  appId: number;
  marketHashName: string;
  currency: number;
  fresh?: boolean;
  session?: SteamSession;
  analysis?: boolean;
  mine?: boolean;
  targetPriceCents?: number;
};
export class MarketService {
  constructor(
    private cache: MarketCache,
    private publicClient = new SteamClient(),
  ) {}
  private read<T>(
    key: string,
    scope: string,
    ttl: number,
    fetcher: () => Promise<T>,
    fresh?: boolean,
  ) {
    return this.cache.getOrFetch(
      key,
      ttl,
      async () => {
        const cooldown = "market_retry:" + scope;
        const until = this.cache.get<number>(cooldown)?.value;
        if (until && until > Date.now()) throw new RateLimit(until);
        try {
          return await fetcher();
        } catch (e) {
          if (e instanceof RateLimit)
            this.cache.set(
              cooldown,
              e.retryAt,
              Math.max(1, e.retryAt - Date.now()),
            );
          throw e;
        }
      },
      { fresh },
    );
  }
  book(
    session: SteamSession,
    appId: number,
    marketHashName: string,
    fresh?: boolean,
  ) {
    return this.read(
      `book:v2:${session.steamId}:${appId}:${marketHashName}`,
      "direct:" + session.steamId,
      60000,
      () => session.market.call("book", { appId, marketHashName }),
      fresh,
    );
  }
  history(session: SteamSession, appId: number, name: string, fresh?: boolean) {
    return this.read(
      `history:v2:${session.steamId}:${appId}:${name}`,
      "direct:" + session.steamId,
      1800000,
      async () => {
        const h = await session.client.priceHistory(appId, name);
        if (!h.points.length) throw Error("Empty Steam history");
        return h;
      },
      fresh,
    );
  }
  async query(q: Query) {
    const { appId, marketHashName: name, currency, session, fresh } = q;
    if (q.mine && !session) throw Error("Sign in for personal listings");
    const sources: Record<
      string,
      {
        status: string;
        cached?: boolean;
        cachedAt?: string;
        retryAt?: string;
        error?: string;
      }
    > = {};
    async function attempt<T>(
      key: string,
      load: () => Promise<CacheResult<T>>,
    ) {
      try {
        const r = await load();
        sources[key] = {
          status: "available",
          cached: r.cached,
          cachedAt: r.cachedAt,
        };
        return r.value;
      } catch (e) {
        sources[key] = {
          status: e instanceof RateLimit ? "rate_limited" : "unavailable",
          error: errorText(e),
          retryAt:
            e instanceof RateLimit
              ? new Date(e.retryAt).toISOString()
              : undefined,
        };
      }
    }
    const raw = await attempt("priceOverview", () =>
      this.read(
        `overview:v2:${appId}:${currency}:${name}`,
        "overview",
        60000,
        async () => {
          const p = await this.publicClient.getPrice(
            appId,
            name,
            currency,
            true,
          );
          if (!p.success || !(p.lowest_price || p.median_price || p.volume))
            throw Error("Steam price unavailable");
          return p;
        },
        fresh,
      ),
    );
    const incomplete =
      !raw?.lowest_price ||
      !raw.median_price ||
      !String(raw.volume ?? "").trim();
    if (raw && incomplete) sources.priceOverview.status = "partial";
    if (!session && currency === 23)
      sources.orderBook = { status: "login_required" };
    const book =
      session && (currency === 23 || q.analysis)
        ? await attempt("orderBook", () =>
            this.book(session, appId, name, fresh),
          )
        : undefined;
    const needHistory = q.analysis || incomplete;
    const history =
      needHistory && session
        ? await attempt("priceHistory", () =>
            this.history(session, appId, name, fresh),
          )
        : undefined;
    if (!session && needHistory)
      sources.priceHistory = { status: "login_required" };
    if (!raw && !book && !history)
      throw Error(
        Object.values(sources)
          .map((s) => s.error ?? s.status)
          .join("; "),
      );
    // A cached partial bucket stays partial even after the clock rolls over.
    const summary = history
      ? summarize(history.points, Date.parse(sources.priceHistory.cachedAt!))
      : undefined;
    const day = summary?.windows.find((w) => w.hours === 24);
    const daily = day?.coveredHours === 24 ? day.volume : null;
    const matches = book?.currencyId === currency;
    const targets: { listingId?: string; price: number }[] = [];
    if (q.targetPriceCents) targets.push({ price: q.targetPriceCents });
    if (q.mine && session) {
      for (let page = 1; ; page++) {
        const result = await attempt("listings", async () => ({
          value: await session.client.getMyListings(page),
          cached: false,
          cachedAt: new Date().toISOString(),
        }));
        if (!result) break;
        for (const row of result.rows)
          if (row.marketKey === appId + "/" + name && row.buyerPaysCents) {
            if (
              row.currencyId !== undefined &&
              row.currencyId % 2000 !== currency
            )
              throw Error("Listing currency mismatch");
            targets.push({
              listingId: row.listingId,
              price: row.buyerPaysCents,
            });
          }
        if (!result.hasNext) break;
      }
    }
    targets.sort((a, b) => a.price - b.price);
    const times = Object.values(sources)
      .flatMap((s) => (s.cachedAt ? [s.cachedAt] : []))
      .sort();
    const degraded =
      Object.values(sources).some((s) => s.status !== "available") ||
      (!!book && !matches) ||
      (!!history && daily === null);
    return {
      appId,
      marketHashName: name,
      observedAt: new Date().toISOString(),
      cached: Object.values(sources).every((s) => s.cached),
      cachedAt: times[0],
      price: raw ? { ...raw, currency } : undefined,
      priceError: sources.priceOverview.error,
      book: q.analysis ? undefined : book,
      bookError: sources.orderBook?.error,
      currencyWarning:
        book && !matches
          ? "Order book currency differs from requested currency"
          : undefined,
      quote: book && matches ? depth(book) : undefined,
      volume: history
        ? {
            recent24h: daily,
            source: "pricehistory",
            coveragePct: day?.coveragePct,
          }
        : raw?.volume
          ? { reported: raw.volume, source: "priceoverview" }
          : undefined,
      history: summary
        ? { currency: history?.currency, ...summary }
        : undefined,
      positions: targets.map((t) => ({
        listingId: t.listingId,
        ...(book && matches
          ? position(book, t.price, daily)
          : { targetPriceCents: t.price }),
      })),
      quality: { status: degraded ? "degraded" : "complete", sources },
    };
  }
}
