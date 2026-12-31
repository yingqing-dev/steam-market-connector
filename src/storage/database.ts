import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function openDatabase(path: string) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.run("PRAGMA busy_timeout=3000");
  db.run("PRAGMA journal_mode=WAL");
  db.run("PRAGMA foreign_keys=ON");
  initSchema(db);
  return db;
}

export function initSchema(db: Database) {
  const legacy = db.query("PRAGMA table_info(trade_plans)").all() as {
    name: string;
  }[];
  if (legacy.length && !legacy.some((c) => c.name === "user_id"))
    throw new Error(
      "Incompatible database schema: trade_plans is missing user_id.",
    );
  db.run(`
    CREATE TABLE IF NOT EXISTS users(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      steam_id TEXT UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
  db.run(`
    CREATE TABLE IF NOT EXISTS tokens(
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      scopes TEXT NOT NULL,
      label TEXT,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT
    )`);
  db.run(`
    CREATE TABLE IF NOT EXISTS trade_plans(
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
  db.run(`
    CREATE TABLE IF NOT EXISTS purchase_plans(
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      app_id INTEGER NOT NULL,
      package_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      expected_cents INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )`);
  db.run(`
    CREATE TABLE IF NOT EXISTS encrypted_sessions(
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      ciphertext TEXT NOT NULL,
      iv TEXT NOT NULL,
      auth_tag TEXT NOT NULL,
      mode TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
  db.run(`
    CREATE TABLE IF NOT EXISTS market_cache(
      key TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      cached_at TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    )`);
  db.run(
    "CREATE INDEX IF NOT EXISTS idx_market_cache_expires ON market_cache(expires_at)",
  );
  db.run(
    "CREATE INDEX IF NOT EXISTS idx_trade_plans_user ON trade_plans(user_id, status)",
  );
  db.run("CREATE INDEX IF NOT EXISTS idx_tokens_user ON tokens(user_id)");
}
