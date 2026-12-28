import type { Database } from "bun:sqlite";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

export interface PersistedSession {
  userId: string;
  steamId: string;
  cookie: string;
  refreshToken?: string;
  storeCookie?: string;
  mode: "bun-qr" | "bun-session";
  updatedAt: string;
}

function deriveKey(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest();
}

export function encryptSessionPayload(
  secret: string,
  payload: {
    steamId: string;
    cookie: string;
    storeCookie?: string;
    refreshToken?: string;
  },
): { ciphertext: string; iv: string; authTag: string } {
  const key = deriveKey(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const plain = JSON.stringify(payload);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return {
    ciphertext: enc.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

export function decryptSessionPayload(
  secret: string,
  row: { ciphertext: string; iv: string; authTag: string },
): {
  steamId: string;
  cookie: string;
  storeCookie?: string;
  refreshToken?: string;
} {
  const key = deriveKey(secret);
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(row.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(row.authTag, "base64"));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(row.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
  const parsed = JSON.parse(plain) as {
    steamId?: unknown;
    cookie?: unknown;
    storeCookie?: unknown;
    refreshToken?: unknown;
  };
  if (typeof parsed.steamId !== "string" || typeof parsed.cookie !== "string") {
    throw new Error("Invalid decrypted session payload");
  }
  return {
    steamId: parsed.steamId,
    cookie: parsed.cookie,
    refreshToken:
      typeof parsed.refreshToken === "string" ? parsed.refreshToken : undefined,
    storeCookie:
      typeof parsed.storeCookie === "string" ? parsed.storeCookie : undefined,
  };
}

export class SessionVault {
  constructor(
    private readonly db: Database,
    private readonly secret?: string,
  ) {}

  get enabled(): boolean {
    return Boolean(this.secret);
  }

  save(
    userId: string,
    steamId: string,
    cookie: string,
    mode: "bun-qr" | "bun-session",
    storeCookie?: string,
    refreshToken?: string,
  ): void {
    if (!this.secret) return;
    const { ciphertext, iv, authTag } = encryptSessionPayload(this.secret, {
      steamId,
      cookie,
      storeCookie,
      refreshToken,
    });
    const now = new Date().toISOString();
    this.db
      .query(
        `INSERT INTO encrypted_sessions(user_id, ciphertext, iv, auth_tag, mode, updated_at)
         VALUES(?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           ciphertext = excluded.ciphertext,
           iv = excluded.iv,
           auth_tag = excluded.auth_tag,
           mode = excluded.mode,
           updated_at = excluded.updated_at`,
      )
      .run(userId, ciphertext, iv, authTag, mode, now);
  }

  remove(userId: string): void {
    this.db
      .query("DELETE FROM encrypted_sessions WHERE user_id = ?")
      .run(userId);
  }

  listAll(
    only?: string,
    onUnreadable?: (id: string) => void,
  ): PersistedSession[] {
    if (!this.secret) return [];
    const rows = this.db
      .query(
        "SELECT user_id, ciphertext, iv, auth_tag, mode, updated_at FROM encrypted_sessions",
      )
      .all() as Array<{
      user_id: string;
      ciphertext: string;
      iv: string;
      auth_tag: string;
      mode: "bun-qr" | "bun-session";
      updated_at: string;
    }>;

    const results: PersistedSession[] = [];
    for (const row of rows) {
      if (only && row.user_id !== only) continue;
      try {
        const payload = decryptSessionPayload(this.secret, {
          ciphertext: row.ciphertext,
          iv: row.iv,
          authTag: row.auth_tag,
        });
        results.push({
          userId: row.user_id,
          steamId: payload.steamId,
          cookie: payload.cookie,
          storeCookie: payload.storeCookie,
          refreshToken: payload.refreshToken,
          mode: row.mode,
          updatedAt: row.updated_at,
        });
      } catch {
        // A wrong key must never destroy a recoverable session.
        onUnreadable?.(row.user_id);
      }
    }
    return results;
  }
}
