#!/usr/bin/env bun
process.umask(0o077);
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { loadConfig } from "../src/config";
import { openDatabase } from "../src/storage/database";
import { UserStore } from "../src/auth/users";
import { migrateLegacyPlanRow } from "../src/domain/plans";

function option(name: string): string | undefined {
  const i = process.argv.indexOf("--" + name);
  return i === -1 ? undefined : process.argv[i + 1];
}
const from = option("from") ?? "steam-market.sqlite";
const to = option("to") ?? loadConfig().dbPath;
const userId = option("user-id");
if (!userId) {
  console.error("Usage: bun run migrate -- --from old.sqlite --to new.sqlite --user-id <id>");
  process.exit(1);
}
if (!existsSync(from)) {
  console.error("Missing legacy database: " + from);
  process.exit(1);
}
const db = openDatabase(to);
const users = new UserStore(db);
const user = users.getUser(userId);
if (!user) {
  console.error("Unknown user: " + userId);
  process.exit(1);
}
const legacy = new Database(from, { readonly: true });
const tables = legacy.query("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
if (!tables.some((t) => t.name === "trade_plans")) {
  console.error("Legacy database has no trade_plans table");
  process.exit(1);
}
const rows = legacy.query("SELECT * FROM trade_plans").all() as {
  id: string;
  payload: string;
  status: string;
  created_at: string;
  expires_at: string;
  updated_at: string;
}[];
const existing = new Set(
  (db.query("SELECT id FROM trade_plans").all() as { id: string }[]).map((r) => r.id),
);
let migrated = 0;
for (const row of rows) {
  if (existing.has(row.id)) continue;
  let items: { quote?: { steamId?: string } }[];
  try {
    items = JSON.parse(row.payload);
  } catch {
    console.error("Invalid payload for plan " + row.id);
    continue;
  }
  if (user.steamId && items.some((i) => i.quote?.steamId && i.quote.steamId !== user.steamId)) {
    console.error("Plan " + row.id + " belongs to another Steam account; skipped");
    continue;
  }
  migrateLegacyPlanRow(db, userId, row);
  migrated++;
}
console.log(JSON.stringify({ from, to, userId, scanned: rows.length, migrated }, null, 2));
