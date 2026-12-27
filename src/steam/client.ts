import type {
  MarketTransport,
  InventoryResponse,
  SteamInventoryItem,
  SteamPrice,
} from "./types";

import { id, integer, label, errorText } from "./validation";
const community = "https://steamcommunity.com";

export type SteamClientOptions = {
  cookie?: string;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  transport?: MarketTransport;
};

export class SteamClient {
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  readonly transport?: MarketTransport;
  private readonly cookie?: string;
  constructor(options: SteamClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrl = options.baseUrl ?? community;
    this.cookie = options.cookie;
    this.transport = options.transport;
  }
  private headers(extra: HeadersInit = {}) {
    return {
      accept: "application/json",
      ...(this.cookie ? { cookie: this.cookie } : {}),
      ...extra,
    };
  }
  private priceQueue = Promise.resolve();
  private nextPriceAt = 0;
  private prices = new Map<string, { expires: number; price: SteamPrice }>();
  private async request(url: string, init: Pick<RequestInit, "headers"> = {}) {
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          redirect: "error",
          signal: AbortSignal.timeout(15000),
          ...init,
        });
      } catch (error) {
        if (attempt >= 2) throw error;
        await Bun.sleep(500 * 2 ** attempt);
        continue;
      }
      if (response.status === 429) {
        const value = response.headers.get("retry-after")?.trim() ?? "";
        const now = Date.now();
        const until = /^\d+$/.test(value)
          ? now + Number(value) * 1000
          : Date.parse(value);
        const retryAt =
          Number.isFinite(until) && until > now ? until : now + 60000;
        if (url.includes("/market/priceoverview/")) this.nextPriceAt = retryAt;
        throw new Error(
          "Steam HTTP 429, retry in " + Math.ceil((retryAt - now) / 1000) + "s",
        );
      }
      if (response.status < 500 || attempt >= 2) return response;
      await Bun.sleep(500 * 2 ** attempt);
    }
  }
  async getInventory(
    steamId: string,
    appId: number,
    contextId = "2",
  ): Promise<SteamInventoryItem[]> {
    id(steamId, "steamId");
    integer(appId, "appId");
    id(contextId, "contextId");
    const all: SteamInventoryItem[] = [];
    const seen = new Set<string>(),
      cursors = new Set<string>();
    let start = "0";
    const transport = this.transport?.connected ? this.transport : undefined;
    for (;;) {
      if (cursors.has(start)) throw new Error("Inventory page loop");
      cursors.add(start);
      let data: InventoryResponse;
      if (transport) {
        data = await transport.call("inventory", {
          steamId,
          appId,
          contextId,
          start,
        });
      } else {
        const url =
          this.baseUrl +
          "/inventory/" +
          steamId +
          "/" +
          appId +
          "/" +
          contextId +
          "?l=english&count=2000&start_assetid=" +
          start;
        const response = await this.request(url, { headers: this.headers() });
        if (!response.ok) throw new Error("Inventory HTTP " + response.status);
        data = (await response.json()) as InventoryResponse;
      }
      if (
        !data.success ||
        (!Array.isArray(data.assets) && data.total_inventory_count !== 0)
      )
        throw new Error("Steam inventory is private or unavailable");
      const desc = new Map(
        (data.descriptions ?? []).map((d) => [
          d.classid + ":" + d.instanceid,
          d,
        ]),
      );
      for (const a of data.assets ?? []) {
        const assetid = id(a.assetid, "assetId");
        if (
          seen.has(assetid) ||
          Number(a.appid) !== appId ||
          String(a.contextid) !== contextId
        )
          throw new Error("Inventory changed during pagination");
        seen.add(assetid);
        const d = desc.get(a.classid + ":" + a.instanceid);
        all.push({
          assetid,
          appid: appId,
          contextid: contextId,
          classid: a.classid,
          instanceid: a.instanceid,
          amount: a.amount,
          name: String(d?.name ?? ""),
          market_hash_name: d?.market_hash_name as string | undefined,
          marketable: Number(d?.marketable ?? 0),
          tradable: Number(d?.tradable ?? 0),
          type: d?.type as string | undefined,
          icon_url: d?.icon_url as string | undefined,
          market_fee: d?.market_fee as string | undefined,
        });
      }
      if (!data.more_items) return all;
      start = id(data.last_assetid, "last_assetid");
    }
  }
  async getPrice(
    appId: number,
    marketHashName: string,
    currency = 23,
  ): Promise<SteamPrice> {
    integer(appId, "appId");
    label(marketHashName);
    integer(currency, "currency");
    const params = new URLSearchParams({
      appid: String(appId),
      market_hash_name: marketHashName,
      currency: String(currency),
    });
    const url = this.baseUrl + "/market/priceoverview/?" + params;
    const job = this.priceQueue.then(async () => {
      const cached = this.prices.get(url);
      if (cached && cached.expires > Date.now()) return cached.price;
      const delay = this.nextPriceAt - Date.now();
      if (delay > 1000)
        throw new Error(
          "Steam HTTP 429, retry in " + Math.ceil(delay / 1000) + "s",
        );
      if (delay > 0) await Bun.sleep(delay);
      this.nextPriceAt = Date.now() + 1000;
      // Steam returns 429 to priceoverview when Bun's default
      // "gzip, deflate, br, zstd" Accept-Encoding is sent. Keep it explicit.
      const response = await this.request(url, {
        headers: this.headers({ "accept-encoding": "identity" }),
      });
      if (!response.ok)
        throw new Error("Steam price request failed: " + response.status);
      const raw = (await response.json()) as SteamPrice;
      const price: SteamPrice = {
        success: raw.success === true,
        lowest_price: raw.lowest_price,
        median_price: raw.median_price,
        volume: raw.volume,
      };
      for (const [key, entry] of this.prices)
        if (entry.expires <= Date.now()) this.prices.delete(key);
      if (price.success)
        this.prices.set(url, { price, expires: Date.now() + 60000 });
      return price;
    });
    this.priceQueue = job.then(
      () => {},
      () => {},
    );
    return job;
  }
  async getOrderBook(itemNameId: string, currency = 23) {
    const params = new URLSearchParams({
      country: "CN",
      language: "english",
      currency: String(currency),
      item_nameid: itemNameId,
    });
    const response = await this.request(
      `${this.baseUrl}/market/itemordershistogram?${params}`,
      { headers: this.headers() },
    );
    if (!response.ok)
      throw new Error(`Steam order book request failed: ${response.status}`);
    return await response.json();
  }
  async priceHistory(appId: number, marketHashName: string) {
    integer(appId, "appId");
    label(marketHashName);
    const transport = this.transport?.connected ? this.transport : undefined;
    if (!transport && !this.cookie)
      throw new Error("Connect Steam for price history");
    const query = new URLSearchParams({
      appid: String(appId),
      market_hash_name: marketHashName,
    });
    const data = transport
      ? await transport.call("prices", { appId, marketHashName })
      : await this.readJson("/market/pricehistory/?" + query);
    if (!data.success || !Array.isArray(data.prices))
      throw new Error("Price history unavailable");
    const points = data.prices.map((p: unknown[]) => {
      const median = Number(p[1]),
        volume = Number(String(p[2]).replaceAll(",", ""));
      if (
        !Number.isFinite(median) ||
        !Number.isSafeInteger(volume) ||
        volume < 0
      )
        throw new Error("Invalid price series");
      return { time: String(p[0]), median, volume };
    });
    const first = points.at(0)?.median,
      last = points.at(-1)?.median;
    return {
      currency: data.currency ?? "wallet",
      points,
      totalVolume: points.reduce((n, v) => n + v.volume, 0),
      changePercent:
        points.length > 1 && first && last !== undefined
          ? Math.round((last / first - 1) * 10000) / 100
          : null,
    };
  }
  async overview(appId: number, marketHashName: string, currency = 23) {
    integer(appId, "appId");
    label(marketHashName);
    const result: Record<string, unknown> = {
      appId,
      marketHashName,
      observedAt: new Date().toISOString(),
    };
    try {
      const price = await this.getPrice(appId, marketHashName, currency);
      if (!price.success) throw new Error("Steam price unavailable");
      result.price = { ...price, currency };
    } catch (e) {
      result.priceError = errorText(e);
    }
    if (this.transport && currency === 23) {
      try {
        const book = await this.transport.call("book", {
          appId,
          marketHashName,
        });
        result.book = book;
        if (book.currencyId !== currency)
          result.currencyWarning =
            "Order book currency is " +
            book.currency +
            " (Steam " +
            book.currencyId +
            "), not the requested currency";
      } catch (e) {
        result.bookError = errorText(e);
      }
    }
    if (!result.price && !result.book)
      throw new Error(
        [result.priceError, result.bookError].filter(Boolean).join("; "),
      );
    return result;
  }
  private async readJson(path: string) {
    if (!this.cookie)
      throw new Error("Start steam_login_start or attach a community session");
    const res = await this.request(this.baseUrl + path, {
      headers: this.headers(),
    });
    if (!res.ok || !res.headers.get("content-type")?.includes("json"))
      throw new Error("Steam session or endpoint unavailable: " + res.status);
    const data = (await res.json()) as Record<string, unknown>;
    if (!data.success) throw new Error("Steam rejected the request");
    return data;
  }
  async getMyListings(page = 1) {
    integer(page, "page", 10000);
    if (this.transport?.connected)
      return this.transport.call("listings", { page });
    const data = await this.readJson(
      "/market/mylistings/?norender=1&start=" + (page - 1) * 100 + "&count=100",
    );
    if (!Array.isArray(data.listings))
      throw new Error("Steam listings unavailable");
    return {
      page,
      rows: data.listings,
      hasNext: page * 100 < Number(data.total_count),
    };
  }
}
