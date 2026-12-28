import type {
  MarketCalls,
  MarketTransport,
  Quote,
  Target,
  InventoryResponse,
} from "./types";
import type { Identity } from "./login";
import { RateLimit, id, label, integer } from "./validation";
import { sessionIdFromCookie } from "./cookie";
import {
  obj,
  parsePage,
  parseListing,
  parseHistory,
  parseBook,
  onlineQuote,
  resultOf,
} from "./market";

const origin = "https://steamcommunity.com";
const actions = "/market/actions";
type Result<K extends keyof MarketCalls> = MarketCalls[K][1];

export class LoginRequired extends Error {}
export class DirectMarket implements MarketTransport {
  #session?: Identity;
  #pool?: Bun.FetchSession;
  #verified = false;
  #mode: "bun-qr" | "bun-session" | "anonymous" = "anonymous";
  get mode() {
    return this.#mode;
  }
  #blockedUntil = 0;
  constructor(private readonly http: typeof fetch = fetch) {}
  get connected() {
    return this.#verified && !!this.#session;
  }
  logout() {
    this.#pool?.close();
    this.#pool = undefined;
    this.#mode = "anonymous";
    this.#verified = false;
    this.#session = undefined;
  }
  private auth() {
    if (!this.#session)
      throw Error(
        "Steam login required. Start steam_login_start or attach a community session.",
      );
    return this.#session;
  }
  async signIn(identity: Identity, mode: "bun-qr" | "bun-session" = "bun-qr") {
    if (!sessionIdFromCookie(identity.cookie))
      throw Error("Missing community session");
    this.logout();
    // Give each login its own connections, including the verification request.
    this.#pool = new Bun.FetchSession();
    this.#session = identity;
    try {
      await this.verify();
      if (this.#session !== identity) throw Error("Session changed");
      this.#mode = mode;
      this.#verified = true;
    } catch (e) {
      if (this.#session === identity) this.logout();
      throw e;
    }
  }
  private async request(
    path: string,
    body?: URLSearchParams | string,
    session = this.#session,
  ) {
    const write = body !== undefined;
    const url = new URL(path, origin);
    if (url.origin !== origin || !path.startsWith("/"))
      throw Error("Unexpected Steam host");
    const headers = new Headers({
      accept: "application/json, text/html",
      referer: origin + "/market/",
    });
    if (session) headers.set("cookie", session.cookie);
    if (url.searchParams.has("q"))
      headers.set("x-valve-request-type", "queryAction");
    if (write) {
      if (!session || !path.startsWith("/market/"))
        throw Error("Authenticated market action required");
      headers.set("origin", origin);
      if (typeof body === "string") {
        headers.set("content-type", "application/json; charset=utf-8");
        headers.set("x-valve-request-type", "mutationAction");
      }
    }
    for (let attempt = 0; ; attempt++) {
      if (this.#session !== session) throw Error("Session changed");
      if (Date.now() < this.#blockedUntil)
        throw Error(
          "Steam HTTP 429, retry in " +
            Math.ceil((this.#blockedUntil - Date.now()) / 1000) +
            "s",
        );
      let r: Response;
      try {
        r = await this.http(url.href, {
          session: this.#pool,
          method: write ? "POST" : "GET",
          redirect: "manual",
          headers,
          body,
          signal: AbortSignal.timeout(15000),
        });
      } catch {
        if (write || attempt >= 1) throw Error("Steam transport failure");
        await Bun.sleep(500);
        continue;
      }
      if (this.#session !== session) throw Error("Session changed");
      if (r.status === 429) {
        const val = r.headers.get("retry-after") ?? "";
        const now = Date.now(),
          until = /^\d+$/.test(val)
            ? now + Number(val) * 1000
            : Date.parse(val);
        this.#blockedUntil =
          Number.isFinite(until) && until > now ? until : now + 60000;
        throw new RateLimit(this.#blockedUntil);
      }
      if (
        (r.status >= 300 &&
          r.status < 400 &&
          /^https:\/\/login\.steampowered\.com\/jwt\/refresh(?:[?/]|$)/i.test(
            r.headers.get("location") ?? "",
          )) ||
        r.status === 401 ||
        r.status === 403 ||
        /\/login(?:[/?]|$)/i.test(r.headers.get("location") ?? "")
      ) {
        if (session) this.logout();
        throw new LoginRequired(
          "Steam authentication rejected; login required",
        );
      }
      if (!write && r.status >= 500 && attempt === 0) {
        await Bun.sleep(500);
        continue;
      }
      if (!r.ok) throw Error("Steam HTTP " + r.status);
      return r;
    }
  }
  private async json(path: string, body?: URLSearchParams | string) {
    const initial = this.#session;
    const response = await this.request(path, body);
    if (!response.headers.get("content-type")?.includes("json"))
      throw Error("Unexpected Steam response; verify login");
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw Error("Invalid Steam JSON");
    }
    if (initial !== this.#session) throw Error("Steam session changed");
    return obj(data);
  }
  private async query(name: string, params: unknown[] = [], path = actions) {
    const query = new URLSearchParams({ q: name, qp: JSON.stringify(params) });
    const envelope = await this.json(path + "?" + query);
    return envelope.data;
  }
  private async verify() {
    const s = this.auth();
    const html = await (await this.request("/market/?l=english")).text();
    let account: string | undefined;
    try {
      const block = html.match(
        /<script\b[^>]*\bid=["']valve-ssr-data["'][^>]*>(.*?)<\/script>/s,
      )?.[1];
      const first = block ? JSON.parse(block).loaderData[0] : null;
      account =
        (typeof first === "string" ? JSON.parse(first) : first)?.steamid ??
        html.match(/\bg_steamID\s*=\s*["'](\d+)["']/)?.[1];
    } catch {
      throw Error("Steam account data unavailable");
    }
    if (this.#session !== s) throw Error("Session changed");
    if (!account || account !== s.steamId) {
      this.logout();
      if (!account) throw new LoginRequired("Steam login required");
      throw Error("Steam account mismatch or expired login");
    }
    return { steamId: account };
  }
  private async preview(q: Target) {
    const session = this.auth();
    if (
      session.steamId !== q.steamId ||
      q.currency !== "CNY" ||
      q.quantity !== 1
    )
      throw Error("Account or currency mismatch");
    if (q.action === "cancel") {
      return {
        buyerPaysCents: integer(
          q.previousBuyerPaysCents,
          "previous buyer price",
        ),
        sellerReceivesCents: integer(
          q.previousSellerReceivesCents,
          "previous net",
        ),
      };
    }
    const wallet = await this.query("QueryUserBillingInfo");
    const fees = await this.query("QueryFeeStructure", [q.appId, 23]);
    if (session !== this.#session) throw Error("Session changed");
    return onlineQuote(q, wallet, fees);
  }
  private async execute(q: Quote) {
    const session = this.auth();
    if (
      session.steamId !== q.steamId ||
      q.currency !== "CNY" ||
      q.quantity !== 1
    )
      throw Error("Account or currency mismatch");
    if (q.action === "sell") {
      const body = new URLSearchParams({
        sessionid: sessionIdFromCookie(session.cookie)!,
        appid: String(integer(q.appId, "appId")),
        contextid: id(q.contextId, "contextId"),
        assetid: id(q.assetId, "assetId"),
        amount: "1",
        price: String(integer(q.sellerReceivesCents, "seller net")),
      });
      return resultOf(q.action, await this.json("/market/sellitem/", body));
    }
    const listing = id(q.listingId, "listingId");
    if (q.action === "update" && q.currencyId !== 2023 && q.currencyId !== 23)
      throw Error("Unverified listing currency");
    const mutation =
      q.action === "cancel"
        ? { m: "CancelSellListing", mp: [listing] }
        : {
            m: "UpdateSellListingPrice",
            mp: [
              listing,
              integer(q.sellerReceivesCents, "seller net"),
              q.currencyId,
            ],
          };
    const response = await this.json(actions, JSON.stringify(mutation));
    return resultOf(q.action, response.data);
  }
  async call<K extends keyof MarketCalls>(
    method: K,
    params: MarketCalls[K][0],
  ): Promise<Result<K>> {
    const result = await this.dispatch(method, params);
    return result as Result<K>;
  }
  private async dispatch(
    method: keyof MarketCalls,
    params: MarketCalls[keyof MarketCalls][0],
  ): Promise<unknown> {
    const startSession = this.#session;
    if (!this.connected && method !== "book")
      throw Error("Steam login required");
    switch (method) {
      case "account":
        return this.verify();
      case "inventory": {
        const a = params as MarketCalls["inventory"][0];
        const path =
          "/inventory/" +
          id(a.steamId, "steamId") +
          "/" +
          integer(a.appId, "appId") +
          "/" +
          id(a.contextId, "contextId") +
          "?l=english&count=2000&start_assetid=" +
          (a.start === "0" ? "0" : id(a.start, "start"));
        return (await this.json(path)) as InventoryResponse;
      }
      case "listings":
      case "history": {
        const { steamId } = this.auth();
        const page = integer((params as { page: number }).page, "page", 10000);
        const offset = (page - 1) * 50;
        const result =
          method === "history"
            ? await this.query("QueryMyHistory", [offset, 50])
            : await this.query("QueryMyListings", [
                offset,
                50,
                { category: "active", bGetAllData: true },
              ]);
        if (startSession !== this.#session) throw Error("Session changed");
        return parsePage(
          result,
          steamId,
          page,
          method === "history" ? parseHistory : parseListing,
        );
      }
      case "preview":
        return this.preview(params as Target);
      case "execute":
        return this.execute(params as Quote);
      case "market_key":
      case "book":
      case "prices": {
        const p = params as MarketCalls["book"][0];
        const app = integer(p.appId, "appId"),
          name = label(p.marketHashName);
        if (method === "market_key")
          return { marketKey: app + "/" + name, steamId: this.auth().steamId };
        if (method === "book")
          return parseBook(
            await this.query("Load", [app, name], "/market/orderbook"),
            app,
            name,
          );
        this.auth();
        const query = new URLSearchParams({
          appid: String(app),
          market_hash_name: name,
        });
        const data = await this.json("/market/pricehistory/?" + query);
        return {
          success: data.success,
          prices: data.prices,
          currency: "wallet",
        };
      }
    }
  }
}
