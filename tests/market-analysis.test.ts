import { expect, test } from "bun:test";
import { summarize, depth, position } from "../src/domain/market-analysis";
import { MarketService } from "../src/domain/market-service";
import { SteamClient } from "../src/steam/client";
import { MarketCache } from "../src/storage/market-cache";
import { openDatabase } from "../src/storage/database";
import type { SteamSession } from "../src/domain/sessions";
import { parseCliArgs } from "../src/cli";
import { RateLimit } from "../src/steam/validation";

const now = Date.UTC(2026, 11, 28, 16, 40);
const point = (h: number, volume: number, median = 2) => ({
  time: new Date(now - 2400000 - 3600000 * h).toISOString(),
  volume,
  median,
});
const book = {
  currency: "CNY",
  currencyId: 23,
  marketKey: "730/A",
  asks: [
    [105, 3],
    [100, 2],
    [102, 4],
  ],
  bids: [
    [98, 1],
    [99, 4],
  ],
};
test("UTC windows exclude the active hour, deduplicate, preserve gaps and zero trades", () => {
  const r = summarize(
    [
      { time: "Dec 28 2026 16: +0", median: 1, volume: 99 },
      point(1, 1, 3),
      point(1, 1, 3),
      point(2, 3, 1),
      point(3, 0),
      point(7, 20),
      { time: "invalid", volume: 1, median: 0 },
    ],
    now,
  );
  expect(r.partialHour?.volume).toBe(99);
  expect(r.rejected).toBe(1);
  expect(r.windows[1]).toMatchObject({
    volume: 4,
    previousVolume: 20,
    coveragePct: 50,
    weightedMedianEstimate: 1.5,
    volumeChangePct: null,
    changePct: 200,
  });
  expect(summarize([point(1, 0)], now).windows[0].volume).toBe(0);
  expect(summarize([], now).windows[0].volume).toBeNull();
});
test("volume comparison uses equal complete windows and no division by zero", () => {
  const rows = Array.from({ length: 48 }, (_, i) =>
    point(i + 1, i < 24 ? 3 : 2),
  );
  expect(summarize(rows, now).windows[2]).toMatchObject({
    volume: 72,
    previousVolume: 48,
    volumeChangePct: 50,
  });
  expect(
    summarize([point(1, 4), point(2, 0)], now).windows[0].volumeChangePct,
  ).toBeNull();
});
test("depth distinguishes cheaper rows and same-price volume", () => {
  expect(depth(book)).toMatchObject({
    spreadCents: 1,
    spreadPct: 1,
    askDepth: [
      { pct: 1, quantity: 2 },
      { pct: 3, quantity: 6 },
      { pct: 5, quantity: 9 },
      { pct: 10, quantity: 9 },
    ],
  });
  expect(position(book, 105, 12)).toMatchObject({
    below: 6,
    same: 3,
    belowTo24hPct: 50,
    premiumPct: 5,
  });
  expect(position(book, 100, null).belowTo24hPct).toBeNull();
});
const q = { appId: 730, marketHashName: "A", currency: 23 };
const full = {
  success: true,
  lowest_price: "1",
  median_price: "2",
  volume: "123",
};
function setup() {
  const db = openDatabase(":memory:");
  let hits = 0,
    books = 0,
    histories = 0;
  const client = new SteamClient();
  client.getPrice = async () => {
    hits++;
    return full;
  };
  const session = {
    steamId: "one",
    market: {
      call: async () => {
        books++;
        return book;
      },
    },
    client: {
      priceHistory: async () => {
        histories++;
        return { currency: "wallet", points: [point(1, 1)] };
      },
    },
  } as unknown as SteamSession;
  const service = new MarketService(new MarketCache(db), client);
  return {
    db,
    service,
    client,
    session,
    counts: () => [hits, books, histories],
  };
}
test("public quote without session, normal authenticated quote and shared book avoid extra requests", async () => {
  const { service, session, counts, db } = setup();
  expect((await service.query(q)).price?.volume).toBe("123");
  await Promise.all([
    service.query({ ...q, session }),
    service.book(session, 730, "A"),
  ]);
  expect(counts()).toEqual([1, 1, 0]);
  await service.query({ ...q, currency: 1 });
  expect(counts()).toEqual([2, 1, 0]);
  db.close();
});
test("429 persists across service instances, fresh cannot bypass it, personal history stays isolated", async () => {
  const { service, session, client, counts, db } = setup();
  client.getPrice = async () => {
    throw new RateLimit(Date.now() + 60000);
  };
  const result = await service.query({ ...q, session });
  expect(result.price).toBeUndefined();
  expect(result.quality.sources.priceOverview.status).toBe("rate_limited");
  expect(result.quote?.lowestAskCents).toBe(100);
  const second = new MarketService(
    new MarketCache(db),
    new SteamClient({
      fetchImpl: (async () => Response.json(full)) as unknown as typeof fetch,
    }),
  );
  expect(
    (
      await second.query({
        ...q,
        session: { ...session, steamId: "two" },
        fresh: true,
      })
    ).price,
  ).toBeUndefined();
  await second.query({ ...q, session: { ...session, steamId: "two" } });
  expect(counts()).toEqual([0, 2, 2]);
  await expect(second.query({ ...q, fresh: true })).rejects.toThrow("429");
  db.close();
});
for (const reason of ["timeout", "HTTP 503", "missing volume"]) {
  test(
    reason + " degrades gracefully with history even without book",
    async () => {
      const { service, client, session, db } = setup();
      client.getPrice = async () => {
        if (reason === "missing volume") return { ...full, volume: undefined };
        throw Error(reason);
      };
      session.market.call = async () => {
        throw Error("offline");
      };
      const result = await service.query({ ...q, session });
      expect(result.quality.status).toBe("degraded");
      expect(result.history).toBeDefined();
      expect(result.bookError).toBe("offline");
      db.close();
    },
  );
}
test("failed refresh does not overwrite a good quote and wallet currency cannot contaminate depth", async () => {
  const { service, session, client, db } = setup();
  await service.query(q);
  client.getPrice = async () => {
    throw Error("offline");
  };
  await expect(service.query({ ...q, fresh: true })).rejects.toThrow("offline");
  expect((await service.query(q)).price?.volume).toBe("123");
  session.market.call = (async () => ({
    ...book,
    currencyId: 1,
    currency: "USD",
  })) as typeof session.market.call;
  const r = await service.query({ ...q, session, targetPriceCents: 110 });
  expect(r.quote).toBeUndefined();
  expect(r.currencyWarning).toBeDefined();
  db.close();
});
test("CLI analysis and history options map to MCP", () => {
  expect(
    parseCliArgs(["analyze", "A", "--mine", "--target-price-cents", "105"], {})
      .args,
  ).toEqual({ marketHashName: "A", mine: true, targetPriceCents: 105 });
  expect(parseCliArgs(["history", "A", "--summary"], {}).args.summary).toBe(
    true,
  );
});

