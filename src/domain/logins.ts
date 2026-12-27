import { EAuthTokenPlatformType, LoginSession } from "steam-session";
import QRCode from "qrcode";
import { communityIdentity, storeIdentity } from "../steam/login";
import type { SessionManager } from "./sessions";

export type LoginStatus =
  "idle" | "pending" | "waiting" | "authenticated" | "failed" | "expired";
export type LoginState = {
  status: LoginStatus;
  qrUrl?: string;
  error?: string;
  steamId?: string;
  startedAt?: string;
  expiresAt?: string;
};
type Attempt = { session: LoginSession; generation: number };

export class LoginManager {
  private states = new Map<string, LoginState>();
  private attempts = new Map<string, Attempt>();
  private generations = new Map<string, number>();

  constructor(private readonly sessions: SessionManager) {}

  status(userId: string): LoginState {
    return this.states.get(userId) ?? { status: "idle" };
  }

  private nextGeneration(userId: string): number {
    const n = (this.generations.get(userId) ?? 0) + 1;
    this.generations.set(userId, n);
    return n;
  }

  reset(userId: string): void {
    this.cancel(userId);
    this.states.set(userId, { status: "idle" });
  }

  cancel(userId: string): void {
    this.nextGeneration(userId);
    const attempt = this.attempts.get(userId);
    if (attempt) attempt.session.cancelLoginAttempt();
    this.attempts.delete(userId);
    if (["pending", "waiting"].includes(this.status(userId).status))
      this.states.set(userId, { status: "idle" });
  }

  async start(
    userId: string,
  ): Promise<{ qrUrl: string; png: Buffer; expiresAt: string }> {
    this.cancel(userId);
    const generation = this.nextGeneration(userId);
    const session = new LoginSession(EAuthTokenPlatformType.WebBrowser);
    session.loginTimeout = 120000;
    const startedAt = new Date();
    const expiresAt = new Date(startedAt.getTime() + 120000).toISOString();
    this.attempts.set(userId, { session, generation });
    this.states.set(userId, {
      status: "pending",
      startedAt: startedAt.toISOString(),
      expiresAt,
    });
    const current = () => this.generations.get(userId) === generation;
    const finish = (state: Partial<LoginState> & { status: LoginStatus }) => {
      if (!current()) return;
      this.states.set(userId, {
        ...(this.states.get(userId) ?? { status: "pending" as const }),
        ...state,
      });
      this.attempts.delete(userId);
    };

    session.on("error", () =>
      finish({ status: "failed", error: "Steam login failed" }),
    );
    session.once("timeout", () =>
      finish({ status: "expired", error: "QR code expired" }),
    );
    session.once("remoteInteraction", () => {
      if (current())
        this.states.set(userId, {
          ...(this.states.get(userId) ?? { status: "pending" as const }),
          status: "waiting",
        });
    });
    session.once("authenticated", async () => {
      if (!current()) return;
      try {
        const cookies = await session.getWebCookies();
        if (!current()) return;
        const identity = communityIdentity(
          session.steamID.getSteamID64(),
          cookies,
        );
        const storeCookie = storeIdentity(
          session.steamID.getSteamID64(),
          cookies,
        );
        await this.sessions.attach(userId, identity, "bun-qr", { storeCookie });
        if (current())
          this.states.set(userId, {
            ...(this.states.get(userId) ?? { status: "pending" as const }),
            status: "authenticated",
            steamId: identity.steamId,
            error: undefined,
          });
      } catch (error) {
        if (current())
          this.states.set(userId, {
            ...(this.states.get(userId) ?? { status: "pending" as const }),
            status: "failed",
            error:
              error instanceof Error ? error.message : "Steam login failed",
          });
      } finally {
        if (current()) this.attempts.delete(userId);
      }
    });

    try {
      const { qrChallengeUrl } = await session.startWithQR();
      if (
        !qrChallengeUrl ||
        new URL(qrChallengeUrl).origin !== "https://s.team"
      )
        throw new Error("Unexpected QR login origin");
      if (!current()) throw new Error("Login cancelled");
      this.states.set(userId, {
        ...(this.states.get(userId) ?? { status: "pending" as const }),
        qrUrl: qrChallengeUrl,
      });
      const png = await QRCode.toBuffer(qrChallengeUrl, {
        type: "png",
        width: 320,
        margin: 2,
      });
      return { qrUrl: qrChallengeUrl, png, expiresAt };
    } catch (error) {
      finish({
        status: "failed",
        error: error instanceof Error ? error.message : "Steam login failed",
      });
      throw error;
    }
  }
}
