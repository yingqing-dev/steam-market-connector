import type { Database } from "bun:sqlite";
import type { Quote, Outcome } from "../steam/types";

export type State =
  | "pending"
  | "review"
  | "checking"
  | "sending"
  | "expired"
  | "dismissed"
  | "blocked"
  | "skipped"
  | Outcome["status"];
export type Entry = {
  quote: Quote;
  status: State;
  message?: string;
  listingId?: string;
};
export type Plan = {
  id: string;
  createdAt: string;
  expiresAt: string;
  items: Entry[];
  status: State | "partial";
};
type RecordRow = {
  id: string;
  user_id: string;
  payload: string;
  status: State;
  created_at: string;
  expires_at: string;
};

export class PlanStore {
  constructor(
    private readonly db: Database,
    private readonly userId: string,
  ) {}

  private decode(row: RecordRow): Plan {
    const items = JSON.parse(row.payload) as Entry[];
    return {
      id: row.id,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      items,
      status: row.status,
    };
  }

  get(id: string): Plan {
    const row = this.db
      .query("SELECT * FROM trade_plans WHERE id=? AND user_id=?")
      .get(id, this.userId) as RecordRow | null;
    if (!row) throw new Error("Unknown plan");
    const plan = this.decode(row);
    if (
      ["pending", "review"].includes(plan.status) &&
      Date.parse(plan.expiresAt) <= Date.now()
    ) {
      this.transition(plan, plan.status, "expired");
      return this.get(id);
    }
    return plan;
  }

  list(pendingOnly = false): Plan[] {
    const ids = this.db
      .query(
        "SELECT id FROM trade_plans WHERE user_id=?" +
          (pendingOnly ? " AND status IN ('pending','review')" : "") +
          " ORDER BY created_at DESC LIMIT 200",
      )
      .all(this.userId) as { id: string }[];
    return ids
      .map((r) => this.get(r.id))
      .filter((p) => !pendingOnly || ["pending", "review"].includes(p.status));
  }

  create(quotes: Quote[], expires = Date.now() + 300000): Plan {
    if (!quotes.length) throw new Error("No items to prepare");
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const items = quotes.map((quote) => ({ quote, status: "pending" }));
    this.db.run(
      "INSERT INTO trade_plans(id,user_id,payload,status,created_at,expires_at,updated_at) VALUES(?,?,?,?,?,?,?)",
      [
        id,
        this.userId,
        JSON.stringify(items),
        "pending",
        now,
        new Date(expires).toISOString(),
        now,
      ],
    );
    return this.get(id);
  }

  transition(plan: Plan, from: Plan["status"], to: Plan["status"]): void {
    const now = new Date().toISOString();
    const items = plan.items.map((i) =>
      i.status === from && ["pending", "review"].includes(from)
        ? { ...i, status: to as State }
        : i,
    );
    const res = this.db
      .query(
        "UPDATE trade_plans SET status=?, payload=?, updated_at=? WHERE id=? AND user_id=? AND status=?" +
          (["review", "checking"].includes(to) && to !== from
            ? " AND expires_at>?"
            : ""),
      )
      .run(
        to,
        JSON.stringify(items),
        now,
        plan.id,
        this.userId,
        from,
        ...(["review", "checking"].includes(to) && to !== from ? [now] : []),
      );
    if (res.changes !== 1)
      throw new Error("Plan expired, changed or already claimed");
    plan.status = to;
    plan.items = items;
  }

  claim(id: string): Plan {
    return this.db
      .transaction(() => {
        const plan = this.get(id);
        if (!["pending", "review"].includes(plan.status))
          throw new Error("Plan is not ready for execution");
        const rows = this.db
          .query(
            "SELECT * FROM trade_plans WHERE user_id=? AND id<>? AND status NOT IN ('expired','dismissed','pending','review','blocked','rejected')",
          )
          .all(this.userId, id) as RecordRow[];
        const key = (q: Quote) =>
          q.listingId
            ? [q.steamId, "listing", q.listingId].join("/")
            : [q.steamId, q.appId, q.contextId, q.assetId].join("/");
        const targets = new Set(plan.items.map((i) => key(i.quote)));
        for (const row of rows) {
          for (const item of this.decode(row).items) {
            if (
              targets.has(key(item.quote)) &&
              [
                "sending",
                "checking",
                "unknown",
                "awaiting_guard",
                "accepted",
              ].includes(item.status)
            )
              throw new Error(
                "Earlier operation unresolved for this target; reconcile first",
              );
          }
        }
        this.transition(plan, plan.status, "checking");
        return plan;
      })
      .immediate();
  }

  invalidatePending(): void {
    this.db
      .transaction(() => {
        const rows = this.db
          .query(
            "SELECT id FROM trade_plans WHERE user_id=? AND status IN ('pending','review')",
          )
          .all(this.userId) as { id: string }[];
        for (const row of rows) {
          const plan = this.get(row.id);
          if (["pending", "review"].includes(plan.status))
            this.transition(plan, plan.status, "expired");
        }
      })
      .immediate();
  }
}

export function recoverInterruptedAll(db: Database): void {
  const rows = db
    .query("SELECT id, user_id FROM trade_plans WHERE status='checking'")
    .all() as { id: string; user_id: string }[];
  for (const row of rows) {
    const store = new PlanStore(db, row.user_id);
    const plan = store.get(row.id);
    for (const item of plan.items) {
      if (item.status === "sending") item.status = "unknown";
      if (item.status === "checking") item.status = "skipped";
    }
    const states = new Set(plan.items.map((i) => i.status));
    store.transition(
      plan,
      "checking",
      states.size === 1 ? plan.items[0].status : "partial",
    );
  }
}

export function invalidatePendingAll(db: Database): void {
  const rows = db
    .query(
      "SELECT id, user_id FROM trade_plans WHERE status IN ('pending','review')",
    )
    .all() as { id: string; user_id: string }[];
  for (const row of rows) {
    const store = new PlanStore(db, row.user_id);
    const plan = store.get(row.id);
    if (["pending", "review"].includes(plan.status))
      store.transition(plan, plan.status, "expired");
  }
}

export function migrateLegacyPlanRow(
  db: Database,
  userId: string,
  row: {
    id: string;
    payload: string;
    status: string;
    created_at: string;
    expires_at: string;
    updated_at: string;
  },
): void {
  const status = row.status === "review" ? "expired" : row.status;
  db.run(
    "INSERT INTO trade_plans(id,user_id,payload,status,created_at,expires_at,updated_at) VALUES(?,?,?,?,?,?,?)",
    [
      row.id,
      userId,
      row.payload,
      status,
      row.created_at,
      row.expires_at,
      row.updated_at,
    ],
  );
}
