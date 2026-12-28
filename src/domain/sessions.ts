import type { Database } from "bun:sqlite";
import type { UserStore } from "../auth/users";
import { SessionVault } from "../storage/session-vault";
import { LoginSession, EAuthTokenPlatformType } from "steam-session";
import { communityIdentity, storeIdentity } from "../steam/login";
import { LoginRequired, DirectMarket } from "../steam/direct";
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

async function renew(token: string, steamId: string) {
  const login = new LoginSession(EAuthTokenPlatformType.WebBrowser);
  login.refreshToken = token;
  if (login.steamID.getSteamID64() !== steamId) throw Error("Account mismatch");
  const cookies = await login.getWebCookies();
  return {
    identity: communityIdentity(steamId, cookies),
    storeCookie: storeIdentity(steamId, cookies),
  };
}
export class SessionManager {
  private issues = new Map<string, string>();
  private restoring = new Map<string, Promise<void>>();
  async ensure(id: string) {
    if (this.get(id)?.market.connected || !this.vault.enabled) return;
    let work = this.restoring.get(id);
    if (!work) {
      work = this.restorePersisted({ only: id, preservePending: true })
        .then(() => {})
        .finally(() => this.restoring.delete(id));
      this.restoring.set(id, work);
    }
    await work;
  }

  private sessions = new Map<string, SteamSession>();
  private cookies = new Map<string, string>();
  private storeCookies = new Map<string, string>();
  readonly vault: SessionVault;

  constructor(
    private readonly users: UserStore,
    private readonly db: Database,
    sessionKey?: string,
    private readonly refresh = renew,
    private readonly makeMarket = () => new DirectMarket(),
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
        this.issues.get(userId) ??
          "No verified Steam session for this user. Start QR login or attach a community session.",
      );
    }
    return session;
  }

  async attach(
    userId: string,
    identity: Identity,
    mode: "bun-qr" | "bun-session",
    options: {
      preservePending?: boolean;
      storeCookie?: string;
      refreshToken?: string;
      restoredAt?: string;
      renewed?: boolean;
    } = {},
  ): Promise<SteamSession> {
    const user = this.users.getUser(userId);
    if (!user) throw new Error("Unknown user");
    if (user.steamId && user.steamId !== identity.steamId)
      throw new Error("User is already linked to another Steam account");
    const owner = this.users.steamIdOwner(identity.steamId);
    if (owner && owner !== userId)
      throw new Error("Steam account is already linked to another user");

    const market = this.makeMarket();
    try {
      await market.signIn(identity, mode);
      this.db
        .transaction(() => {
          if (
            options.restoredAt &&
            !this.db
              .query(
                "SELECT 1 FROM encrypted_sessions WHERE user_id=? AND updated_at=?",
              )
              .get(userId, options.restoredAt)
          )
            throw Error("Session changed");
          this.users.bindSteamId(userId, identity.steamId);
          if (!options.restoredAt || options.renewed)
            this.vault.save(
              userId,
              identity.steamId,
              identity.cookie,
              mode,
              options.storeCookie,
              options.refreshToken,
            );
        })
        .immediate();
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
    this.issues.delete(userId);
    if (!options.preservePending) {
      // Old unexecuted intent from before a new login should not run.
      new PlanStore(this.db, userId).invalidatePending();
    }
    return session;
  }

  async restorePersisted(
    options: { preservePending?: boolean; only?: string } = {},
  ) {
    let restored = 0,
      failed = 0;
    for (const e of this.vault.listAll(options.only, (id) => {
      failed++;
      this.issues.set(
        id,
        "Cannot decrypt session. Check session key or database.",
      );
    })) {
      const opts = {
        ...options,
        restoredAt: e.updatedAt,
        refreshToken: e.refreshToken,
        storeCookie: e.storeCookie,
      };
      try {
        try {
          await this.attach(
            e.userId,
            { steamId: e.steamId, cookie: e.cookie },
            e.mode,
            opts,
          );
        } catch (error) {
          if (!(error instanceof LoginRequired) || !e.refreshToken) throw error;
          const fresh = await this.refresh(e.refreshToken, e.steamId);
          if (fresh.identity.steamId !== e.steamId)
            throw Error("Account mismatch", { cause: error });
          await this.attach(e.userId, fresh.identity, e.mode, {
            ...opts,
            storeCookie: fresh.storeCookie,
            renewed: true,
          });
        }
        restored++;
      } catch (error) {
        failed++;
        this.issues.set(
          e.userId,
          error instanceof LoginRequired
            ? "Steam login required. Run steam-market login-start --wait --qr-ascii"
            : "Steam verification or refresh failed. Credentials retained. Retry or sign in again with QR.",
        );
      }
    }
    return { restored, failed };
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
    this.issues.delete(userId);
    this.vault.remove(userId);
    new PlanStore(this.db, userId).invalidatePending();
  }

  status(userId: string) {
    const session = this.sessions.get(userId);
    return {
      issue: this.issues.get(userId),
      attached: !!session,
      verified: !!session?.market.connected,
      steamId: session?.steamId,
      mode: session?.mode,
      attachedAt: session?.attachedAt,
    };
  }
}
