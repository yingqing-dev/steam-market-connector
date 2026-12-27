import type { Database } from "bun:sqlite";
import type { UserStore } from "../auth/users";
import { SessionVault } from "../storage/session-vault";
import { DirectMarket } from "../steam/direct";
import { SteamClient } from "../steam/client";
import type { Identity } from "../steam/login";
import { PlanStore } from "./plans";

export type SteamSession = {
  market: DirectMarket;
  client: SteamClient;
  steamId: string;
  mode: "bun-qr" | "bun-session";
  attachedAt: string;
};

export class SessionManager {
  private sessions = new Map<string, SteamSession>();
  private cookies = new Map<string, string>();
  private storeCookies = new Map<string, string>();
  readonly vault: SessionVault;

  constructor(
    private readonly users: UserStore,
    private readonly db: Database,
    sessionKey?: string,
  ) {
    this.vault = new SessionVault(db, sessionKey);
  }

  get(userId: string): SteamSession | undefined {
    return this.sessions.get(userId);
  }

  require(userId: string): SteamSession {
    const session = this.sessions.get(userId);
    if (!session || !session.market.connected) {
      this.sessions.delete(userId);
      throw new Error(
        "No verified Steam session for this user. Start QR login or attach a community session.",
      );
    }
    return session;
  }

  async attach(
    userId: string,
    identity: Identity,
    mode: "bun-qr" | "bun-session",
    options: { preservePending?: boolean; storeCookie?: string } = {},
  ): Promise<SteamSession> {
    const user = this.users.getUser(userId);
    if (!user) throw new Error("Unknown user");
    if (user.steamId && user.steamId !== identity.steamId)
      throw new Error("User is already linked to another Steam account");
    const owner = this.users.steamIdOwner(identity.steamId);
    if (owner && owner !== userId)
      throw new Error("Steam account is already linked to another user");

    const market = new DirectMarket();
    try {
      await market.signIn(identity, mode);
      this.users.bindSteamId(userId, identity.steamId);
    } catch (cause) {
      market.logout();
      throw cause;
    }
    const previous = this.sessions.get(userId);
    if (previous) previous.market.logout();
    const session: SteamSession = {
      market,
      client: new SteamClient({ transport: market }),
      steamId: identity.steamId,
      mode,
      attachedAt: new Date().toISOString(),
    };
    this.sessions.set(userId, session);
    this.cookies.set(userId, identity.cookie);
    if (options.storeCookie) this.storeCookies.set(userId, options.storeCookie);
    else this.storeCookies.delete(userId);
    this.vault.save(
      userId,
      identity.steamId,
      identity.cookie,
      mode,
      options.storeCookie,
    );
    if (!options.preservePending) {
      // Old unexecuted intent from before a new login should not run.
      new PlanStore(this.db, userId).invalidatePending();
    }
    return session;
  }

  async restorePersisted(
    options: { preservePending?: boolean } = {},
  ): Promise<{ restored: number; dropped: number }> {
    if (!this.vault.enabled) return { restored: 0, dropped: 0 };
    let restored = 0;
    let dropped = 0;
    for (const entry of this.vault.listAll()) {
      try {
        await this.attach(
          entry.userId,
          { steamId: entry.steamId, cookie: entry.cookie },
          entry.mode,
          { ...options, storeCookie: entry.storeCookie },
        );
        restored++;
      } catch {
        this.vault.remove(entry.userId);
        dropped++;
      }
    }
    return { restored, dropped };
  }

  /** Internal-only cookie accessor for authenticated read helpers (never log or return). */
  internalCookie(userId: string): string {
    this.require(userId);
    const cookie = this.cookies.get(userId);
    if (!cookie)
      throw new Error("Missing Steam community cookie for this session");
    return cookie;
  }

  /** Internal-only store.steampowered.com cookie accessor for account/history reads. */
  internalStoreCookie(userId: string): string {
    this.require(userId);
    const cookie = this.storeCookies.get(userId);
    if (!cookie) {
      throw new Error(
        "No store.steampowered.com session stored yet. Sign in again with QR login (steam-market login-start --wait) to capture it.",
      );
    }
    return cookie;
  }

  logout(userId: string): void {
    const session = this.sessions.get(userId);
    if (session) session.market.logout();
    this.sessions.delete(userId);
    this.cookies.delete(userId);
    this.storeCookies.delete(userId);
    this.vault.remove(userId);
    new PlanStore(this.db, userId).invalidatePending();
  }

  status(userId: string) {
    const session = this.sessions.get(userId);
    return {
      attached: !!session,
      verified: !!session?.market.connected,
      steamId: session?.steamId,
      mode: session?.mode,
      attachedAt: session?.attachedAt,
    };
  }
}
