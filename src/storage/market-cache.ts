import type { Database } from "bun:sqlite";

export interface CacheResult<T> {
  value: T;
  cached: boolean;
  cachedAt: string;
}

export class MarketCache {
  private readonly flights = new Map<string, Promise<CacheResult<unknown>>>();
  constructor(private readonly db: Database) {}

  get<T>(key: string): CacheResult<T> | undefined {
    const now = Date.now();
    const row = this.db
      .query(
        "SELECT payload, cached_at, expires_at FROM market_cache WHERE key = ?",
      )
      .get(key) as {
      payload: string;
      cached_at: string;
      expires_at: number;
    } | null;
    if (!row) return undefined;
    if (row.expires_at <= now) {
      this.db.query("DELETE FROM market_cache WHERE key = ?").run(key);
      return undefined;
    }
    try {
      return {
        value: JSON.parse(row.payload) as T,
        cached: true,
        cachedAt: row.cached_at,
      };
    } catch {
      this.db.query("DELETE FROM market_cache WHERE key = ?").run(key);
      return undefined;
    }
  }

  set<T>(key: string, value: T, ttlMs: number): CacheResult<T> {
    const now = Date.now();
    const cachedAt = new Date(now).toISOString();
    const expiresAt = now + ttlMs;
    this.db
      .query(
        `INSERT INTO market_cache(key, payload, cached_at, expires_at)
         VALUES(?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           payload = excluded.payload,
           cached_at = excluded.cached_at,
           expires_at = excluded.expires_at`,
      )
      .run(key, JSON.stringify(value), cachedAt, expiresAt);
    return { value, cached: false, cachedAt };
  }

  async getOrFetch<T>(
    key: string,
    ttlMs: number,
    fetcher: () => Promise<T>,
    options: { fresh?: boolean } = {},
  ): Promise<CacheResult<T>> {
    if (!options.fresh) {
      const hit = this.get<T>(key);
      if (hit) return hit;
    }
    const pending = this.flights.get(key);
    if (pending) return pending as Promise<CacheResult<T>>;
    const work = fetcher()
      .then((value) => this.set(key, value, ttlMs))
      .finally(() => this.flights.delete(key));
    this.flights.set(key, work);
    return work;
  }

  pruneExpired(): number {
    const res = this.db
      .query("DELETE FROM market_cache WHERE expires_at <= ?")
      .run(Date.now());
    return res.changes;
  }
}
