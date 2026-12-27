import { expect, spyOn, test } from "bun:test";
import { DirectMarket } from "../src/steam/direct";
import { communityIdentity } from "../src/steam/login";
import {
  onlineQuote,
  parseBook,
  parsePage,
  parseHistory,
  parseListing,
  resultOf,
} from "../src/steam/market";
import type { Quote } from "../src/steam/types";
import { openDatabase } from "../src/storage/database";
import { UserStore } from "../src/auth/users";
import { PlanStore } from "../src/domain/plans";
const steamId = "76561199123456789";
const session = { steamId, cookie: "steamLoginSecure=fake; sessionid=test" };
const q: Quote = {
  steamId,
  appId: 730,
  contextId: "2",
  assetId: "32",
  currency: "CNY",
  quantity: 1,
  marketHashName: "Case",
  name: "Case",
  action: "sell",
  buyerPaysCents: 555,
  sellerReceivesCents: 483,
};
const billing = {
  success: true,
  wallet_info: {
    wallet_currency: 23,
    wallet_market_minimum: "1",
    wallet_currency_increment: 1,
  },
};
const fees = {
  steam_fee: { ecurrency: 23, fee_rate: 0.05, fee_cap: "0" },
  publisher_fee: { ecurrency: 23, fee_rate: 0.10000000149011612, fee_cap: "0" },
};
const doc = (account = steamId) =>
  new Response(
    '<script id="valve-ssr-data">' +
      JSON.stringify({ loaderData: [JSON.stringify({ steamid: account })] }) +
      "</script>",
  );
const make = (fn: (url: string, init: RequestInit) => Response) =>
  new DirectMarket((async (url: string, init: RequestInit) =>
    url.endsWith("/market/?l=english")
      ? doc()
      : fn(url, init)) as unknown as typeof fetch);
