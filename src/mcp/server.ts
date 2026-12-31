import { summarize } from "../domain/market-analysis";
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { App } from "../app";
import type { Auth } from "../auth/users";
import { fetchTradeOffers, fetchWalletBalance } from "../steam/account";
import { PublicSteamClient } from "../steam/public-client";
import { fetchAccountHistory } from "../steam/store";
import { fetchOwnedGames, fetchWishlist } from "../steam/library";
import {
  addPackageToCart,
  fetchAppPackageId,
  fetchCart,
  STEAM_CHECKOUT_URL,
} from "../steam/cart";
import { sessionIdFromCookie } from "../steam/cookie";
import { findDealsForMe } from "../domain/deals";
import {
  buildPortfolio,
  type PortfolioInventoryItem,
} from "../domain/portfolio";
import { completeSessionId, parseCommunitySession } from "../steam/cookie";
import { estimate } from "../steam/fees";
import { filterItems, id, integer, label } from "../steam/validation";

type Args = Record<string, unknown>;

const decimal = z.string().regex(/^\d{1,20}$/, "positive decimal string");
const account = {
  steamId: decimal
    .optional()
    .describe("Steam account id; defaults to the signed-in account"),
  appId: z.number().int().min(1).optional().describe("Default 730 (CS2)"),
  contextId: decimal.optional().describe('Default "2"'),
};
const item = {
  assetId: decimal.optional().describe("One inventory asset id"),
  marketHashName: z
    .string()
    .min(1)
    .max(512)
    .optional()
    .describe("Exact Steam market hash name"),
};
const filter = z.object({
  ...account,
  ...item,
  search: z.string().min(1).max(512).optional(),
});
const game = {
  appId: assertOptionalNumber("appId", "Default 730 (CS2)"),
  contextId: decimal.optional().describe('Default "2"'),
};
function assertOptionalNumber(name: string, description: string) {
  return z.number().int().min(1).optional().describe(description);
}
const price = {
  buyerPaysCents: z
    .number()
    .int()
    .min(1)
    .describe("Exact buyer total per unit in CNY fen"),
};
const plan = z.object({ planId: z.string().min(1).max(200) });
const target = z.object({ ...game, listingId: decimal });

