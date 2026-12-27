import type { Database } from "bun:sqlite";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { hasAsciiControl } from "../ascii";

export type Scope = "read" | "trade";
export type User = {
  id: string;
  name: string;
  steamId?: string;
  createdAt: string;
  updatedAt: string;
};
export type Auth = {
  user: User;
  scopes: Set<Scope>;
  tokenId: string;
};
type UserRow = {
  id: string;
  name: string;
  steam_id: string | null;
  created_at: string;
  updated_at: string;
};
type TokenRow = {
  id: string;
  user_id: string;
  token_hash: string;
  scopes: string;
  label: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};
type TokenJoinRow = TokenRow & {
  u_id: string;
  u_name: string;
  u_steam_id: string | null;
  u_created_at: string;
  u_updated_at: string;
};

const SCOPES = new Set<Scope>(["read", "trade"]);
const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export function normalizeScopes(input: string[] | string | undefined): Scope[] {
  const values =
    typeof input === "string"
      ? input
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean)
      : (input ?? ["read"]);
  const scopes = new Set<Scope>();
  for (const value of values) {
    if (!SCOPES.has(value as Scope)) throw new Error("Unknown scope: " + value);
    scopes.add(value as Scope);
  }
  if (!scopes.size) scopes.add("read");
  // Trade tokens are also allowed to read.
  if (scopes.has("trade")) scopes.add("read");
  return [...scopes].sort() as Scope[];
}

function toUser(row: UserRow): User {
  return {
    id: row.id,
    name: row.name,
    steamId: row.steam_id ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class UserStore {
  constructor(private readonly db: Database) {}

  createUser(input: { name: string; steamId?: string }): User {
    const name = input.name?.trim();
    if (!name || name.length > 80 || hasAsciiControl(name))
      throw new Error("Invalid user name");
    if (input.steamId !== undefined && !/^\d{17}$/.test(input.steamId))
      throw new Error("Invalid Steam ID");
    const now = new Date().toISOString();
    const id = randomUUID();
    this.db.run(
      "INSERT INTO users(id,name,steam_id,created_at,updated_at) VALUES(?,?,?,?,?)",
      [id, name, input.steamId ?? null, now, now],
    );
    return this.getUser(id)!;
  }

  getUser(id: string): User | undefined {
    const row = this.db
      .query("SELECT * FROM users WHERE id=?")
      .get(id) as UserRow | null;
    return row ? toUser(row) : undefined;
  }

  listUsers(): User[] {
    return (
      this.db
        .query("SELECT * FROM users ORDER BY created_at")
        .all() as UserRow[]
    ).map(toUser);
  }

  steamIdOwner(steamId: string): string | undefined {
    const row = this.db
      .query("SELECT id FROM users WHERE steam_id=?")
      .get(steamId) as { id: string } | null;
    return row?.id;
  }

  bindSteamId(userId: string, steamId: string): void {
    if (!/^\d{17}$/.test(steamId)) throw new Error("Invalid Steam ID");
    this.db
      .transaction(() => {
        const user = this.getUser(userId);
        if (!user) throw new Error("Unknown user");
        if (user.steamId && user.steamId !== steamId)
          throw new Error("User is already linked to another Steam account");
        const owner = this.steamIdOwner(steamId);
        if (owner && owner !== userId)
          throw new Error("Steam account is already linked to another user");
        if (user.steamId !== steamId)
          this.db.run("UPDATE users SET steam_id=?, updated_at=? WHERE id=?", [
            steamId,
            new Date().toISOString(),
            userId,
          ]);
      })
      .immediate();
  }

  unlinkSteamId(userId: string): void {
    this.db.run("UPDATE users SET steam_id=NULL, updated_at=? WHERE id=?", [
      new Date().toISOString(),
      userId,
    ]);
  }

  createToken(
    userId: string,
    input: { scopes?: string[] | string; label?: string } = {},
  ): { token: string; tokenId: string; scopes: Scope[] } {
    if (!this.getUser(userId)) throw new Error("Unknown user");
    const scopes = normalizeScopes(input.scopes);
    const label = input.label?.trim() || null;
    if (label && (label.length > 120 || hasAsciiControl(label)))
      throw new Error("Invalid token label");
    const token = "smcp_" + randomBytes(32).toString("base64url");
    const tokenId = randomUUID();
    this.db.run(
      "INSERT INTO tokens(id,user_id,token_hash,scopes,label,created_at) VALUES(?,?,?,?,?,?)",
      [
        tokenId,
        userId,
        sha256(token),
        JSON.stringify(scopes),
        label,
        new Date().toISOString(),
      ],
    );
    return { token, tokenId, scopes };
  }

  authenticate(token: string): Auth | undefined {
    if (!token || token.length > 200) return undefined;
    const row = this.db
      .query(
        `SELECT t.*, u.id AS u_id, u.name AS u_name, u.steam_id AS u_steam_id,
                u.created_at AS u_created_at, u.updated_at AS u_updated_at
         FROM tokens t JOIN users u ON u.id=t.user_id
         WHERE t.token_hash=? AND t.revoked_at IS NULL`,
      )
      .get(sha256(token)) as TokenJoinRow | null;
    if (!row) return undefined;
    this.db.run("UPDATE tokens SET last_used_at=? WHERE id=?", [
      new Date().toISOString(),
      row.id,
    ]);
    let scopes: Scope[];
    try {
      scopes = normalizeScopes(JSON.parse(row.scopes) as string[]);
    } catch {
      scopes = ["read"];
    }
    return {
      tokenId: row.id,
      scopes: new Set(scopes),
      user: {
        id: row.u_id,
        name: row.u_name,
        steamId: row.u_steam_id ?? undefined,
        createdAt: row.u_created_at,
        updatedAt: row.u_updated_at,
      },
    };
  }

  listTokens(userId: string) {
    return this.db
      .query(
        "SELECT id,scopes,label,created_at,last_used_at,revoked_at FROM tokens WHERE user_id=? ORDER BY created_at",
      )
      .all(userId);
  }

  revokeToken(tokenId: string): boolean {
    const res = this.db.run(
      "UPDATE tokens SET revoked_at=? WHERE id=? AND revoked_at IS NULL",
      [new Date().toISOString(), tokenId],
    );
    return res.changes === 1;
  }
}