test("isolate only the issued Steam Community cookies and matching account", () => {
  const value = communityIdentity(steamId, [
    "sessionid=unrelated; Domain=store.steampowered.com",
    "sessionid=local; Domain=.steamcommunity.com",
    "steamLoginSecure=" +
      steamId +
      "%7C%7Cfixture; Path=/; Domain=steamcommunity.com",
    "steamRefresh_steam=other; Domain=steamcommunity.com",
  ]);
  expect(value.cookie).toBe(
    "steamLoginSecure=" + steamId + "%7C%7Cfixture; sessionid=local",
  );
  expect(() =>
    communityIdentity("123", [
      "sessionid=local; Domain=steamcommunity.com",
      "steamLoginSecure=" + steamId + "%7C%7Cf; Domain=steamcommunity.com",
    ]),
  ).toThrow();
});
test("each market login reuses only its own pool and closes it on logout or replacement", async () => {
  const pools: Bun.FetchSession[] = [];
  const http = (async (_url: string, init: BunFetchRequestInit) => {
    if (!init.session) throw new Error("missing pool");
    pools.push(init.session);
    return doc();
  }) as unknown as typeof fetch;
  const first = new DirectMarket(http);
  const second = new DirectMarket(http);
  await first.signIn(session);
  await first.call("account", {});
  await second.signIn(session);
  expect(pools[0]).toBeInstanceOf(Bun.FetchSession);
  expect(pools[1]).toBe(pools[0]);
  expect(pools[2]).not.toBe(pools[0]);
  const replaced = spyOn(pools[0]!, "close");
  const loggedOut = spyOn(pools[2]!, "close");
  await first.signIn(session);
  expect(replaced).toHaveBeenCalledTimes(1);
  expect(pools[3]).not.toBe(pools[0]);
  expect(loggedOut).not.toHaveBeenCalled();
  second.logout();
  second.logout();
  expect(loggedOut).toHaveBeenCalledTimes(1);
  first.logout();
});
test("account mismatch clears all privileges and closes the unverified pool", async () => {
  let closed = false;
  const market = new DirectMarket((async (
    _url: string,
    init: BunFetchRequestInit,
  ) => {
    const pool = init.session!;
    const close = pool.close.bind(pool);
    spyOn(pool, "close").mockImplementation(() => {
      closed = true;
      close();
    });
    return doc("0");
  }) as unknown as typeof fetch);
  await expect(market.signIn(session)).rejects.toThrow();
  expect(market.connected).toBe(false);
  expect(closed).toBe(true);
});
test("login redirect does not forward credentials", async () => {
  const market = make(
    () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://steamcommunity.com/login/" },
      }),
  );
  await market.signIn(session);
  await expect(market.call("history", { page: 1 })).rejects.toThrow(
    "authentication",
  );
  expect(market.connected).toBe(false);
});
test("prepared data cannot be sent after logout", async () => {
  const market = make(() => {
    throw Error();
  });
  await market.signIn(session);
  market.logout();
  await expect(market.call("execute", q)).rejects.toThrow("login");
});
test("current Steam fee rates, caps and gaps", () => {
  expect(onlineQuote(q, billing, fees)).toMatchObject({
    sellerReceivesCents: 483,
    steamFeeCents: 24,
    publisherFeeCents: 48,
  });
  const capped = { ...fees, steam_fee: { ...fees.steam_fee, fee_cap: "3" } };
  expect(
    onlineQuote({ ...q, buyerPaysCents: 534 }, billing, capped)
      .sellerReceivesCents,
  ).toBe(483);
  expect(() =>
    onlineQuote({ ...q, buyerPaysCents: 159 }, billing, fees),
  ).toThrow("exact");
  expect(() => onlineQuote(q, billing, {})).toThrow();
  expect(() =>
    onlineQuote(
      q,
      { success: true, wallet_info: { wallet_currency: 8 } },
      fees,
    ),
  ).toThrow("CNY");
});
test("book keeps actual currency; missing sides must not silently become empty", () => {
  const data = {
    eCurrency: 8,
    rgCompactBuyOrders: [12300, 6, 12000, 9],
    rgCompactSellOrders: [],
  };
  expect(parseBook({ success: true, data }, 730, "Case")).toMatchObject({
    currency: "JPY",
    asks: [],
    bids: [
      [12300, 6],
      [12000, 9],
    ],
  });
  expect(() =>
    parseBook(
      { success: true, data: { ...data, rgCompactSellOrders: [9] } },
      730,
      "Case",
    ),
  ).toThrow();
});
test("personal history and listings stay separate", () => {
  const description = {
    appid: 730,
    market_name: "Case",
    market_hash_name: "Case",
  };
  const listing = {
    currencyid: "2023",
    listingid: "99999999999999999",
    original_price_per_unit: "483",
    steam_fee_per_unit: "24",
    publisher_fee_per_unit: "48",
    asset: { amount: "1" },
  };
  expect(parseListing({ listing, description })).toMatchObject({
    buyerPaysCents: 555,
    sellerReceivesCents: 483,
    event: "active",
    listingId: listing.listingid,
    currency: "CNY",
  });
  expect(
    parsePage(
      {
        eResult: 1,
        rgItems: [
          {
            description,
            event: { type: "sold", price: 483, time_event: 1778000000 },
          },
        ],
        cTotal: 51,
      },
      steamId,
      1,
      parseHistory,
    ).rows[0].event,
  ).toBe("sold");
  expect(() => parsePage({}, steamId, 1, parseListing)).toThrow();
});
test("new history shape keeps millisecond dates and sale amounts", () => {
  const description = {
    appid: 730,
    market_name: "Recoil Case",
    market_hash_name: "Recoil Case",
  };
  const sold = parseHistory({
    description,
    listing: { listingid: "555" },
    purchase: { received_amount: "161", received_currencyid: "2023" },
    event_type: 3,
    time_event: 1798248277990,
  });
  expect(sold).toMatchObject({
    name: "Recoil Case",
    event: "sold",
    amountCents: 161,
    currency: "CNY",
    listingId: "555",
    date: new Date(1798248277990).toISOString(),
  });
  const bought = parseHistory({
    description,
    listing: { listingid: "556" },
    event_type: 4,
    time_event: 1719723698900,
  });
  expect(bought).toMatchObject({
    event: "bought",
    date: new Date(1719723698900).toISOString(),
  });
  expect(bought.amountCents).toBeUndefined();
  expect(bought.currency).toBeUndefined();
  const seconds = parseHistory({
    description,
    event: { type: "sold", price: 483, time_event: 1778000000 },
  });
  expect(seconds.date).toBe(new Date(1778000000 * 1000).toISOString());
});
test("native update posts seller net with original currency and never cancels", async () => {
  let count = 0;
  const market = make((url, req) => {
    count++;
    expect(url).toBe("https://steamcommunity.com/market/actions");
    expect(JSON.parse(String(req.body))).toEqual({
      m: "UpdateSellListingPrice",
      mp: ["44", 483, 2023],
    });
    return Response.json({
      data: { eResult: 1, eUpdateResult: 1, bRequiresConfirmation: true },
    });
  });
  await market.signIn(session);
  expect(
    (
      await market.call("execute", {
        ...q,
        listingId: "44",
        action: "update",
        currencyId: 2023,
      })
    ).status,
  ).toBe("awaiting_guard");
  expect(count).toBe(1);
});
test("no retry on cancellation and sale failures", async () => {
  let count = 0;
  const market = make(() => {
    count++;
    return new Response(null, { status: 503 });
  });
  await market.signIn(session);
  await expect(
    market.call("execute", { ...q, listingId: "44", action: "cancel" }),
  ).rejects.toThrow("503");
  await expect(market.call("execute", q)).rejects.toThrow("503");
  expect(count).toBe(2);
  expect(
    resultOf("sell", { success: true, needs_mobile_confirmation: true }).status,
  ).toBe("awaiting_guard");
  expect(resultOf("cancel", 1).status).toBe("accepted");
  expect(resultOf("update", { eResult: 1 }).status).toBe("unknown");
});
test("respect cooldown before another market action", async () => {
  let count = 0;
  const market = make(() => {
    count++;
    return new Response(null, {
      status: 429,
      headers: { "retry-after": "90" },
    });
  });
  await market.signIn(session);
  for (let i = 0; i < 2; i++)
    await expect(market.call("listings", { page: 1 })).rejects.toThrow("429");
  expect(count).toBe(1);
});
test("fresh sessions never reuse unexecuted plans", () => {
  const db = openDatabase(":memory:");
  const user = new UserStore(db).createUser({ name: "test" });
  const store = new PlanStore(db, user.id);
  const a = store.create([q]),
    b = store.create([q]);
  store.transition(a, "pending", "review");
  store.invalidatePending();
  expect(store.get(a.id).status).toBe("expired");
  expect(store.get(b.id).status).toBe("expired");
  expect(() => store.claim(a.id)).toThrow();
});
