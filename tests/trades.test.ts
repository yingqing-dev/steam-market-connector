import { test, expect } from "bun:test";
import { SteamClient } from "../src/steam/client";
import { openDatabase } from "../src/storage/database";
import { UserStore } from "../src/auth/users";
import { PlanStore, recoverInterruptedAll } from "../src/domain/plans";
import { Trades } from "../src/domain/trades";
import type { MarketTransport, Quote, Outcome } from "../src/steam/types";

function setup() {
  const steamId = "76561199123456789";
  const config = {
    steamId,
    net: 483,
    assets: ["23", "22", "21"],
    calls: [] as Quote[],
    result: { status: "accepted", listingId: "12" } as Outcome,
    fail: false,
    listed: true,
    listingName: "Case",
    price: 555,
  };
  const transport = {
    connected: true,
    async call(name: string, p: Quote) {
      switch (name) {
        case "account":
          return { steamId: config.steamId };
        case "inventory":
          return {
            success: 1,
            assets: config.assets.map((assetid) => ({
              assetid,
              classid: "9",
              instanceid: "0",
              amount: "1",
              appid: 730,
              contextid: "2",
            })),
            descriptions: [
              {
                name: "Case",
                market_hash_name: "Case",
                marketable: 1,
                classid: "9",
                instanceid: "0",
              },
            ],
          };
        case "listings":
          return {
            steamId,
            rows: config.listed
              ? [
                  {
                    marketKey: "730/Case",
                    name: config.listingName,
                    quantity: 1,
                    currency: "CNY",
                    listingId: "12",
                    buyerPaysCents: config.price,
                    sellerReceivesCents: 483,
                  },
                ]
              : [],
            hasNext: false,
          };
        case "preview":
          return {
            buyerPaysCents: p.buyerPaysCents,
            sellerReceivesCents: config.net,
          };
        case "execute":
          config.calls.push(p);
          if (config.fail) throw Error("timeout");
          return config.result;
        default:
          throw Error("Unexpected operation");
      }
    },
  } as unknown as MarketTransport;
  const db = openDatabase(":memory:");
  const user = new UserStore(db).createUser({ name: "test" });
  const trades = new Trades(
    new SteamClient({ transport }),
    new PlanStore(db, user.id),
    transport,
  );
  const args = { assetId: "21", buyerPaysCents: 555 };
  return { trades, config, args };
}
test("exact hash selection, duplicate assets and price ambiguity", async () => {
  const { trades, args, config } = setup();
  const plan = await trades.prepare({
    marketHashName: "Case",
    quantity: 2,
    buyerPaysCents: 555,
  });
  expect(plan.items.map((i) => i.quote.assetId)).toEqual(["21", "22"]);
  await expect(
    trades.prepare({ assetIds: ["21", "21"], buyerPaysCents: 555 }),
  ).rejects.toThrow("Duplicate");
  for (const extra of [
    { assetId: "111" },
    { buyerPaysCents: 1.1 },
    { amountCents: 555 },
    { currency: "USD" },
    { steamId: "123" },
    { marketHashName: "Case" },
  ])
    await expect(trades.prepare({ ...args, ...extra })).rejects.toThrow();
  expect(config.calls).toHaveLength(0);
});
test("claim once and reconcile by returned listing id", async () => {
  const { trades, args, config } = setup();
  const { id } = await trades.prepare(args);
  expect(config.calls).toHaveLength(0);
  const approvals = await Promise.allSettled([
    trades.execute(id),
    trades.execute(id),
  ]);
  expect(approvals.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(config.calls).toHaveLength(1);
  expect(trades.store.get(id).status).toBe("verified");
  await expect(trades.execute(id)).rejects.toThrow();
  expect((await trades.reconcile(id)).status).toBe("verified");
});
for (const change of [{ net: 482 }, { assets: [] }, { steamId: "999" }]) {
  test("changed preflight blocks write " + JSON.stringify(change), async () => {
    const { trades, args, config } = setup();
    const { id } = await trades.prepare(args);
    Object.assign(config, change);
    expect((await trades.execute(id)).status).toBe("blocked");
    expect(config.calls).toHaveLength(0);
  });
}
test("reconcile matches a localized listing name by market key", async () => {
  const { trades, config, args } = setup();
  config.result = { status: "awaiting_guard", listingId: "12" };
  config.listingName = "反冲武器箱";
  const p = await trades.prepare(args);
  expect((await trades.execute(p.id)).status).toBe("awaiting_guard");
  const verified = await trades.reconcile(p.id);
  expect(verified.status).toBe("verified");
  expect(verified.items[0].status).toBe("verified");
});
test("no replay after transport timeout, even with another plan", async () => {
  const { trades, config, args } = setup();
  const p = await trades.prepare(args),
    q = await trades.prepare(args);
  config.fail = true;
  expect((await trades.execute(p.id)).status).toBe("unknown");
  await expect(trades.execute(q.id)).rejects.toThrow("unresolved");
  expect(config.calls).toHaveLength(1);
});
for (const status of ["awaiting_guard", "rejected", "unknown"] as const) {
  test("batch stops on " + status, async () => {
    const { trades, config } = setup();
    const p = await trades.prepare({
      assetIds: ["22", "21"],
      buyerPaysCents: 555,
    });
    config.result = { status };
    const plan = await trades.execute(p.id);
    expect(plan.status).toBe("partial");
    expect(plan.items.map((i) => i.status)).toEqual([status, "skipped"]);
    expect(config.calls).toHaveLength(1);
  });
}
test("expiry and dismissal", async () => {
  const { trades, args } = setup();
  const p = await trades.prepare(args);
  const expired = trades.store.create(
    p.items.map((i) => i.quote),
    Date.now() - 1,
  );
  expect(expired.status).toBe("expired");
  await expect(trades.execute(expired.id)).rejects.toThrow();
  trades.dismiss(p.id);
  await expect(trades.execute(p.id)).rejects.toThrow();
});
test("cancel and reprice require matching existing listing", async () => {
  const { trades, config } = setup();
  const update = await trades.prepare(
    { listingId: "12", buyerPaysCents: 599 },
    "update",
  );
  config.price = 559;
  expect((await trades.execute(update.id)).status).toBe("blocked");
  const cancel = await trades.prepare({ listingId: "12" }, "cancel");
  expect(config.calls).toHaveLength(0);
  await trades.execute(cancel.id);
  expect(config.calls[0].action).toBe("cancel");
  config.listed = false;
  expect((await trades.reconcile(cancel.id)).status).toBe("verified");
});
test("restart marks in-flight item unknown and untouched item skipped", () => {
  const db = openDatabase(":memory:");
  const user = new UserStore(db).createUser({ name: "test" });
  const store = new PlanStore(db, user.id);
  const target: Quote = {
    action: "sell",
    steamId: "100",
    assetId: "1",
    name: "Case",
    marketHashName: "Case",
    buyerPaysCents: 555,
    sellerReceivesCents: 483,
    currency: "CNY",
    quantity: 1,
    appId: 730,
    contextId: "2",
  };
  const plan = store.create([target, { ...target, assetId: "2" }]);
  const checked = store.claim(plan.id);
  checked.items[0].status = "sending";
  store.transition(checked, "checking", "checking");
  recoverInterruptedAll(db);
  expect(store.get(plan.id).items.map((i) => i.status)).toEqual([
    "unknown",
    "skipped",
  ]);
  expect(() => store.claim(plan.id)).toThrow();
});
test("same price without a returned ID is inconclusive", async () => {
  const { trades, config, args } = setup();
  config.result = { status: "accepted" };
  const p = await trades.prepare(args);
  const result = await trades.execute(p.id);
  expect(result.status).toBe("accepted");
  expect(result.items[0].message).toContain("Identity unverified");
});
