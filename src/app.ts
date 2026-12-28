import { MarketService } from "./domain/market-service";
import type { Config } from "./config";
import { UserStore } from "./auth/users";
import { openDatabase } from "./storage/database";
import { Trades } from "./domain/trades";
import {
  PlanStore,
  invalidatePendingAll,
  recoverInterruptedAll,
} from "./domain/plans";
import { SessionManager } from "./domain/sessions";
import { LoginManager } from "./domain/logins";
import { MarketCache } from "./storage/market-cache";

export class App {
  readonly db;
  readonly users: UserStore;
  readonly sessions: SessionManager;
  readonly logins: LoginManager;
  readonly market: MarketService;
  readonly cache: MarketCache;

  constructor(
    readonly config: Config,
    options: { preservePending?: boolean } = {},
  ) {
    this.db = openDatabase(config.dbPath);
    this.users = new UserStore(this.db);
    this.sessions = new SessionManager(this.users, this.db, config.sessionKey);
    this.logins = new LoginManager(this.sessions);
    this.cache = new MarketCache(this.db);
    this.cache.pruneExpired();
    this.market = new MarketService(this.cache);
    // Never replay an interrupted write; old pending intent needs a fresh session on server restart.
    recoverInterruptedAll(this.db);
    if (!options.preservePending) {
      invalidatePendingAll(this.db);
    }
  }

  planStore(userId: string) {
    return new PlanStore(this.db, userId);
  }

  trades(userId: string) {
    const session = this.sessions.require(userId);
    return new Trades(session.client, this.planStore(userId), session.market);
  }
}
