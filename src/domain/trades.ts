import type {
  MarketTransport,
  Quote,
  Target,
  Row,
  Outcome,
} from "../steam/types";
import { SteamClient } from "../steam/client";
import { PlanStore, type Plan } from "./plans";
import { id, integer, label, errorText } from "../steam/validation";
type Args = Record<string, unknown>;
export class Trades {
  private running = false;
  constructor(
    readonly client: SteamClient,
    readonly store: PlanStore,
    readonly transport: MarketTransport,
  ) {}
  async account() {
    if (!this.transport.connected)
      throw new Error("Start a verified local Steam session");
    return id((await this.transport.call("account", {})).steamId, "steamId");
  }
  async prepare(args: Args, action: Target["action"] = "sell") {
    const steamId = await this.account();
    if (args.steamId != null && args.steamId !== steamId)
      throw new Error("Wrong account");
    if (args.currency !== undefined && args.currency !== "CNY")
      throw new Error("Only CNY supported for writes");
    if (args.amountCents !== undefined)
      throw new Error("Specify buyerPaysCents explicitly");
    const appId = integer(args.appId ?? 730, "appId"),
      contextId = id(args.contextId ?? "2", "contextId");
    const price =
      action === "cancel" ? 0 : integer(args.buyerPaysCents, "buyerPaysCents");
    const common = {
      steamId,
      appId,
      contextId,
      action,
      currency: "CNY" as const,
      quantity: 1 as const,
    };
    const targets: Target[] = [];
    if (action === "sell") {
      const inventory = await this.client.getInventory(
        steamId,
        appId,
        contextId,
      );
      if (
        [args.assetId, args.assetIds, args.marketHashName].filter(
          (x) => x != null,
        ).length !== 1
      )
        throw new Error("Specify assetId, assetIds or exact marketHashName");
      let ids: string[];
      if (args.marketHashName != null) {
        const count = integer(args.quantity ?? 1, "quantity", 20);
        const hash = label(args.marketHashName);
        ids = inventory
          .filter((i) => i.market_hash_name === hash && i.marketable === 1)
          .map((i) => i.assetid)
          .sort()
          .slice(0, count);
        if (ids.length !== count)
          throw new Error("Insufficient marketable items");
      } else {
        const values = args.assetIds ?? [args.assetId];
        if (
          !Array.isArray(values) ||
          !values.length ||
          values.length > 20 ||
          args.quantity !== undefined
        )
          throw new Error(
            "Select 1-20 unique assets; quantity applies only to a name",
          );
        ids = values.map((v) => id(v, "assetId"));
      }
      if (new Set(ids).size !== ids.length) throw new Error("Duplicate asset");
      for (const assetId of ids) {
        const item = inventory.find((i) => i.assetid === assetId);
        if (
          item?.marketable !== 1 ||
          !item.name ||
          !item.market_hash_name ||
          !(Number(item.amount) >= 1)
        )
          throw new Error("Unavailable asset " + assetId);
        targets.push({
          ...common,
          assetId,
          marketHashName: item.market_hash_name,
          name: item.name,
          buyerPaysCents: price,
        });
      }
    } else {
      const listingId = id(args.listingId, "listingId");
      const row = await this.listing(steamId, listingId);
      if (
        !row?.buyerPaysCents ||
        !row.sellerReceivesCents ||
        row.currency !== "CNY" ||
        row.quantity !== 1 ||
        !row.marketKey?.startsWith(appId + "/")
      )
        throw new Error("Single CNY listing with a stable ID required");
      if (action === "update" && price === row.buyerPaysCents)
        throw new Error("Price is unchanged");
      targets.push({
        ...common,
        listingId,
        page: row.page,
        currencyId: row.currencyId,
        marketHashName: row.marketKey.slice(row.marketKey.indexOf("/") + 1),
        name: row.name,
        previousBuyerPaysCents: row.buyerPaysCents,
        previousSellerReceivesCents: row.sellerReceivesCents,
        buyerPaysCents: action === "cancel" ? row.buyerPaysCents : price,
      });
    }
    const quotes: Quote[] = [];
    for (const target of targets) {
      const preview = await this.transport.call("preview", target);
      if (
        preview.buyerPaysCents !== target.buyerPaysCents ||
        integer(preview.sellerReceivesCents, "net") > target.buyerPaysCents ||
        (action === "cancel" &&
          preview.sellerReceivesCents !== target.previousSellerReceivesCents)
      )
        throw new Error("Steam price mismatch");
      quotes.push({
        ...target,
        sellerReceivesCents: preview.sellerReceivesCents,
        source: preview.source,
        steamFeeCents: preview.steamFeeCents,
        publisherFeeCents: preview.publisherFeeCents,
      });
    }
    return this.store.create(quotes);
  }
  async listing(steamId: string, listingId: string): Promise<Row | undefined> {
    for (let page = 1; page <= 100; page++) {
      const data = await this.transport.call("listings", { page });
      if (data.steamId !== steamId) throw new Error("Account changed");
      const row = data.rows.find((r) => r.listingId === listingId);
      if (row || !data.hasNext) return row ? { ...row, page } : undefined;
    }
    throw new Error("Listing page limit exceeded");
  }
  dismiss(id: string) {
    const p = this.store.get(id);
    if (!["pending", "review"].includes(p.status))
      throw new Error("Cannot dismiss a submitted plan");
    this.store.transition(p, p.status, "dismissed");
    return p;
  }
  private async recheck(q: Quote) {
    if ((await this.account()) !== q.steamId)
      throw new Error("Account changed");
    if (q.action === "sell") {
      const items = await this.client.getInventory(
        q.steamId,
        q.appId,
        q.contextId,
      );
      if (
        !items.some(
          (i) =>
            i.assetid === q.assetId &&
            i.marketable === 1 &&
            i.market_hash_name === q.marketHashName &&
            Number(i.amount) >= 1,
        )
      )
        throw new Error("Asset changed");
    } else {
      const row = await this.listing(q.steamId, q.listingId!);
      if (
        !row ||
        row.currencyId !== q.currencyId ||
        row.marketKey !== q.appId + "/" + q.marketHashName ||
        row.quantity !== 1 ||
        row.currency !== q.currency ||
        row.buyerPaysCents !== q.previousBuyerPaysCents ||
        row.sellerReceivesCents !== q.previousSellerReceivesCents
      )
        throw new Error("Listing changed");
    }
    const p = await this.transport.call("preview", q);
    if (
      q.buyerPaysCents !== p.buyerPaysCents ||
      q.sellerReceivesCents !== p.sellerReceivesCents ||
      q.steamFeeCents !== p.steamFeeCents ||
      q.publisherFeeCents !== p.publisherFeeCents
    )
      throw new Error("Quote changed; prepare again");
  }
  // Execution is triggered only through an authenticated MCP call with the trade scope.
  async execute(planId: string) {
    if (this.running) throw new Error("Another trade in progress");
    this.running = true;
    try {
      const plan = this.store.claim(planId);
      for (let index = 0; index < plan.items.length; index++) {
        const entry = plan.items[index],
          q = entry.quote;
        try {
          if (Date.now() >= Date.parse(plan.expiresAt))
            throw new Error("Plan expired");
          await this.recheck(q);
          if (Date.now() >= Date.parse(plan.expiresAt))
            throw new Error("Plan expired");
          entry.status = "sending";
          this.store.transition(plan, "checking", "checking");
          const result: Outcome = await this.transport.call("execute", q);
          entry.status = [
            "accepted",
            "awaiting_guard",
            "rejected",
            "unknown",
          ].includes(result.status)
            ? result.status
            : "unknown";
          entry.message = result.message;
          entry.listingId = result.listingId;
        } catch (e) {
          entry.status = entry.status === "sending" ? "unknown" : "blocked";
          entry.message = errorText(e);
        }
        this.store.transition(plan, "checking", "checking");
        if (entry.status !== "accepted") {
          for (const rest of plan.items.slice(index + 1))
            rest.status = "skipped";
          break;
        }
      }
      const states = new Set(plan.items.map((i) => i.status));
      this.store.transition(
        plan,
        "checking",
        states.size === 1 ? plan.items[0].status : "partial",
      );
      if (plan.items.some((i) => i.status === "accepted")) {
        try {
          return await this.readback(plan);
        } catch {
          // An accepted action must never be sent again because the readback failed.
          return this.store.get(plan.id);
        }
      }
      return plan;
    } finally {
      this.running = false;
    }
  }
  async reconcile(planId: string) {
    const p = this.store.get(planId);
    if (this.running || ["pending", "review"].includes(p.status))
      throw new Error("Plan not ready for reconciliation");
    return this.readback(p);
  }
  private async readback(p: Plan) {
    for (const i of p.items) {
      const q = i.quote;
      if (
        !["unknown", "sending", "accepted", "awaiting_guard"].includes(i.status)
      )
        continue;
      const listingId = i.listingId ?? q.listingId;
      const sameMarketItem = (row: Row) =>
        row.marketKey
          ? row.marketKey === q.appId + "/" + q.marketHashName
          : row.name === q.name;
      if (!listingId) {
        const data = await this.transport.call("listings", { page: 1 });
        if (data.steamId !== q.steamId) throw new Error("Account changed");
        const candidates = data.rows.filter(
          (r) =>
            sameMarketItem(r) &&
            r.currency === q.currency &&
            r.buyerPaysCents === q.buyerPaysCents &&
            r.sellerReceivesCents === q.sellerReceivesCents,
        );
        i.message =
          "No returned listing ID. " +
          candidates.length +
          " matching listing(s) on page 1. Identity unverified; never retry automatically.";
        continue;
      }
      const row = await this.listing(q.steamId, listingId);
      if (
        q.action === "cancel"
          ? !row && i.status === "accepted"
          : row?.buyerPaysCents === q.buyerPaysCents &&
            row.sellerReceivesCents === q.sellerReceivesCents &&
            row.currency === q.currency &&
            sameMarketItem(row)
      ) {
        i.status = "verified";
        i.message = "Checked against current listings";
      }
    }
    const final = p.items.every((i) => i.status === "verified")
      ? "verified"
      : p.status;
    if (p.status !== "checking") this.store.transition(p, p.status, final);
    return p;
  }
}
