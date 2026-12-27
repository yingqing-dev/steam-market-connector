import { expect, test } from "bun:test";
import { openDatabase } from "../src/storage/database";
import { UserStore, normalizeScopes } from "../src/auth/users";

const setup = () => {
  const db = openDatabase(":memory:");
  return { db, users: new UserStore(db) };
};

test("users and bearer tokens are isolated", () => {
  const { users } = setup();
  const a = users.createUser({ name: "alice" });
  const b = users.createUser({ name: "bob" });
  const ta = users.createToken(a.id, { scopes: "read" });
  const tb = users.createToken(b.id, { scopes: ["trade"] });
  expect(users.authenticate(ta.token)?.user.id).toBe(a.id);
  expect(users.authenticate(tb.token)?.user.id).toBe(b.id);
  expect([...users.authenticate(tb.token)!.scopes].sort()).toEqual([
    "read",
    "trade",
  ]);
  expect(users.authenticate("smcp_wrong")).toBeUndefined();
  expect(ta.token).not.toBe(ta.tokenId);
});

test("tokens are stored hashed and can be revoked", () => {
  const { db, users } = setup();
  const user = users.createUser({ name: "alice" });
  const token = users.createToken(user.id, { label: "agent" });
  const row = db
    .query("SELECT token_hash FROM tokens WHERE id=?")
    .get(token.tokenId) as {
    token_hash: string;
  };
  expect(row.token_hash).not.toBe(token.token);
  expect(users.revokeToken(token.tokenId)).toBe(true);
  expect(users.authenticate(token.token)).toBeUndefined();
  expect(users.listTokens(user.id)).toHaveLength(1);
});

test("a Steam account cannot be linked to two users", () => {
  const { users } = setup();
  const a = users.createUser({ name: "alice" });
  const b = users.createUser({ name: "bob" });
  users.bindSteamId(a.id, "76561199123456789");
  expect(() => users.bindSteamId(b.id, "76561199123456789")).toThrow(
    "another user",
  );
  expect(() => users.bindSteamId(a.id, "76561199000000000")).toThrow(
    "another Steam",
  );
  users.unlinkSteamId(a.id);
  expect(() => users.bindSteamId(b.id, "76561199123456789")).not.toThrow();
});

test("user names and token labels reject ASCII controls but allow Unicode", () => {
  const { users } = setup();
  const user = users.createUser({ name: "测试用户" });
  for (const control of ["\x00", "\x1f", "\x7f"]) {
    const value = "a" + control + "b";
    expect(() => users.createUser({ name: value })).toThrow(
      "Invalid user name",
    );
    expect(() => users.createToken(user.id, { label: value })).toThrow(
      "Invalid token label",
    );
  }
});

test("unknown scopes are rejected", () => {
  expect(() => normalizeScopes("admin")).toThrow();
  expect(normalizeScopes(undefined)).toEqual(["read"]);
  expect(normalizeScopes("trade")).toEqual(["read", "trade"]);
});
