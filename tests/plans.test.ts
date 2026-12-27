import { expect, test } from "bun:test";
import { openDatabase } from "../src/storage/database";
import { UserStore } from "../src/auth/users";
import { PlanStore, recoverInterruptedAll } from "../src/domain/plans";
import type { Quote } from "../src/steam/types";

const quote: Quote = {
  action: "sell",
  steamId: "76561199123456789",
  appId: 730,
  contextId: "2",
  assetId: "1",
  name: "Case",
  marketHashName: "Case",
  buyerPaysCents: 555,
  sellerReceivesCents: 483,
  currency: "CNY",
  quantity: 1,
};

function setup() {
  const db = openDatabase(":memory:");
  const users = new UserStore(db);
  const a = users.createUser({ name: "alice" });
  const b = users.createUser({ name: "bob" });
  return { db, a, b, sa: new PlanStore(db, a.id), sb: new PlanStore(db, b.id) };
}

test("plans are isolated by user", () => {
  const { a, b, sa, sb } = setup();
  const plan = sa.create([quote]);
  expect(sb.list()).toEqual([]);
  expect(() => sb.get(plan.id)).toThrow("Unknown plan");
  expect(() => sb.claim(plan.id)).toThrow("Unknown plan");
  expect(sa.list()).toHaveLength(1);
  expect(sa.claim(plan.id).status).toBe("checking");
  expect(sa.get(plan.id).items[0].status).toBe("checking");
});

test("expired plans cannot execute", () => {
  const { sa } = setup();
  const plan = sa.create([quote], Date.now() - 1);
  expect(plan.status).toBe("expired");
  expect(() => sa.claim(plan.id)).toThrow();
});

test("logging out invalidates only that user's pending plans", () => {
  const { sa, sb } = setup();
  const a = sa.create([quote]);
  const b = sb.create([quote]);
  sa.invalidatePending();
  expect(sa.get(a.id).status).toBe("expired");
  expect(sb.get(b.id).status).toBe("pending");
  expect(sb.claim(b.id).status).toBe("checking");
});

test("restart marks in-flight work unknown and untouched work skipped", () => {
  const { db, sa } = setup();
  const plan = sa.create([quote, { ...quote, assetId: "2" }]);
  const claimed = sa.claim(plan.id);
  claimed.items[0].status = "sending";
  sa.transition(claimed, "checking", "checking");
  recoverInterruptedAll(db);
  const recovered = sa.get(plan.id);
  expect(recovered.status).toBe("partial");
  expect(recovered.items.map((i) => i.status)).toEqual(["unknown", "skipped"]);
  expect(() => sa.claim(plan.id)).toThrow();
});
