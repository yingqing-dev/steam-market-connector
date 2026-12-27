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

test("SessionVault is off by default and removes entries on logout/corrupt key", () => {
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

  // Wrong key drops unreadable row safely
  const wrongKey = new SessionVault(db, "different-key");
  expect(wrongKey.listAll()).toEqual([]);
  expect(enabled.listAll()).toEqual([]);

  // Save + remove
  enabled.save(user.id, "76561199123456789", "steamLoginSecure=abc", "bun-qr");
  expect(enabled.listAll().length).toBe(1);
  enabled.remove(user.id);
  expect(enabled.listAll()).toEqual([]);
});
