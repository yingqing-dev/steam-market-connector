import type { Database } from "bun:sqlite";
import type { UserStore } from "../auth/users";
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

  constructor(
    private readonly users: UserStore,
    private readonly db: Database,
  ) {}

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
    // Old unexecuted intent from before this session should not run.
    new PlanStore(this.db, userId).invalidatePending();
    return session;
  }

  logout(userId: string): void {
    const session = this.sessions.get(userId);
    if (session) session.market.logout();
    this.sessions.delete(userId);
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