function text(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

function appId(a: Args) {
  return integer(a.appId ?? 730, "appId");
}
function contextId(a: Args) {
  return id(a.contextId ?? "2", "contextId");
}
function currency(a: Args) {
  return integer(a.currency ?? 23, "currency");
}
function page(a: Args) {
  return integer(a.page ?? 1, "page", 10000);
}

export function buildServer(app: App, auth: Auth): McpServer {
  const server = new McpServer({
    name: app.config.name,
    version: app.config.version,
  });
  const userId = auth.user.id;
  type PurchasePlan = {
    app_id: number;
    package_id: number;
    name: string;
    expected_cents: number;
    expires_at: number;
  };
  const savePurchasePlan = (id: string, plan: PurchasePlan) =>
    app.db.run(
      "INSERT INTO purchase_plans(id,user_id,app_id,package_id,name,expected_cents,expires_at) VALUES(?,?,?,?,?,?,?)",
      [
        id,
        userId,
        plan.app_id,
        plan.package_id,
        plan.name,
        plan.expected_cents,
        plan.expires_at,
      ],
    );
  const loadPurchasePlan = (id: string) =>
    app.db
      .query(
        "SELECT app_id,package_id,name,expected_cents,expires_at FROM purchase_plans WHERE id=? AND user_id=?",
      )
      .get(id, userId) as PurchasePlan | undefined;
  const deletePurchasePlan = (id: string) =>
    app.db.run("DELETE FROM purchase_plans WHERE id=? AND user_id=?", [
      id,
      userId,
    ]);
  const requireSession = async () => {
    await app.sessions.ensure(userId);
    return app.sessions.require(userId);
  };
  const assertTrade = () => {
    if (!auth.scopes.has("trade"))
      throw new Error("This token does not have trade scope");
  };
  const inventory = async (a: Args) => {
    const session = await requireSession();
    const steamId =
      a.steamId == null ? session.steamId : id(a.steamId, "steamId");
    return session.client.getInventory(steamId, appId(a), contextId(a));
  };
  const resolveMarketName = async (a: Args) => {
    if (a.marketHashName != null) return label(a.marketHashName);
    if (a.assetId == null)
      throw new Error("Specify an exact marketHashName or assetId");
    const found = filterItems(await inventory(a), { assetId: a.assetId })[0];
    if (!found?.market_hash_name) throw new Error("No matching market item");
    return found.market_hash_name;
  };
  const readAnnotations = { readOnlyHint: true, openWorldHint: true };
  const writeAnnotations = {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  };
  const sessionAnnotations = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  };

  server.registerTool(
    "steam_session_status",
    {
      title: "Steam session status",
      description:
        "Show the authenticated user, the linked Steam account, whether a verified Steam session is attached, and QR-login state.",
      inputSchema: z.object({}),
    },
    async () => {
      await app.sessions.ensure(userId);
      const status = app.sessions.status(userId);
      return text({
        user: { id: auth.user.id, name: auth.user.name },
        linkedSteamId: auth.user.steamId ?? null,
        session: status,
        login: app.logins.status(userId),
        scopes: [...auth.scopes],
      });
    },
  );

  server.registerTool(
    "steam_login_start",
    {
      title: "Start Steam QR login",
      description:
        "Start a new Steam Mobile QR login for this user. Display the returned QR image to the user, then poll steam_login_status. Starting again cancels the previous attempt.",
      inputSchema: z.object({}),
      annotations: sessionAnnotations,
    },
    async () => {
      const { qrUrl, png, expiresAt } = await app.logins.start(userId);
      return {
        content: [
          {
            type: "image" as const,
            data: png.toString("base64"),
            mimeType: "image/png",
          },
          {
            type: "text" as const,
            text: JSON.stringify({
              status: "pending",
              qrUrl,
              expiresAt,
              instruction:
                "Scan with Steam Mobile and confirm the login, then call steam_login_status.",
            }),
          },
        ],
      };
    },
  );

  server.registerTool(
    "steam_login_status",
    {
      title: "Steam QR login status",
      description: "Read the current QR-login state for this user.",
      inputSchema: z.object({}),
    },
    async () =>
      text({
        login: app.logins.status(userId),
        session: app.sessions.status(userId),
      }),
  );

  server.registerTool(
    "steam_login_cancel",
    {
      title: "Cancel QR login",
      description:
        "Cancel a pending QR login attempt without affecting an already attached session.",
      inputSchema: z.object({}),
      annotations: sessionAnnotations,
    },
    async () => {
      app.logins.cancel(userId);
      return text({ login: app.logins.status(userId) });
    },
  );

  server.registerTool(
    "steam_attach_session",
    {
      title: "Attach Steam community session",
      description:
        "Attach a Steam Community session from a local browser context. Pass only Steam Community cookies containing steamLoginSecure (sessionid is optional; Steam can issue one). Credentials are never returned or logged.",
      inputSchema: z.object({ cookie: z.string().min(1).max(32768) }),
      annotations: sessionAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const parsed = parseCommunitySession(String(a.cookie));
      const completed = await completeSessionId(parsed);
      const session = await app.sessions.attach(
        userId,
        completed,
        "bun-session",
      );
      return text({
        steamId: session.steamId,
        mode: session.mode,
        verified: session.market.connected,
      });
    },
  );

  server.registerTool(
    "steam_logout",
    {
      title: "Log out Steam session",
      description:
        "Detach the current Steam session for this user and expire unexecuted plans.",
      inputSchema: z.object({}),
      annotations: sessionAnnotations,
    },
    async () => {
      app.sessions.logout(userId);
      app.logins.reset(userId);
      return text({ loggedOut: true });
    },
  );

  server.registerTool(
    "steam_inventory",
    {
      title: "Steam inventory",
      description:
        "List inventory assets with unique ids and marketability. Defaults to the signed-in account and CS2.",
      inputSchema: filter,
      annotations: readAnnotations,
    },
    async (raw) => text(filterItems(await inventory(raw as Args), raw as Args)),
  );

  server.registerTool(
    "steam_owned_games",
    {
      title: "Steam owned games",
      description:
        "List games owned by the signed-in Steam account with playtime, cached 10m unless fresh=true.",
      inputSchema: z.object({
        search: z.string().min(1).max(512).optional(),
        fresh: z.boolean().optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const session = await requireSession();
      const cookie = app.sessions.internalCookie(userId);
      const res = await app.cache.getOrFetch(
        `owned_games:${userId}:${session.steamId}`,
        10 * 60_000,
        () => fetchOwnedGames(cookie, session.steamId),
        { fresh: a.fresh === true },
      );
      const search =
        typeof a.search === "string" ? a.search.trim().toLowerCase() : "";
      const rows = search
        ? res.value.filter((g) => g.name.toLowerCase().includes(search))
        : res.value;
      return text({
        rows,
        total: rows.length,
        cached: res.cached,
        cachedAt: res.cachedAt,
        source: "profile_games_page",
      });
    },
  );

  server.registerTool(
    "steam_wishlist",
    {
      title: "Steam wishlist",
      description:
        "List games on the signed-in account's wishlist, cached 10m unless fresh=true.",
      inputSchema: z.object({
        search: z.string().min(1).max(512).optional(),
        fresh: z.boolean().optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const session = await requireSession();
      const cookie = app.sessions.internalCookie(userId);
      const res = await app.cache.getOrFetch(
        `wishlist:${userId}:${session.steamId}`,
        10 * 60_000,
        () => fetchWishlist(cookie, session.steamId),
        { fresh: a.fresh === true },
      );
      const search =
        typeof a.search === "string" ? a.search.trim().toLowerCase() : "";
      const rows = search
        ? res.value.filter((g) => g.name.toLowerCase().includes(search))
        : res.value;
      return text({
        rows,
        total: rows.length,
        cached: res.cached,
        cachedAt: res.cachedAt,
        source: "profile_wishlist_page",
      });
    },
  );

  server.registerTool(
    "steam_deals_for_me",
    {
      title: "Personalized Steam deals",
      description:
        "Find discounted games not already owned, optionally filtered by Simplified Chinese, full controller support and price.",
      inputSchema: z.object({
        search: z.string().min(1).max(512).optional(),
        category: z.enum(["specials", "top_sellers"]).optional(),
        minDiscount: z.number().int().min(1).max(100).optional(),
        maxPriceCents: z.number().int().min(1).optional(),
        simplifiedChineseOnly: z.boolean().optional(),
        fullControllerOnly: z.boolean().optional(),
        limit: z.number().int().min(1).max(20).optional(),
        fresh: z.boolean().optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const session = await requireSession();
      const cookie = app.sessions.internalCookie(userId);
      const pub = new PublicSteamClient();
      const fresh = a.fresh === true;
      const ownedRes = await app.cache.getOrFetch(
        `owned_games:${userId}:${session.steamId}`,
        10 * 60_000,
        () => fetchOwnedGames(cookie, session.steamId),
        { fresh },
      );
      const wishlistRes = await app.cache.getOrFetch(
        `wishlist:${userId}:${session.steamId}`,
        10 * 60_000,
        () => fetchWishlist(cookie, session.steamId),
        { fresh },
      );
      const cat = a.category === "top_sellers" ? "top_sellers" : "specials";
      const search = typeof a.search === "string" ? a.search.trim() : "";
      const result = await findDealsForMe(
        {
          minDiscount:
            typeof a.minDiscount === "number" ? a.minDiscount : undefined,
          maxPriceCents:
            typeof a.maxPriceCents === "number" ? a.maxPriceCents : undefined,
          simplifiedChineseOnly: a.simplifiedChineseOnly !== false,
          fullControllerOnly: a.fullControllerOnly !== false,
          limit: typeof a.limit === "number" ? a.limit : undefined,
        },
        {
          getOwned: async () => ownedRes.value,
          getWishlist: async () => wishlistRes.value,
          getCandidates: async () =>
            search
              ? (
                  await app.cache.getOrFetch(
                    `store_search:${search.toLowerCase()}`,
                    10 * 60_000,
                    () => pub.searchGames(search, { cc: "CN", limit: 15 }),
                    { fresh },
                  )
                ).value.map((g) => ({
                  appId: g.id,
                  name: g.name,
                  onWishlist: wishlistRes.value.some((w) => w.appId === g.id),
                }))
              : (
                  await app.cache.getOrFetch(
                    `featured:${cat}`,
                    10 * 60_000,
                    () => pub.getFeatured({ cc: "CN", category: cat }),
                    { fresh },
                  )
                ).value.map((g) => ({
                  appId: g.id,
                  name: g.name,
                  onWishlist: wishlistRes.value.some((w) => w.appId === g.id),
                })),
          getDetails: (appId) =>
            app.cache
              .getOrFetch(
                `game_details:${appId}`,
                10 * 60_000,
                () => pub.getGameDetails(appId, { cc: "CN" }),
                { fresh },
              )
              .then((r) => r.value),
        },
      );
      return text({
        ...result,
        source: search ? "store_search" : `featured_${cat}`,
      });
    },
  );

  server.registerTool(
    "steam_portfolio",
    {
      title: "Steam portfolio and reprice suggestions",
      description:
        "Read-only summary of inventory, active listings, recent sales and listing prices relative to current best ask, with suggested repricing.",
      inputSchema: z.object({ fresh: z.boolean().optional() }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const session = await requireSession();
      const inv = await inventory({});
      const listingRows: Array<{
        listingId: string;
        marketKey: string;
        name: string;
        buyerPaysCents: number;
        sellerReceivesCents: number;
        quantity?: number;
      }> = [];
      for (let page = 1; page <= 10; page++) {
        const res = await session.client.getMyListings(page);
        for (const r of res.rows) {
          if (typeof r.buyerPaysCents === "number" && r.marketKey) {
            listingRows.push({
              listingId: r.listingId,
              marketKey: r.marketKey,
              name: r.name,
              buyerPaysCents: r.buyerPaysCents,
              sellerReceivesCents: r.sellerReceivesCents ?? 0,
              quantity: r.quantity,
            });
          }
        }
        if (!res.hasNext) break;
      }
      const history = (await session.market.call("history", {
        page: 1,
      })) as {
        rows?: Array<{
          marketKey?: string;
          name?: string;
          event: string;
          amountCents?: number;
          date?: string;
        }>;
      };
      const keys = [...new Set(listingRows.map((r) => r.marketKey))].slice(
        0,
        10,
      );
      const quotes: Record<
        string,
        { lowestAskCents?: number; highestBidCents?: number }
      > = {};
      await Promise.all(
        keys.map(async (key) => {
          const name = key.slice(key.indexOf("/") + 1);
          try {
            const q = await app.market.query({
              appId: 730,
              marketHashName: name,
              currency: 23,
              session,
              fresh: a.fresh === true,
            });
            const asks = q.book?.asks as Array<[number, number]> | undefined;
            const bids = q.book?.bids as Array<[number, number]> | undefined;
            quotes[key] = {
              lowestAskCents: asks?.[0]?.[0],
              highestBidCents: bids?.[0]?.[0],
            };
          } catch {
            // Missing quote leaves the position unknown for that listing.
          }
        }),
      );
      return text({
        ...buildPortfolio({
          inventory: inv as unknown as PortfolioInventoryItem[],
          listings: listingRows,
          sales: history.rows ?? [],
          quotes,
        }),
      });
    },
  );

  server.registerTool(
    "steam_cart",
    {
      title: "Steam shopping cart",
      description:
        "Read the signed-in account's Steam shopping cart with CNY subtotal and checkout URL.",
      inputSchema: z.object({}),
      annotations: readAnnotations,
    },
    async () => {
      await requireSession();
      const cookie = app.sessions.internalStoreCookie(userId);
      return text(await fetchCart(cookie));
    },
  );

  server.registerTool(
    "steam_prepare_purchase",
    {
      title: "Prepare Steam game purchase",
      description:
        "Read-only purchase preview with exact CNY price check, wallet balance, ownership check and a 5-minute plan id. Does not add to cart or charge anything.",
      inputSchema: z.object({
        appId: z.number().int().min(1),
        expectedCents: z.number().int().min(1),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const session = await requireSession();
      const cookie = app.sessions.internalCookie(userId);
      const storeCookie = app.sessions.internalStoreCookie(userId);
      const appId = integer(a.appId, "appId");
      const expectedCents = integer(a.expectedCents, "expectedCents");
      const pub = new PublicSteamClient();
      const details = await pub.getGameDetails(appId, { cc: "CN" });
      if (details.finalCents !== expectedCents) {
        throw new Error(
          `Price changed for app ${appId}: expected ${expectedCents}, now ${details.finalCents}`,
        );
      }
      const [packageId, owned, wallet] = await Promise.all([
        fetchAppPackageId(appId, storeCookie),
        app.cache.getOrFetch(
          `owned_games:${userId}:${session.steamId}`,
          10 * 60_000,
          () => fetchOwnedGames(cookie, session.steamId),
        ),
        app.cache.getOrFetch(`wallet_balance:${userId}`, 60_000, () =>
          fetchWalletBalance(cookie),
        ),
      ]);
      const alreadyOwned = owned.value.some((g) => g.appId === appId);
      const planId = crypto.randomUUID();
      savePurchasePlan(planId, {
        app_id: appId,
        package_id: packageId ?? 0,
        name: details.name,
        expected_cents: expectedCents,
        expires_at: Date.now() + 5 * 60_000,
      });
      return text({
        planId,
        appId,
        packageId: packageId ?? null,
        name: details.name,
        finalCents: details.finalCents,
        priceFormatted: details.priceFormatted,
        discountPercent: details.discountPercent ?? 0,
        simplifiedChinese: details.simplifiedChinese,
        controllerSupport: details.controllerSupport,
        alreadyOwned,
        walletBalanceCents: wallet.value.balanceCents,
        walletEnough: wallet.value.balanceCents >= expectedCents,
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        checkoutUrl: STEAM_CHECKOUT_URL,
        status: "preview_only",
      });
    },
  );

  server.registerTool(
    "steam_execute_purchase",
    {
      title: "Add prepared game to Steam cart",
      description:
        "Two-phase purchase step: re-checks price and adds the prepared package to the Steam cart. Final payment must be completed in the browser at checkoutUrl; requires trade scope and confirm=true.",
      inputSchema: z.object({
        planId: z.string().min(1).max(200),
        confirm: z.literal(true),
      }),
      annotations: writeAnnotations,
    },
    async (raw) => {
      assertTrade();
      const a = raw as Args;
      const planId = String(a.planId);
      const plan = loadPurchasePlan(planId);
      if (!plan) throw new Error("Unknown or expired purchase plan");
      if (plan.expires_at <= Date.now()) {
        deletePurchasePlan(planId);
        throw new Error("Purchase plan expired");
      }
      if (!plan.package_id) throw new Error("Steam package id unavailable");
      await requireSession();
      const cookie = app.sessions.internalStoreCookie(userId);
      const sessionId = sessionIdFromCookie(cookie);
      if (!sessionId) throw new Error("Missing store session id");
      const details = await new PublicSteamClient().getGameDetails(
        plan.app_id,
        { cc: "CN" },
      );
      if (details.finalCents !== plan.expected_cents) {
        throw new Error(
          `Price changed since preview: expected ${plan.expected_cents}, now ${details.finalCents}`,
        );
      }
      const result = await addPackageToCart(cookie, sessionId, plan.package_id);
      if (!result.success)
        throw new Error("Steam rejected adding the package to cart");
      deletePurchasePlan(planId);
      return text({
        added: true,
        appId: plan.app_id,
        packageId: plan.package_id,
        name: plan.name,
        expectedCents: plan.expected_cents,
        priceFormatted: details.priceFormatted,
        itemCount: result.itemCount,
        checkoutUrl: STEAM_CHECKOUT_URL,
        note: "Added to cart only; complete final payment in the browser.",
      });
    },
  );

  const marketQuery = async (a: Args, analysis = false) => {
    const name = await resolveMarketName(a);
    await app.sessions.ensure(userId);
    const session = app.sessions.get(userId);
    return text(
      await app.market.query({
        appId: appId(a),
        marketHashName: name,
        currency: currency(a),
        session: session?.market.connected ? session : undefined,
        fresh: a.fresh === true,
        analysis,
        mine: a.mine === true,
        targetPriceCents:
          a.targetPriceCents === undefined
            ? undefined
            : integer(a.targetPriceCents, "targetPriceCents"),
      }),
    );
  };
  const marketFilter = filter.extend({
    currency: z.number().int().positive().optional(),
    fresh: z.boolean().optional(),
  });
  server.registerTool(
    "steam_item_price",
    {
      title: "Steam item price",
      description:
        "Read public prices and available order book. Missing overview fields trigger authenticated history fallback.",
      inputSchema: marketFilter,
      annotations: readAnnotations,
    },
    async (raw) => marketQuery(raw),
  );
  server.registerTool(
    "steam_market_analysis",
    {
      title: "Steam market analysis",
      description:
        "Read volume windows, price trends, book depth and optional personal listing positions. No trades.",
      inputSchema: marketFilter.extend({
        mine: z.boolean().optional(),
        targetPriceCents: z.number().int().positive().optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => marketQuery(raw, true),
  );

  server.registerTool(
    "steam_order_book",
    {
      title: "Steam order book",
      description:
        "Read bid/ask levels by exact market name or asset id, or by numeric Steam itemNameId (cached 60s in SQLite unless fresh=true).",
      inputSchema: filter.extend({
        itemNameId: decimal.optional(),
        currency: z.number().int().min(1).optional(),
        fresh: z.boolean().optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const session = await requireSession();
      if (a.itemNameId !== undefined) {
        const nid = id(a.itemNameId, "itemNameId");
        const cur = currency(a);
        const res = await app.cache.getOrFetch(
          `order_book_id:${nid}:${cur}`,
          60_000,
          () => session.client.getOrderBook(nid, cur),
          { fresh: a.fresh === true },
        );
        return text({
          ...res.value,
          cached: res.cached,
          cachedAt: res.cachedAt,
        });
      }
      if (currency(a) !== 23)
        throw new Error("Direct order book reports the Steam session currency");
      const name = await resolveMarketName(a);
      const aid = appId(a);
      const res = await app.market.book(session, aid, name, a.fresh === true);
      return text({ ...res.value, cached: res.cached, cachedAt: res.cachedAt });
    },
  );

  server.registerTool(
    "steam_price_history",
    {
      title: "Steam price history",
      description:
        "Read Steam's median sale price series and volume for a market item (cached 30m in SQLite unless fresh=true).",
      inputSchema: filter.extend({
        summary: z.boolean().optional(),
        fresh: z.boolean().optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const session = await requireSession();
      const name = await resolveMarketName(a);
      const aid = appId(a);
      const res = await app.market.history(
        session,
        aid,
        name,
        a.fresh === true,
      );
      if (a.summary === true)
        return text({
          currency: res.value.currency,
          ...summarize(res.value.points, Date.parse(res.cachedAt)),
          cached: res.cached,
          cachedAt: res.cachedAt,
        });
      return text({ ...res.value, cached: res.cached, cachedAt: res.cachedAt });
    },
  );

  server.registerTool(
    "steam_game_price",
    {
      title: "Search Steam game prices",
      description:
        "Search Steam Store game prices via the official public JSON API (no Steam login required), cached 10m in SQLite unless fresh=true.",
      inputSchema: z.object({
        search: z.string().min(1).max(200),
        cc: z.string().min(2).max(4).optional(),
        limit: z.number().int().min(1).max(25).optional(),
        fresh: z.boolean().optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const search = label(a.search, "search");
      const cc =
        typeof a.cc === "string" && a.cc.trim()
          ? a.cc.trim().toUpperCase()
          : "CN";
      const limit = a.limit == null ? 10 : integer(a.limit, "limit", 25);
      const res = await app.cache.getOrFetch(
        `game_price:${cc}:${limit}:${search.toLowerCase()}`,
        10 * 60_000,
        () => new PublicSteamClient().searchGames(search, { cc, limit }),
        { fresh: a.fresh === true },
      );
      return text({
        rows: res.value,
        cached: res.cached,
        cachedAt: res.cachedAt,
      });
    },
  );

  server.registerTool(
    "steam_game_details",
    {
      title: "Steam game details",
      description:
        "Read Steam Store game details, discount percent, developer, and price via the official public appdetails JSON API (no login required, cached 10m).",
      inputSchema: z.object({
        appId: z.number().int().min(1),
        cc: z.string().min(2).max(4).optional(),
        fresh: z.boolean().optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const aid = integer(a.appId, "appId");
      const cc =
        typeof a.cc === "string" && a.cc.trim()
          ? a.cc.trim().toUpperCase()
          : "CN";
      const res = await app.cache.getOrFetch(
        `game_details:${cc}:${aid}`,
        10 * 60_000,
        () => new PublicSteamClient().getGameDetails(aid, { cc }),
        { fresh: a.fresh === true },
      );
      return text({ ...res.value, cached: res.cached, cachedAt: res.cachedAt });
    },
  );

  server.registerTool(
    "steam_featured",
    {
      title: "Steam featured specials and top sellers",
      description:
        "Read Steam Store featured specials or top sellers via the official public featuredcategories JSON API (no login required, cached 10m).",
      inputSchema: z.object({
        category: z.enum(["specials", "top_sellers"]).optional(),
        cc: z.string().min(2).max(4).optional(),
        fresh: z.boolean().optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const category =
        a.category === "top_sellers" ? "top_sellers" : "specials";
      const cc =
        typeof a.cc === "string" && a.cc.trim()
          ? a.cc.trim().toUpperCase()
          : "CN";
      const res = await app.cache.getOrFetch(
        `featured:${cc}:${category}`,
        10 * 60_000,
        () => new PublicSteamClient().getFeatured({ cc, category }),
        { fresh: a.fresh === true },
      );
      return text({
        category,
        rows: res.value,
        cached: res.cached,
        cachedAt: res.cachedAt,
      });
    },
  );

  server.registerTool(
    "steam_player_count",
    {
      title: "Steam live player count",
      description:
        "Read live concurrent player count for a Steam app via the official public Web API (no login required, cached 60s).",
      inputSchema: z.object({
        appId: z.number().int().min(1),
        fresh: z.boolean().optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const aid = integer(a.appId, "appId");
      const res = await app.cache.getOrFetch(
        `player_count:${aid}`,
        60_000,
        () => new PublicSteamClient().getPlayerCount(aid),
        { fresh: a.fresh === true },
      );
      return text({ ...res.value, cached: res.cached, cachedAt: res.cachedAt });
    },
  );

  server.registerTool(
    "steam_account_history",
    {
      title: "Steam wallet purchase history",
      description:
        "Read the signed-in account's Steam wallet purchase ledger (market proceeds + game purchases), cached 5m in SQLite unless fresh=true.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).optional(),
        fresh: z.boolean().optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      await requireSession();
      const cookie = app.sessions.internalStoreCookie(userId);
      const limit = a.limit == null ? 25 : integer(a.limit, "limit", 100);
      const res = await app.cache.getOrFetch(
        `account_history:${userId}:${limit}`,
        5 * 60_000,
        () => fetchAccountHistory(cookie, { limit }),
        { fresh: a.fresh === true },
      );
      return text({
        rows: res.value,
        cached: res.cached,
        cachedAt: res.cachedAt,
        source: "account_history_page",
      });
    },
  );

  server.registerTool(
    "steam_wallet_balance",
    {
      title: "Steam wallet balance",
      description:
        "Read the signed-in account's Steam wallet balance (cached 60s in SQLite unless fresh=true). Parses Steam's authenticated market page.",
      inputSchema: z.object({ fresh: z.boolean().optional() }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      await requireSession();
      const cookie = app.sessions.internalCookie(userId);
      const res = await app.cache.getOrFetch(
        `wallet_balance:${userId}`,
        60_000,
        () => fetchWalletBalance(cookie),
        { fresh: a.fresh === true },
      );
      return text({ ...res.value, cached: res.cached, cachedAt: res.cachedAt });
    },
  );

  server.registerTool(
    "steam_trade_offers",
    {
      title: "Steam trade offer history",
      description:
        "Read the signed-in account's peer-to-peer trade offer history (distinct from market buy/sell history), cached 5m in SQLite unless fresh=true.",
      inputSchema: z.object({
        search: z.string().min(1).max(200).optional(),
        fresh: z.boolean().optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      await requireSession();
      const cookie = app.sessions.internalCookie(userId);
      const search = a.search == null ? undefined : label(a.search, "search");
      const res = await app.cache.getOrFetch(
        `trade_offers:${userId}:${search ?? ""}`,
        5 * 60_000,
        () => fetchTradeOffers(cookie, { search }),
        { fresh: a.fresh === true },
      );
      return text({
        rows: res.value,
        cached: res.cached,
        cachedAt: res.cachedAt,
        source: "tradehistory_page",
      });
    },
  );

  server.registerTool(
    "steam_trade_history",
    {
      title: "Steam personal market history",
      description:
        "Read the signed-in account's Steam market history. Filters apply to the requested page; raw text is retained for unrecognized events.",
      inputSchema: filter.extend({
        page: z.number().int().min(1).max(10000).optional(),
        marketKey: z.string().min(1).max(512).optional(),
        event: z
          .enum(["sold", "bought", "listed", "cancelled", "unknown"])
          .optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const session = await requireSession();
      const data = await session.market.call("history", { page: page(a) });
      if (a.steamId != null && id(a.steamId, "steamId") !== data.steamId)
        throw new Error("Wrong account");
      const hash =
        a.assetId != null || a.marketHashName != null
          ? await resolveMarketName(a)
          : undefined;
      let marketKey =
        a.marketKey == null ? undefined : label(a.marketKey, "marketKey");
      if (hash && !marketKey) {
        try {
          const info = await session.market.call("market_key", {
            appId: appId(a),
            marketHashName: hash,
          });
          if (info.steamId !== data.steamId) throw new Error("Account changed");
          marketKey = info.marketKey;
        } catch {
          marketKey = appId(a) + "/" + hash;
        }
      }
      const q =
        a.search == null ? undefined : label(a.search, "search").toLowerCase();
      const filterAppId = a.appId == null ? undefined : appId(a);
      const rows = data.rows.filter(
        (r) =>
          (!q || r.raw.toLowerCase().includes(q)) &&
          (!a.event || a.event === r.event) &&
          (!marketKey ||
            r.marketKey === marketKey ||
            r.marketKey === appId(a) + "/" + hash ||
            (r.name === hash && r.marketKey?.startsWith(appId(a) + "/"))) &&
          (!filterAppId || r.marketKey?.startsWith(filterAppId + "/")),
      );
      return text({
        ...data,
        rows,
        marketKey,
        matchScope: "item type, not individual asset provenance",
      });
    },
  );

  server.registerTool(
    "steam_my_listings",
    {
      title: "My Steam market listings",
      description:
        "Read the signed-in account's active listings, separate from completed sales.",
      inputSchema: z.object({
        page: z.number().int().min(1).max(10000).optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const session = await requireSession();
      return text(await session.client.getMyListings(page(raw as Args)));
    },
  );

  server.registerTool(
    "steam_fee_calculate",
    {
      title: "Steam fee estimate",
      description:
        "Estimate seller proceeds for a buyer total. This is a local estimate; live order preview is always used before execution.",
      inputSchema: z.object({
        ...price,
        steamRate: z.number().min(0).max(1).optional(),
        publisherRate: z.number().min(0).max(1).optional(),
        minimum: z.number().int().min(1).optional(),
        increment: z.number().int().min(1).optional(),
      }),
    },
    async (raw) => {
      const a = raw as Args;
      return text(
        estimate(
          integer(a.buyerPaysCents, "buyerPaysCents"),
          a.steamRate as number | undefined,
          a.publisherRate as number | undefined,
          {
            minimum: a.minimum as number | undefined,
            increment: a.increment as number | undefined,
          },
        ),
      );
    },
  );

  server.registerTool(
    "steam_sell_plan",
    {
      title: "Read-only sell plan",
      description:
        "Group marketable inventory assets by market name and attach current price data. Never prepares or submits a listing.",
      inputSchema: filter.extend({
        limit: z.number().int().min(1).max(100).optional(),
        currency: z.number().int().min(1).optional(),
      }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const session = await requireSession();
      const groups = new Map<string, string[]>();
      for (const item of filterItems(await inventory(a), a)) {
        if (item.marketable !== 1 || !item.market_hash_name) continue;
        const ids = groups.get(item.market_hash_name) ?? [];
        ids.push(item.assetid);
        groups.set(item.market_hash_name, ids);
      }
      const items = [];
      for (const [marketHashName, assetIds] of [...groups].slice(
        0,
        integer(a.limit ?? 20, "limit", 100),
      )) {
        const group = { marketHashName, assetIds, quantity: assetIds.length };
        try {
          items.push({
            ...group,
            ...(await app.market.query({
              session,
              appId: appId(a),
              marketHashName,
              currency: currency(a),
            })),
          });
        } catch (error) {
          items.push({
            ...group,
            error:
              error instanceof Error ? error.message : "Steam request failed",
          });
        }
      }
      return text({ mode: "read-only", items, totalTypes: groups.size });
    },
  );

  server.registerTool(
    "steam_prepare_listing",
    {
      title: "Prepare listing",
      description:
        "Prepare a listing plan with live Steam pricing and fees. Select one assetId, assetIds, or exact marketHashName plus quantity. Does not execute until steam_execute_plan.",
      inputSchema: z.object({
        ...account,
        ...item,
        assetIds: z.array(decimal).min(1).max(20).optional(),
        quantity: z.number().int().min(1).max(20).optional(),
        ...price,
      }),
      annotations: sessionAnnotations,
    },
    async (raw) => {
      assertTrade();
      await requireSession();
      return text(await app.trades(userId).prepare(raw as Args, "sell"));
    },
  );

  server.registerTool(
    "steam_prepare_update",
    {
      title: "Prepare price update",
      description:
        "Prepare a listing price-update plan. No write happens until steam_execute_plan.",
      inputSchema: target.extend(price),
      annotations: sessionAnnotations,
    },
    async (raw) => {
      assertTrade();
      await requireSession();
      return text(await app.trades(userId).prepare(raw as Args, "update"));
    },
  );
  server.registerTool(
    "steam_prepare_cancel",
    {
      title: "Prepare cancellation",
      description:
        "Prepare cancellation of one identifiable listing. No write happens until steam_execute_plan.",
      inputSchema: target,
      annotations: sessionAnnotations,
    },
    async (raw) => {
      assertTrade();
      await requireSession();
      return text(await app.trades(userId).prepare(raw as Args, "cancel"));
    },
  );
  server.registerTool(
    "steam_execute_plan",
    {
      title: "Execute plan",
      description:
        "Execute a prepared plan immediately, after rechecking account, asset/listing and live quote. Requires trade scope. Steam Mobile confirmation may still be required.",
      inputSchema: plan,
      annotations: writeAnnotations,
    },
    async (raw) => {
      assertTrade();
      await requireSession();
      const a = raw as Args;
      return text(await app.trades(userId).execute(label(a.planId, "planId")));
    },
  );
  server.registerTool(
    "steam_dismiss_plan",
    {
      title: "Dismiss plan",
      description: "Discard an unexecuted plan.",
      inputSchema: plan,
      annotations: sessionAnnotations,
    },
    async (raw) => {
      assertTrade();
      await requireSession();
      const a = raw as Args;
      return text(app.trades(userId).dismiss(label(a.planId, "planId")));
    },
  );

  server.registerTool(
    "steam_pending_plans",
    {
      title: "Pending plans",
      description: "List unexecuted plans for this user.",
      inputSchema: z.object({}),
      annotations: readAnnotations,
    },
    async () => text(app.planStore(userId).list(true)),
  );

  server.registerTool(
    "steam_plan_status",
    {
      title: "Plan status",
      description:
        "Read one plan by id, or the most recent plans when planId is omitted.",
      inputSchema: z.object({ planId: z.string().min(1).max(200).optional() }),
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      const store = app.planStore(userId);
      return text(
        a.planId == null ? store.list() : store.get(label(a.planId, "planId")),
      );
    },
  );
  server.registerTool(
    "steam_reconcile",
    {
      title: "Reconcile plan",
      description:
        "Check one plan's listings against Steam without submitting anything again. Use after Steam Mobile confirmation or an unknown result.",
      inputSchema: plan,
      annotations: readAnnotations,
    },
    async (raw) => {
      const a = raw as Args;
      await requireSession();
      return text(
        await app.trades(userId).reconcile(label(a.planId, "planId")),
      );
    },
  );

  return server;
}