test("mine scans all pages, keeps matching listings, and never caches personal rows", async () => {
  const { service, session, db } = setup();
  let calls = 0;
  session.client.getMyListings = async (page = 1) => {
    calls++;
    return {
      page,
      steamId: "one",
      hasNext: page === 1,
      rows: [
        {
          event: "active",
          name: "A",
          marketKey: "730/A",
          buyerPaysCents: 100 + page,
          listingId: String(page),
          raw: "",
          currencyId: 2023,
        },
        {
          event: "active",
          name: "B",
          raw: "",
          marketKey: "730/B",
          buyerPaysCents: 199,
        },
      ],
    };
  };
  for (let i = 0; i < 2; i++) {
    const result = await service.query({
      ...q,
      analysis: true,
      session,
      mine: true,
      targetPriceCents: 107,
    });
    expect(result.positions.map((t) => t.targetPriceCents)).toEqual([
      101, 102, 107,
    ]);
    expect(result.quality.sources.listings.cached).toBe(false);
  }
  expect(calls).toBe(4);
  db.close();
});
test("history failure leaves available price and depth intact", async () => {
  const { service, session, db } = setup();
  session.client.priceHistory = async () => {
    throw Error("history unavailable");
  };
  const result = await service.query({ ...q, session, analysis: true });
  expect(result.quality.sources.priceHistory.status).toBe("unavailable");
  expect(result.quote?.lowestAskCents).toBe(100);
  expect(result.volume?.reported).toBe("123");
  db.close();
});
test("cached open bucket cannot turn into a completed hour on reuse", async () => {
  const { service, session, db } = setup();
  const end = Math.floor(Date.now() / 3600000) * 3600000;
  const time = new Date(end - 3600000).toISOString();
  session.client.priceHistory = async () => ({
    currency: "wallet",
    points: [{ time, volume: 99, median: 2 }],
    totalVolume: 99,
    changePercent: null,
  });
  await service.history(session, 730, "A");
  db.query("UPDATE market_cache SET cached_at=?").run(
    new Date(end - 100).toISOString(),
  );
  const result = await service.query({ ...q, analysis: true, session });
  expect(result.history?.partialHour?.volume).toBe(99);
  expect(result.history?.windows[0].volume).toBeNull();
  db.close();
});
