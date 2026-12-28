import { expect, test } from "bun:test";
import { UserStore } from "../src/auth/users";
import { openDatabase } from "../src/storage/database";
import {
  SessionVault,
  decryptSessionPayload,
  encryptSessionPayload,
} from "../src/storage/session-vault";

test("encryptSessionPayload and decryptSessionPayload round-trip cleanly", () => {
  const enc = encryptSessionPayload("my-secret-key", {
    steamId: "76561199123456789",
    cookie: "steamLoginSecure=abc; sessionid=xyz",
  });
  expect(enc.ciphertext).not.toContain("steamLoginSecure");

  const dec = decryptSessionPayload("my-secret-key", enc);
  expect(dec).toEqual({
    steamId: "76561199123456789",
    cookie: "steamLoginSecure=abc; sessionid=xyz",
  });

  expect(() => decryptSessionPayload("wrong-key", enc)).toThrow();
});

test("SessionVault is off by default and keeps unreadable entries until logout", () => {
  const db = openDatabase(":memory:");
  const user = new UserStore(db).createUser({ name: "alice" });

  // Disabled by default (no secret key)
  const disabled = new SessionVault(db);
  expect(disabled.enabled).toBe(false);
  disabled.save(
    user.id,
    "76561199123456789",
    "steamLoginSecure=abc",
    "bun-session",
  );
  expect(disabled.listAll()).toEqual([]);

  // Enabled with secret key
  const enabled = new SessionVault(db, "strong-key");
  expect(enabled.enabled).toBe(true);
  enabled.save(
    user.id,
    "76561199123456789",
    "steamLoginSecure=abc",
    "bun-session",
  );
  const rows = enabled.listAll();
  expect(rows.length).toBe(1);
  expect(rows[0]!.steamId).toBe("76561199123456789");

  // Raw SQLite column must never store plaintext cookie
  const raw = db
    .query("SELECT ciphertext FROM encrypted_sessions WHERE user_id = ?")
    .get(user.id) as { ciphertext: string };
  expect(raw.ciphertext).not.toContain("steamLoginSecure");

  // Wrong key retains unreadable row
  const wrongKey = new SessionVault(db, "different-key");
  expect(wrongKey.listAll()).toEqual([]);
  expect(enabled.listAll()).toHaveLength(1);

  // Save + remove
  enabled.save(user.id, "76561199123456789", "steamLoginSecure=abc", "bun-qr");
  expect(enabled.listAll().length).toBe(1);
  enabled.remove(user.id);
  expect(enabled.listAll()).toEqual([]);
});

import { SessionManager } from "../src/domain/sessions";
import { DirectMarket } from "../src/steam/direct";

const steamId = "76561199123456789";
const cookie = "steamLoginSecure=old; sessionid=xyz";
const fresh = "steamLoginSecure=new; sessionid=xyz";
function fixture(status: number, token?: string) {
  const db = openDatabase(":memory:");
  const users = new UserStore(db);
  const { id } = users.createUser({ name: "fixture" });
  let calls = 0;
  const manager = new SessionManager(
    users,
    db,
    "key",
    async (t) => {
      calls++;
      if (t === "logout") manager.logout(id);
      if (t === "failed") throw Error("sensitive");
      return {
        identity: {
          steamId: t === "wrong" ? "76561199123456788" : steamId,
          cookie: fresh,
        },
        storeCookie: "store",
      };
    },
    () =>
      new DirectMarket((async (_url, init) => {
        if (init?.method !== "GET") throw Error("unexpected write");
        if (status === 0) throw Error("offline");
        if (new Headers(init.headers).get("cookie") === fresh || status === 200)
          return new Response('g_steamID = "' + steamId + '"');
        return new Response(null, {
          status,
          headers: { location: "https://login.steampowered.com/jwt/refresh" },
        });
      }) as typeof fetch),
  );
  manager.vault.save(id, steamId, cookie, "bun-qr", undefined, token);
  return { manager, id, db, calls: () => calls };
}

test("concurrent restores refresh once, verify and persist new cookies across instances", async () => {
  const { manager, id, db, calls } = fixture(302, "renew");
  await Promise.all([manager.ensure(id), manager.ensure(id)]);
  expect(calls()).toBe(1);
  expect(manager.status(id).verified).toBe(true);
  expect(new SessionVault(db, "key").listAll()[0]).toMatchObject({
    cookie: fresh,
    storeCookie: "store",
    refreshToken: "renew",
  });
  manager.logout(id);
  expect(manager.vault.listAll()).toEqual([]);
  db.close();
});
for (const status of [0, 429, 503, 302, 200]) {
  test("restore retains previous ciphertext for status " + status, async () => {
    const { manager, id, db, calls } = fixture(
      status,
      status === 302 ? undefined : "renew",
    );
    const row = () =>
      db.query("SELECT ciphertext FROM encrypted_sessions").get();
    const before = row();
    await manager.ensure(id);
    expect(row()).toEqual(before);
    expect(calls()).toBe(0);
    expect(manager.status(id).verified).toBe(status === 200);
    if (status === 302)
      expect(manager.status(id).issue).toContain("login-start");
    db.close();
  });
}
for (const token of ["wrong", "failed", "logout"]) {
  test("renewal fails closed on " + token, async () => {
    const { manager, id, db } = fixture(302, token);
    await manager.ensure(id);
    expect(manager.status(id).verified).toBe(false);
    expect(manager.status(id).issue).not.toContain("sensitive");
    if (token === "logout") expect(manager.vault.listAll()).toEqual([]);
    else expect(manager.vault.listAll()[0]?.cookie).toBe(cookie);
    db.close();
  });
}
