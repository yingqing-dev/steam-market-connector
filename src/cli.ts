#!/usr/bin/env bun
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import QRCode from "qrcode";
import { Database } from "bun:sqlite";
import { UserStore } from "./auth/users";
import { SessionManager } from "./domain/sessions";
import { App } from "./app";
import { loadConfig } from "./config";
import { buildServer } from "./mcp/server";
import { estimate, suggestValidPrices } from "./steam/fees";
import { PublicSteamClient } from "./steam/public-client";
import {
  configDir,
  configFilePath,
  formatNetworkError,
  localSessionKey,
  loadUserConfig,
  redactProxy,
  validateProxyUrl,
} from "./user-config";
import { VERSION } from "./version";

const DEFAULT_URL = "http://127.0.0.1:8787/mcp";
const INTEGER_KEYS = new Set([
  "appId",
  "currency",
  "page",
  "limit",
  "quantity",
  "targetPriceCents",
  "buyerPaysCents",
  "maxPriceCents",
  "minDiscount",
  "expectedCents",
  "minimum",
  "increment",
]);
const NUMBER_KEYS = new Set(["steamRate", "publisherRate"]);

export const COMMAND_TO_TOOL: Record<string, string> = {
  status: "steam_session_status",
  "login-start": "steam_login_start",
  "login-status": "steam_login_status",
  "login-cancel": "steam_login_cancel",
  attach: "steam_attach_session",
  logout: "steam_logout",
  inventory: "steam_inventory",
  games: "steam_owned_games",
  "owned-games": "steam_owned_games",
  wishlist: "steam_wishlist",
  deals: "steam_deals_for_me",
  portfolio: "steam_portfolio",
  cart: "steam_cart",
  "prepare-purchase": "steam_prepare_purchase",
  "execute-purchase": "steam_execute_purchase",
  analyze: "steam_market_analysis",
  price: "steam_item_price",
  book: "steam_order_book",
  "order-book": "steam_order_book",
  history: "steam_price_history",
  "price-history": "steam_price_history",
  trades: "steam_trade_history",
  "trade-history": "steam_trade_history",
  listings: "steam_my_listings",
  "my-listings": "steam_my_listings",
  balance: "steam_wallet_balance",
  "trade-offers": "steam_trade_offers",
  "game-price": "steam_game_price",
  "game-details": "steam_game_details",
  featured: "steam_featured",
  players: "steam_player_count",
  "account-history": "steam_account_history",
  fee: "steam_fee_calculate",
  "sell-plan": "steam_sell_plan",
  "prepare-listing": "steam_prepare_listing",
  "prepare-update": "steam_prepare_update",
  "prepare-cancel": "steam_prepare_cancel",
  execute: "steam_execute_plan",
  dismiss: "steam_dismiss_plan",
  pending: "steam_pending_plans",
  plan: "steam_plan_status",
  reconcile: "steam_reconcile",
};

const POSITIONAL_MAP: Record<string, string> = {
  analyze: "marketHashName",
  price: "marketHashName",
  book: "marketHashName",
  "order-book": "marketHashName",
  history: "marketHashName",
  "price-history": "marketHashName",
  fee: "buyerPaysCents",
  execute: "planId",
  "execute-purchase": "planId",
  dismiss: "planId",
  plan: "planId",
  reconcile: "planId",
  "prepare-update": "listingId",
  "prepare-cancel": "listingId",
  "game-price": "search",
  "game-details": "appId",
  players: "appId",
};

export interface ParsedCli {
  kind:
    | "help"
    | "tools"
    | "call"
    | "local-fee"
    | "doctor"
    | "login-wait"
    | "batch-list";
  url: string;
  explicitUrl: boolean;
  local: boolean;
  token?: string;
  proxy?: string;
  sessionKey?: string;
  toolName?: string;
  args: Record<string, unknown>;
  planIds?: string[];
  prices?: number[];
  delayMs?: number;
  qrOut?: string;
  qrAscii?: boolean;
  table?: boolean;
  wait?: boolean;
  timeoutSeconds?: number;
}

function kebabToCamel(key: string): string {
  return key.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function coerceValue(camelKey: string, value: string): unknown {
  if (camelKey === "assetIds") {
    return value
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
  }
  if (camelKey === "confirm") {
    return value === "" || value === "true" || value === "1";
  }
  if (INTEGER_KEYS.has(camelKey)) {
    const n = Number(value);
    if (!Number.isSafeInteger(n)) {
      throw new Error(`Expected integer for --${camelKey}, got "${value}"`);
    }
    return n;
  }
  if (NUMBER_KEYS.has(camelKey)) {
    const n = Number(value);
    if (!Number.isFinite(n)) {
      throw new Error(`Expected number for --${camelKey}, got "${value}"`);
    }
    return n;
  }
  return value;
}

export function defaultTokenPath(
  env: Record<string, string | undefined> = process.env,
): string {
  return join(configDir(env), "token");
}

export function resolveToken(
  explicit?: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (explicit) return explicit.trim();
  if (env.STEAM_CONNECTOR_TOKEN) return env.STEAM_CONNECTOR_TOKEN.trim();

  const file = defaultTokenPath(env);
  try {
    const content = readFileSync(file, "utf8").trim();
    if (content) return content;
  } catch {
    // Missing or unreadable token file
  }
  return undefined;
}

export function parseCliArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): ParsedCli {
  const userCfg = loadUserConfig(env);
  let url = env.STEAM_CONNECTOR_URL ?? userCfg.url ?? DEFAULT_URL;
  let explicitUrl = Boolean(env.STEAM_CONNECTOR_URL || userCfg.url);
  // Default CLI to direct in-process execution unless a server URL is explicitly configured.
  let local =
    env.STEAM_CONNECTOR_LOCAL === "1" || userCfg.local === true || !explicitUrl;
  let proxy = env.STEAM_CONNECTOR_PROXY
    ? validateProxyUrl(env.STEAM_CONNECTOR_PROXY)
    : userCfg.proxy;
  const sessionKey = env.STEAM_CONNECTOR_SESSION_KEY ?? userCfg.sessionKey;
  let token: string | undefined;
  let qrOut: string | undefined;
  let qrAscii = false;
  let table = false;
  let wait = false;
  let jsonArgs: Record<string, unknown> = {};
  const flags: Record<string, unknown> = {};
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help" || arg === "help") {
      return {
        kind: "help",
        url,
        explicitUrl,
        local,
        proxy,
        sessionKey,
        args: {},
      };
    }
    if (arg === "--local") {
      local = true;
      continue;
    }
    if (arg === "--wait") {
      wait = true;
      continue;
    }
    if (arg === "--table") {
      table = true;
      continue;
    }
    if (arg === "--qr-ascii") {
      qrAscii = true;
      continue;
    }
    if (
      arg === "--url" ||
      arg === "--token" ||
      arg === "--proxy" ||
      arg === "--json" ||
      arg === "--qr-out"
    ) {
      const next = argv[++i];
      if (next === undefined) throw new Error(`Missing value for ${arg}`);
      if (arg === "--url") {
        url = next;
        explicitUrl = true;
        local = false;
      } else if (arg === "--token") {
        token = next;
      } else if (arg === "--proxy") {
        proxy = validateProxyUrl(next);
      } else if (arg === "--qr-out") {
        qrOut = next;
      } else {
        const parsed = JSON.parse(next);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("--json must be a JSON object");
        }
        jsonArgs = parsed as Record<string, unknown>;
      }
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        const key = kebabToCamel(arg.slice(2, eq));
        flags[key] = coerceValue(key, arg.slice(eq + 1));
      } else {
        const key = kebabToCamel(arg.slice(2));
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("--")) {
          flags[key] = true;
        } else {
          i++;
          flags[key] = coerceValue(key, next);
        }
      }
      continue;
    }
    positionals.push(arg);
  }

  const command = positionals[0];
  if (!command) {
    return { kind: "help", url, explicitUrl, local, args: {} };
  }

  const resolvedToken = resolveToken(token, env);

  if (command === "doctor") {
    return {
      kind: "doctor",
      url,
      explicitUrl,
      local,
      proxy,
      sessionKey,
      token: resolvedToken,
      table,
      args: {},
    };
  }

  if (command === "login-wait") {
    const rawTimeout =
      typeof flags.timeout === "number"
        ? flags.timeout
        : Number(flags.timeout ?? 130);
    const timeoutSeconds =
      Number.isFinite(rawTimeout) && rawTimeout > 0
        ? Math.min(rawTimeout, 300)
        : 130;
    return {
      kind: "login-wait",
      url,
      explicitUrl,
      local,
      proxy,
      sessionKey,
      token: resolvedToken,
      timeoutSeconds,
      args: {},
    };
  }

  if (command === "batch-list") {
    const rawPrices = typeof flags.prices === "string" ? flags.prices : "";
    const prices = rawPrices
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean)
      .map((v) => {
        const n = Number(v);
        if (!Number.isSafeInteger(n) || n < 1) {
          throw new Error(
            `Invalid price "${v}" in --prices (expected positive integer fen)`,
          );
        }
        return n;
      });
    if (prices.length === 0) {
      throw new Error(
        "Usage: steam-market batch-list --market-hash-name <name> --prices 333,336,340 [--delay-ms 1500]",
      );
    }
    const rawDelay = flags.delayMs === undefined ? 1500 : Number(flags.delayMs);
    const delayMs =
      Number.isFinite(rawDelay) && rawDelay >= 0
        ? Math.min(rawDelay, 30_000)
        : 1500;
    return {
      kind: "batch-list",
      url,
      explicitUrl,
      local,
      proxy,
      sessionKey,
      token: resolvedToken,
      prices,
      delayMs,
      table,
      args: { ...jsonArgs, ...flags },
    };
  }

  if (command === "tools") {
    return {
      kind: "tools",
      url,
      explicitUrl,
      local,
      proxy,
      sessionKey,
      token: resolvedToken,
      table,
      args: {},
    };
  }

  if (command === "call") {
    const toolName = positionals[1];
    if (!toolName)
      throw new Error("Usage: steam-market call <tool-name> [json]");
    let inlineJson: Record<string, unknown> = {};
    if (positionals[2]) {
      const parsed = JSON.parse(positionals[2]);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Tool arguments must be a JSON object");
      }
      inlineJson = parsed as Record<string, unknown>;
    }
    return {
      kind: "call",
      url,
      explicitUrl,
      local,
      proxy,
      sessionKey,
      token: resolvedToken,
      toolName,
      qrOut,
      qrAscii,
      table,
      args: { ...jsonArgs, ...inlineJson, ...flags },
    };
  }

  const toolName = COMMAND_TO_TOOL[command];
  if (!toolName) {
    throw new Error(
      `Unknown command "${command}". Run with --help to see available commands.`,
    );
  }

  const merged: Record<string, unknown> = { ...jsonArgs, ...flags };
  const positionalKey = POSITIONAL_MAP[command];
  if (
    positionalKey &&
    positionals[1] !== undefined &&
    merged[positionalKey] === undefined
  ) {
    merged[positionalKey] = coerceValue(positionalKey, positionals[1]);
  }
  const planIds =
    command === "reconcile" && positionals.length > 1
      ? positionals.slice(1)
      : undefined;
  const rawTimeout =
    typeof merged.timeout === "number"
      ? merged.timeout
      : Number(merged.timeout ?? 180);
  const timeoutSeconds =
    Number.isFinite(rawTimeout) && rawTimeout > 0
      ? Math.min(rawTimeout, 600)
      : 180;
  if (wait) delete merged.timeout;

  // Stateless fee estimation works completely offline without requiring the server.
  if (command === "fee" && !explicitUrl) {
    return {
      kind: "local-fee",
      url,
      explicitUrl,
      local,
      token: resolvedToken,
      toolName,
      table,
      args: merged,
    };
  }

  return {
    kind: "call",
    url,
    explicitUrl,
    local,
    proxy,
    sessionKey,
    token: resolvedToken,
    toolName,
    planIds,
    qrOut,
    qrAscii,
    table,
    wait,
    timeoutSeconds,
    args: merged,
  };
}

export function saveQrImage(
  content: Array<{ type?: string; data?: string; mimeType?: string }>,
  qrOut: string,
): string | undefined {
  const img = content.find(
    (c) => c.type === "image" && typeof c.data === "string",
  );
  if (!img?.data) return undefined;
  mkdirSync(dirname(qrOut), { recursive: true });
  writeFileSync(qrOut, Buffer.from(img.data, "base64"));
  return qrOut;
}

export async function renderQrAscii(qrUrl: string): Promise<string> {
  return await QRCode.toString(qrUrl, { type: "terminal", small: true });
}

function displayWidth(text: string): number {
  let w = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    // Wide CJK / fullwidth glyphs occupy 2 terminal columns.
    w +=
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6)
        ? 2
        : 1;
  }
  return w;
}

function padDisplay(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - displayWidth(text)));
}

function renderGrid(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) =>
    Math.max(displayWidth(h), ...rows.map((r) => displayWidth(r[i] ?? ""))),
  );
  const pad = (cells: string[]) =>
    cells.map((c, i) => padDisplay(c ?? "", widths[i]!)).join("  ");
  const sep = widths.map((w) => "-".repeat(w)).join("  ");
  return [pad(headers), sep, ...rows.map(pad)].join("\n");
}

function str(v: unknown, fallback = "-"): string {
  if (v === null || v === undefined || v === "") return fallback;
  return String(v);
}

function cents(v: unknown): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "-";
  return `¥${(v / 100).toFixed(2)}`;
}

export function formatTable(toolName: string, data: unknown): string {
  const obj =
    data && typeof data === "object"
      ? (data as Record<string, unknown>)
      : undefined;

  if (toolName === "steam_market_analysis" && obj) {
    const quote = obj.quote as Record<string, unknown> | undefined;
    const history = obj.history as
      { windows: Record<string, unknown>[]; currency: string } | undefined;
    const positions = obj.positions as Record<string, unknown>[];
    const lines = [
      str(obj.marketHashName) +
        "  " +
        str((obj.quality as Record<string, unknown>).status),
      "Book (" +
        str(quote?.currency) +
        " minor units) bid " +
        str(quote?.highestBidCents) +
        "  ask " +
        str(quote?.lowestAskCents) +
        "  spread " +
        str(quote?.spreadCents),
    ];
    const sources = (
      obj.quality as {
        sources: Record<string, { status: string; error?: string }>;
      }
    ).sources;
    for (const [key, source] of Object.entries(sources))
      if (source.status !== "available")
        lines.push(key + " " + source.status + " " + (source.error ?? ""));
    if (obj.currencyWarning) lines.push(str(obj.currencyWarning));
    if (history)
      lines.push(
        "History (" + history.currency + ")",
        renderGrid(
          [
            "HOURS",
            "VOL",
            "PREV",
            "VOL Δ%",
            "COVER %",
            "LOW",
            "HIGH",
            "CHANGE %",
          ],
          history.windows.map((w) =>
            [
              "hours",
              "volume",
              "previousVolume",
              "volumeChangePct",
              "coveragePct",
              "lowMedian",
              "highMedian",
              "changePct",
            ].map((k) => str(w[k])),
          ),
        ),
      );
    if (positions.length)
      lines.push(
        renderGrid(
          ["TARGET (minor)", "PREMIUM %", "BELOW", "SAME", "BELOW / 24H %"],
          positions.map((t) =>
            [
              "targetPriceCents",
              "premiumPct",
              "below",
              "same",
              "belowTo24hPct",
            ].map((k) => str(t[k])),
          ),
        ),
      );
    return lines.join("\n");
  }
  if (toolName === "steam_inventory" && Array.isArray(data)) {
    if (data.length === 0) return "(empty inventory)";
    const rows = data.map((item) => {
      const r = (item ?? {}) as Record<string, unknown>;
      return [
        str(r.assetId ?? r.assetid),
        str(r.market_hash_name ?? r.marketHashName ?? r.name),
        r.marketable === true || r.marketable === 1
          ? "yes"
          : r.marketable === false || r.marketable === 0
            ? "no"
            : "-",
      ];
    });
    return renderGrid(["ASSET_ID", "ITEM", "MARKETABLE"], rows);
  }

  if (toolName === "steam_my_listings") {
    const list = Array.isArray(data)
      ? data
      : Array.isArray(obj?.rows)
        ? obj.rows
        : Array.isArray(obj?.listings)
          ? obj.listings
          : [];
    if (list.length === 0) return "(no active listings)";
    const rows = list.map((item) => {
      const r = (item ?? {}) as Record<string, unknown>;
      return [
        str(r.listingId ?? r.listing_id ?? r.id),
        str(r.name ?? r.marketHashName ?? r.marketKey),
        cents(r.buyerPaysCents ?? r.price),
        str(r.status ?? r.state ?? "active"),
      ];
    });
    return renderGrid(["LISTING_ID", "ITEM", "PRICE", "STATE"], rows);
  }

  if (toolName === "steam_trade_history") {
    const list = Array.isArray(data)
      ? data
      : Array.isArray(obj?.rows)
        ? obj.rows
        : [];
    if (list.length === 0) return "(no history rows)";
    const rows = list.map((item) => {
      const r = (item ?? {}) as Record<string, unknown>;
      return [
        str(r.event),
        str(r.date ?? r.time ?? r.actedAt ?? r.timestamp),
        str(r.name ?? r.marketKey ?? r.raw).slice(0, 48),
        cents(r.amountCents),
      ];
    });
    return renderGrid(["EVENT", "DATE", "ITEM", "NET"], rows);
  }

  if (toolName === "steam_featured") {
    const list = Array.isArray(obj?.rows) ? obj.rows : [];
    if (list.length === 0) return "(no featured items)";
    const rows = list.map((item) => {
      const r = (item ?? {}) as Record<string, unknown>;
      return [
        str(r.id),
        str(r.name),
        str(r.priceFormatted, "-"),
        typeof r.discountPercent === "number" && r.discountPercent > 0
          ? `-${r.discountPercent}%`
          : "-",
      ];
    });
    return renderGrid(["APP_ID", "GAME", "PRICE", "DISCOUNT"], rows);
  }

  if (toolName === "steam_game_price") {
    const list = Array.isArray(obj?.rows) ? obj.rows : [];
    if (list.length === 0) return "(no games found)";
    const rows = list.map((item) => {
      const r = (item ?? {}) as Record<string, unknown>;
      return [str(r.id), str(r.name), str(r.priceFormatted, "-")];
    });
    return renderGrid(["APP_ID", "GAME", "PRICE"], rows);
  }

  if (toolName === "steam_owned_games") {
    const list = Array.isArray(obj?.rows) ? obj.rows : [];
    if (list.length === 0) return "(no owned games)";
    const rows = list.map((item) => {
      const r = (item ?? {}) as Record<string, unknown>;
      const hours =
        typeof r.playtimeMinutes === "number"
          ? (r.playtimeMinutes / 60).toFixed(1)
          : "0.0";
      return [str(r.appId), str(r.name), `${hours}h`];
    });
    return renderGrid(["APP_ID", "GAME", "PLAYTIME"], rows);
  }

  if (toolName === "steam_wishlist") {
    const list = Array.isArray(obj?.rows) ? obj.rows : [];
    if (list.length === 0) return "(wishlist is empty)";
    return renderGrid(
      ["APP_ID", "GAME"],
      list.map((item) => {
        const r = (item ?? {}) as Record<string, unknown>;
        return [str(r.appId), str(r.name)];
      }),
    );
  }

  if (toolName === "steam_deals_for_me") {
    const list = Array.isArray(obj?.rows) ? obj.rows : [];
    if (list.length === 0) return "(no matching deals)";
    return renderGrid(
      ["APP_ID", "GAME", "DISCOUNT", "PRICE", "简中", "手柄"],
      list.map((item) => {
        const r = (item ?? {}) as Record<string, unknown>;
        return [
          str(r.appId),
          str(r.name),
          typeof r.discountPercent === "number"
            ? `-${r.discountPercent}%`
            : "-",
          str(r.priceFormatted, "-"),
          r.simplifiedChinese ? "✓" : "✗",
          str(r.controllerSupport),
        ];
      }),
    );
  }

  if (toolName === "steam_portfolio") {
    const reprice = Array.isArray(obj?.reprice) ? obj.reprice : [];
    const summary = (obj?.summary ?? {}) as Record<string, unknown>;
    const lines = [
      `库存 ${str(summary.inventoryItems)} 件 | 挂单 ${str(summary.activeListings)} 条` +
        ` | 挂单总额 ${cents(summary.activeAskCents)}` +
        ` | 到手 ${cents(summary.activeProceedsCents)}` +
        ` | 近期成交 ${str(summary.soldCount)} 笔 ${cents(summary.soldNetCents)}`,
    ];
    if (reprice.length === 0)
      return lines.join("\n") + "\n(无高于最优卖价的挂单)";
    lines.push(
      renderGrid(
        ["LISTING_ID", "ITEM", "当前价", "最优卖价", "高出", "建议价"],
        reprice.map((item) => {
          const r = (item ?? {}) as Record<string, unknown>;
          return [
            str(r.listingId),
            str(r.name).slice(0, 28),
            cents(r.buyerPaysCents),
            cents(r.lowestAskCents),
            cents(r.deltaCents),
            cents(r.suggestedCents),
          ];
        }),
      ),
    );
    return lines.join("\n");
  }

  if (toolName === "steam_cart") {
    const items = Array.isArray(obj?.lineItems) ? obj.lineItems : [];
    const lines = [`购物车小计 ${str(obj?.formattedSubtotal, "¥0.00")}`];
    if (items.length > 0) {
      lines.push(
        renderGrid(
          ["PACKAGE_ID", "ITEM", "PRICE"],
          items.map((item) => {
            const r = (item ?? {}) as Record<string, unknown>;
            return [
              str(r.packageId),
              str(r.name, "-"),
              str(r.formattedPrice, "-"),
            ];
          }),
        ),
      );
    }
    lines.push(`结算页: ${str(obj?.checkoutUrl)}`);
    return lines.join("\n");
  }

  if (toolName === "steam_prepare_purchase") {
    return [
      `${str(obj?.name)} (${str(obj?.appId)})`,
      `价格 ${str(obj?.priceFormatted)} | 折扣 -${str(obj?.discountPercent)}%` +
        ` | 简中 ${obj?.simplifiedChinese ? "✓" : "✗"} | 手柄 ${str(obj?.controllerSupport)}`,
      `钱包 ${cents(obj?.walletBalanceCents)} | 已拥有 ${obj?.alreadyOwned ? "是" : "否"}`,
      `planId: ${str(obj?.planId)} | 仅预览，未下单`,
    ].join("\n");
  }

  if (toolName === "steam_execute_purchase") {
    return [
      `已加入购物车: ${str(obj?.name)} ${str(obj?.priceFormatted)}`,
      `结算页: ${str(obj?.checkoutUrl)}（请在此完成付款）`,
    ].join("\n");
  }

  if (toolName === "steam_account_history") {
    const list = Array.isArray(obj?.rows) ? obj.rows : [];
    if (list.length === 0) return "(no account history rows)";
    const rows = list.map((item) => {
      const r = (item ?? {}) as Record<string, unknown>;
      return [str(r.date), str(r.item), str(r.total), str(r.balance)];
    });
    return renderGrid(["DATE", "ITEM", "TOTAL", "BALANCE"], rows);
  }

  if (toolName === "steam_trade_offers") {
    const list = Array.isArray(obj?.rows) ? obj.rows : [];
    if (list.length === 0) return "(no trade offer rows)";
    const rows = list.map((item) => {
      const r = (item ?? {}) as Record<string, unknown>;
      const dir =
        r.received && r.sent ? "+/-" : r.received ? "+" : r.sent ? "-" : "?";
      return [str(r.date), str(r.time), dir, str(r.partner ?? r.description)];
    });
    return renderGrid(["DATE", "TIME", "DIR", "PARTNER"], rows);
  }

  if (toolName === "steam_pending_plans" || toolName === "steam_plan_status") {
    const list = Array.isArray(data) ? data : obj?.id ? [obj] : [];
    if (list.length === 0) return "(no plans)";
    const rows = list.map((item) => {
      const r = (item ?? {}) as Record<string, unknown>;
      return [
        str(r.id),
        str(r.status),
        str(r.expiresAt ?? r.updatedAt ?? r.createdAt),
      ];
    });
    return renderGrid(["PLAN_ID", "STATUS", "TIME"], rows);
  }

  return JSON.stringify(data, null, 2);
}

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  expectedBin: string;
  binPaths: string[];
  warnings: string[];
  checks: DoctorCheck[];
}

export function findCliBinPaths(
  env: Record<string, string | undefined> = process.env,
): string[] {
  const cmd = "steam-market";
  if (process.platform === "win32") {
    const res = Bun.spawnSync(["where.exe", cmd], {
      env: env as Record<string, string>,
    });
    if (res.exitCode === 0) {
      return res.stdout
        .toString()
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    const found = Bun.which(cmd);
    return found ? [found] : [];
  }
  const res = Bun.spawnSync(["which", "-a", cmd], {
    env: env as Record<string, string>,
  });
  if (res.exitCode !== 0) return [];
  return res.stdout
    .toString()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function runDoctor(
  parsed: ParsedCli,
  env: Record<string, string | undefined> = process.env,
  fetchFn: typeof fetch = fetch,
): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  const warnings: string[] = [];
  const home = env.HOME ?? homedir();
  const expectedBin = join(
    home,
    ".local",
    "bin",
    process.platform === "win32" ? "steam-market.exe" : "steam-market",
  );
  const binPaths = findCliBinPaths(env);
  if (binPaths.length > 1) {
    const msg = `multiple steam-market entries found in PATH: ${binPaths.join(", ")} (expected only ${expectedBin})`;
    warnings.push(msg);
    checks.push({ name: "cli_entrypoint", ok: false, detail: msg });
  } else if (binPaths.length === 1 && binPaths[0] !== expectedBin) {
    const msg = `PATH resolves to ${binPaths[0]} instead of ${expectedBin}`;
    warnings.push(msg);
    checks.push({ name: "cli_entrypoint", ok: false, detail: msg });
  } else if (binPaths.length === 0) {
    const msg = `steam-market not found in PATH (expected ${expectedBin})`;
    warnings.push(msg);
    checks.push({ name: "cli_entrypoint", ok: false, detail: msg });
  } else {
    checks.push({
      name: "cli_entrypoint",
      ok: true,
      detail: expectedBin,
    });
  }

  // 1. Bun version
  const bunVer = typeof Bun !== "undefined" ? Bun.version : "unknown";
  const [major = 0, minor = 0] = bunVer.split(".").map((n) => Number(n));
  const bunOk = major > 1 || (major === 1 && minor >= 5);
  checks.push({
    name: "bun",
    ok: bunOk,
    detail: bunOk ? `Bun ${bunVer}` : `Bun ${bunVer} (requires >= 1.5)`,
  });

  // 2. Token configuration & file permissions
  const tokenFile = defaultTokenPath(env);
  if (env.STEAM_CONNECTOR_TOKEN) {
    checks.push({
      name: "token",
      ok: true,
      detail: "configured via STEAM_CONNECTOR_TOKEN",
    });
  } else if (parsed.token) {
    let modeDetail: string;
    let permOk = true;
    try {
      const mode = statSync(tokenFile).mode & 0o777;
      const modeStr = mode.toString(8).padStart(4, "0");
      if ((mode & 0o077) !== 0) {
        permOk = false;
        modeDetail = `${tokenFile} mode ${modeStr} (recommend chmod 600)`;
      } else {
        modeDetail = `${tokenFile} mode ${modeStr}`;
      }
    } catch {
      modeDetail = "provided via --token";
    }
    checks.push({ name: "token", ok: permOk, detail: modeDetail });
  } else {
    checks.push({
      name: "token",
      ok: false,
      detail: `missing (set STEAM_CONNECTOR_TOKEN or create ${tokenFile})`,
    });
  }

  checks.push({
    name: "mode",
    ok: true,
    detail: parsed.local ? "Local" : "Server",
  });
  if (parsed.local) {
    let stage = "session_key";
    try {
      const key = localSessionKey(env, parsed.sessionKey);
      checks.push({
        name: stage,
        ok: !!key,
        detail: key ? "configured" : "memory only",
      });
      stage = "database";
      const source = new Database(loadConfig(env).dbPath, { readonly: true });
      // Diagnose on an isolated snapshot, including token last-use and renewal writes.
      const db = (() => {
        try {
          return Database.deserialize(source.serialize());
        } finally {
          source.close();
        }
      })();
      try {
        const users = new UserStore(db);
        const auth = parsed.token && users.authenticate(parsed.token);
        checks.push({
          name: stage,
          ok: !!auth,
          detail: auth
            ? "accessible, token accepted"
            : "missing or invalid token",
        });
        if (auth) {
          stage = "session";
          const id = auth.user.id;
          const stored = !!db
            .query("SELECT 1 FROM encrypted_sessions WHERE user_id=?")
            .get(id);
          checks.push({
            name: "encrypted_session",
            ok: stored,
            detail: stored ? "present" : "none",
          });
          const sessions = new SessionManager(users, db, key);
          await sessions.ensure(id);
          const status = sessions.status(id);
          checks.push({
            name: stage,
            ok: status.verified,
            detail: status.verified
              ? "verified"
              : (status.issue ?? "no verified session"),
          });
          sessions.get(id)?.market.logout();
        }
      } finally {
        db.close();
      }
    } catch {
      checks.push({
        name: stage,
        ok: false,
        detail:
          stage === "session_key"
            ? "check session.key ownership, contents and permissions (0600)"
            : "unable to check local " + stage,
      });
    }
  } else {
    // 3. Server /health reachability
    const healthUrl = new URL("/health", parsed.url).toString();
    let serverUp = false;
    try {
      const res = await fetchFn(healthUrl, {
        signal: AbortSignal.timeout(2500),
      });
      const body = (await res.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      serverUp = res.ok;
      checks.push({
        name: "server",
        ok: res.ok,
        detail: res.ok
          ? `${healthUrl} ok (version=${str(body.version)})`
          : `${healthUrl} HTTP ${res.status}`,
      });
    } catch (e) {
      checks.push({
        name: "server",
        ok: false,
        detail: `unreachable (${e instanceof Error ? e.message : String(e)}) — run 'bun run start' for Server mode`,
      });
    }

    // 4. Session status (only when server + token are available)
    if (serverUp && parsed.token) {
      const client = new Client({
        name: "steam-market-connector-doctor",
        version: VERSION,
      });
      const transport = new StreamableHTTPClientTransport(new URL(parsed.url), {
        requestInit: { headers: { Authorization: `Bearer ${parsed.token}` } },
      });
      try {
        await client.connect(transport);
        const res = await client.callTool({
          name: "steam_session_status",
          arguments: {},
        });
        const content = Array.isArray(res.content) ? res.content : [];
        const textItem = content.find(
          (c: { type?: string; text?: string }) => c.type === "text",
        );
        if (res.isError) {
          checks.push({
            name: "session",
            ok: false,
            detail: str(textItem?.text, "tool error"),
          });
        } else {
          const status = JSON.parse(textItem?.text ?? "{}") as Record<
            string,
            unknown
          >;
          const sess = (status.session ?? {}) as Record<string, unknown>;
          const attached = Boolean(sess.attached ?? sess.authenticated);
          checks.push({
            name: "session",
            ok: attached,
            detail: attached
              ? `attached (steamId=${str(sess.steamId ?? status.linkedSteamId)})`
              : "authenticated to server, no Steam session attached yet",
          });
        }
      } catch (e) {
        checks.push({
          name: "session",
          ok: false,
          detail: e instanceof Error ? e.message : String(e),
        });
      } finally {
        await client.close().catch(() => {});
      }
    }
  }
  // 5. Direct / proxied network check to Steam Community Market
  const proxyInfo = parsed.proxy
    ? `via ${redactProxy(parsed.proxy)}`
    : "direct (no proxy)";
  checks.push({
    name: "proxy",
    ok: true,
    detail: parsed.proxy
      ? `${redactProxy(parsed.proxy)} (from --proxy / STEAM_CONNECTOR_PROXY / ${configFilePath(env)})`
      : `disabled (default; set "proxy" in ${configFilePath(env)} or pass --proxy)`,
  });
  try {
    const res = await fetchFn("https://steamcommunity.com/market/", {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(4000),
    });
    checks.push({
      name: "steam_network",
      ok: true,
      detail: "HTTP response received",
    });
    await res.body?.cancel();
    checks.push({
      name: "steam_market",
      ok: res.ok,
      detail: `steamcommunity.com/market HTTP ${res.status} [${proxyInfo}]`,
    });
  } catch (e) {
    checks.push({
      name: "steam_network",
      ok: false,
      detail: `unreachable ${proxyInfo} (${e instanceof Error ? e.message : String(e)}) — configure "proxy" in config.json or pass --proxy`,
    });
  }

  return {
    ok: checks.every((c) => c.ok),
    expectedBin,
    binPaths,
    warnings,
    checks,
  };
}

export function helpText(): string {
  return `steam-market-connector CLI

Usage:
  steam-market [--url <url>] [--token <token>] <command> [arg] [--flag value] [--json '{}']

Global options:
  --url <url>      Server MCP endpoint (default: ${DEFAULT_URL}, env: STEAM_CONNECTOR_URL)
  --local          Run in-process via InMemoryTransport (no port, no background server; env: STEAM_CONNECTOR_LOCAL=1)
  --proxy <url>    Pin HTTP/HTTPS proxy for Steam requests only (default: off; env: STEAM_CONNECTOR_PROXY, or config.json)
  --token <token>  Bearer token (env: STEAM_CONNECTOR_TOKEN, or ~/.config/steam-market-connector/token)
  --json <object>  Pass raw JSON arguments merged with flags
  --table          Print compact table output (inventory, listings, trades, pending, plan, doctor)
  --qr-out <path>  Save QR image PNG from login-start to disk
  --qr-ascii       Print a terminal ASCII QR code for login-start

Offline commands (no server required):
  fee <cents>      Estimate Steam & publisher fees locally (e.g. fee 555)
  doctor           Check Bun version, token perms, server health, session, and Steam reachability

Commands (default local, --url selects Server mode, no daemon auto-start):
  tools            List all tools exposed by the server
  call <tool> [j]  Call any MCP tool directly by name
  status           Show user, linked Steam id, session and QR login state
  login-start      Use login-start --wait --qr-ascii locally (or --qr-out <path>)
  login-status     Poll QR login state once
  login-wait       Poll QR login state until authenticated/failed/expired (--timeout 130)
  login-cancel     Cancel pending QR login
  attach           Attach community cookie (--cookie <header>)
  logout           Clear in-memory session and expire pending plans
  inventory        List inventory assets (--steam-id, --app-id, --search, --market-hash-name, --asset-id)
  price [name]     Price overview and direct order book
  book [name]      Bid/ask order book (--item-name-id, --asset-id, --currency)
  history [name]   Price history series (--summary for completed windows)
  analyze [name]   Volume and depth (--mine, --target-price-cents, --table)
  trades           Market trade history (--page, --event, --market-key)
  listings         Current active listings (--page)
  balance          Steam wallet cash balance (cached 60s; pass --fresh to bypass)
  trade-offers     Peer-to-peer trade offer history (--search, --fresh, --table)
  game-price <q>   Search Steam Store game prices (public JSON API, no login)
  game-details <id> Read game details, discount %, publisher (public JSON API, no login)
  featured         List Steam specials / top sellers (--category specials|top_sellers, no login)
  players <appId>  Live concurrent player count (public JSON API, no login)
  account-history  Steam wallet purchase ledger (cached 5m; --limit, --fresh, --table)
  batch-list       Prepare & execute multiple listings serially in one process (--market-hash-name, --prices 333,336, --delay-ms 1500)
  sell-plan        Group marketable inventory with current prices (--limit, --currency)
  prepare-listing  Prepare sell plan (--market-hash-name, --quantity, --asset-id, --asset-ids, --buyer-pays-cents)
  prepare-update   Prepare price change (--listing-id, --buyer-pays-cents)
  prepare-cancel   Prepare cancellation (--listing-id)
  execute <planId> Recheck and execute a prepared plan
  dismiss <planId> Discard an unexecuted plan
  pending          List unexecuted plans
  plan [planId]    Show one plan or recent plans
  reconcile <id>   Recheck plan listings (--wait polls every 4s until confirmed, --timeout 180)
`;
}

export async function runCli(
  argv: string[],
  io: {
    env?: Record<string, string | undefined>;
    stdout?: (text: string) => void;
    stderr?: (text: string) => void;
    fetch?: typeof fetch;
  } = {},
): Promise<number> {
  const out = io.stdout ?? ((s: string) => process.stdout.write(s + "\n"));
  const err = io.stderr ?? ((s: string) => process.stderr.write(s + "\n"));

  let parsed: ParsedCli;
  try {
    parsed = parseCliArgs(argv, io.env);
  } catch (e) {
    err(e instanceof Error ? e.message : String(e));
    return 1;
  }

  if (parsed.kind === "help") {
    out(helpText().trimEnd());
    return 0;
  }

  if (parsed.proxy) {
    // Scope proxy strictly to this CLI process (Bun fetch honors HTTP_PROXY / HTTPS_PROXY).
    process.env.HTTP_PROXY = parsed.proxy;
    process.env.HTTPS_PROXY = parsed.proxy;
  }

  if (parsed.kind === "doctor") {
    const report = await runDoctor(parsed, io.env, io.fetch);
    if (parsed.table) {
      out(
        renderGrid(
          ["CHECK", "STATUS", "DETAIL"],
          report.checks.map((c) => [c.name, c.ok ? "ok" : "warn", c.detail]),
        ),
      );
    } else {
      out(JSON.stringify(report, null, 2));
    }
    return report.ok ? 0 : 1;
  }

  if (
    parsed.kind === "call" &&
    (parsed.toolName === "steam_prepare_listing" ||
      parsed.toolName === "steam_prepare_update") &&
    typeof parsed.args.buyerPaysCents === "number"
  ) {
    const check = suggestValidPrices(parsed.args.buyerPaysCents);
    if (!check.exact) {
      const hints = [
        check.lower
          ? `¥${(check.lower / 100).toFixed(2)} (${check.lower})`
          : undefined,
        check.higher
          ? `¥${(check.higher / 100).toFixed(2)} (${check.higher})`
          : undefined,
      ]
        .filter(Boolean)
        .join(" or ");
      err(
        `Price ¥${(parsed.args.buyerPaysCents / 100).toFixed(2)} (${parsed.args.buyerPaysCents}) is unreachable under Steam's fee rounding (zero network call sent). Nearest valid prices: ${hints}.`,
      );
      return 1;
    }
  }

  if (parsed.kind === "batch-list" && parsed.prices) {
    const invalid: string[] = [];
    for (const c of parsed.prices) {
      const check = suggestValidPrices(c);
      if (!check.exact) {
        const hints = [check.lower, check.higher]
          .filter((v) => v !== undefined)
          .join("/");
        invalid.push(`${c} (try ${hints})`);
      }
    }
    if (invalid.length > 0) {
      err(
        `Unreachable Steam price(s) (zero network call sent): ${invalid.join(", ")}`,
      );
      return 1;
    }
  }

  // Public Steam Store / Web API commands need no login or token when running locally.
  if (
    parsed.kind === "call" &&
    !parsed.explicitUrl &&
    (parsed.toolName === "steam_game_price" ||
      parsed.toolName === "steam_game_details" ||
      parsed.toolName === "steam_featured" ||
      parsed.toolName === "steam_player_count")
  ) {
    const pub = new PublicSteamClient(io.fetch);
    try {
      if (parsed.toolName === "steam_game_price") {
        const q =
          typeof parsed.args.search === "string" ? parsed.args.search : "";
        if (!q.trim()) {
          err(
            "Usage: steam-market game-price <search-term> [--cc CN] [--limit 10] [--table]",
          );
          return 1;
        }
        const rows = await pub.searchGames(q, {
          cc: typeof parsed.args.cc === "string" ? parsed.args.cc : undefined,
          limit:
            typeof parsed.args.limit === "number"
              ? parsed.args.limit
              : undefined,
        });
        const data = { rows };
        out(
          parsed.table
            ? formatTable("steam_game_price", data)
            : JSON.stringify(data, null, 2),
        );
        return 0;
      }
      if (parsed.toolName === "steam_game_details") {
        const aid = Number(parsed.args.appId);
        if (!Number.isSafeInteger(aid) || aid < 1) {
          err("Usage: steam-market game-details <appId> [--cc CN]");
          return 1;
        }
        const data = await pub.getGameDetails(aid, {
          cc: typeof parsed.args.cc === "string" ? parsed.args.cc : undefined,
        });
        out(JSON.stringify(data, null, 2));
        return 0;
      }
      if (parsed.toolName === "steam_featured") {
        const category =
          parsed.args.category === "top_sellers" ? "top_sellers" : "specials";
        const rows = await pub.getFeatured({
          cc: typeof parsed.args.cc === "string" ? parsed.args.cc : undefined,
          category,
        });
        const data = { category, rows };
        out(
          parsed.table
            ? formatTable("steam_featured", data)
            : JSON.stringify(data, null, 2),
        );
        return 0;
      }
      const aid = Number(parsed.args.appId);
      if (!Number.isSafeInteger(aid) || aid < 1) {
        err("Usage: steam-market players <appId>");
        return 1;
      }
      out(JSON.stringify(await pub.getPlayerCount(aid), null, 2));
      return 0;
    } catch (e) {
      err(
        formatNetworkError(e, {
          url: parsed.url,
          proxy: parsed.proxy,
          local: true,
        }),
      );
      return 1;
    }
  }

  if (parsed.kind === "local-fee") {
    const centsVal = parsed.args.buyerPaysCents;
    if (
      typeof centsVal !== "number" ||
      !Number.isSafeInteger(centsVal) ||
      centsVal < 1
    ) {
      err(
        "Usage: steam-market fee <positive-integer-cents> [--steam-rate N] [--publisher-rate N]",
      );
      return 1;
    }
    const result = estimate(
      centsVal,
      typeof parsed.args.steamRate === "number"
        ? parsed.args.steamRate
        : undefined,
      typeof parsed.args.publisherRate === "number"
        ? parsed.args.publisherRate
        : undefined,
      {
        minimum:
          typeof parsed.args.minimum === "number"
            ? parsed.args.minimum
            : undefined,
        increment:
          typeof parsed.args.increment === "number"
            ? parsed.args.increment
            : undefined,
      },
    );
    out(JSON.stringify(result, null, 2));
    return 0;
  }

  if (!parsed.token) {
    err(
      "Missing Bearer token. Set STEAM_CONNECTOR_TOKEN, pass --token, or create ~/.config/steam-market-connector/token.",
    );
    return 1;
  }

  const client = new Client({
    name: "steam-market-connector-cli",
    version: VERSION,
  });
  let localApp: App | undefined;
  let localServer: ReturnType<typeof buildServer> | undefined;

  try {
    if (parsed.local) {
      const baseEnv =
        io.env ?? (process.env as Record<string, string | undefined>);
      const key = localSessionKey(baseEnv, parsed.sessionKey);
      const effectiveEnv = key
        ? { ...baseEnv, STEAM_CONNECTOR_SESSION_KEY: key }
        : baseEnv;
      const config = loadConfig(effectiveEnv);
      localApp = new App(config, { preservePending: true });
      const auth = localApp.users.authenticate(parsed.token);
      if (!auth) {
        err("Invalid or revoked Bearer token.");
        return 1;
      }
      if (!key && parsed.toolName === "steam_login_start")
        err("No session key configured. Login will not persist after exit.");
      localServer = buildServer(localApp, auth);
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      await Promise.all([
        localServer.connect(serverTransport),
        client.connect(clientTransport),
      ]);
    } else {
      const transport = new StreamableHTTPClientTransport(new URL(parsed.url), {
        requestInit: { headers: { Authorization: `Bearer ${parsed.token}` } },
      });
      await client.connect(transport);
    }
    if (parsed.kind === "login-wait") {
      const deadline = Date.now() + (parsed.timeoutSeconds ?? 130) * 1000;
      let lastQrUrl: string | undefined;
      while (Date.now() < deadline) {
        const res = await client.callTool({
          name: "steam_login_status",
          arguments: {},
        });
        const content = Array.isArray(res.content) ? res.content : [];
        const textItem = content.find(
          (c: { type?: string; text?: string }) => c.type === "text",
        );
        const data = JSON.parse(textItem?.text ?? "{}") as {
          login?: { status?: string; qrUrl?: string; error?: string };
        };
        const status = data.login?.status;
        if (data.login?.qrUrl && data.login.qrUrl !== lastQrUrl) {
          lastQrUrl = data.login.qrUrl;
          err(`qrUrl: ${lastQrUrl}`);
        }
        if (status === "authenticated") {
          out(JSON.stringify(data, null, 2));
          return 0;
        }
        if (status === "failed" || status === "expired" || status === "idle") {
          err(textItem?.text ?? `login ended with status: ${status}`);
          return 1;
        }
        await Bun.sleep(2000);
      }
      err("Timed out waiting for Steam QR login confirmation.");
      return 1;
    }
    if (parsed.kind === "tools") {
      const result = await client.listTools();
      const tools = result.tools.map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
      }));
      if (parsed.table) {
        out(
          renderGrid(
            ["TOOL", "TITLE"],
            tools.map((t) => [t.name, str(t.title)]),
          ),
        );
      } else {
        out(JSON.stringify(tools, null, 2));
      }
      return 0;
    }

    if (parsed.kind === "batch-list" && parsed.prices) {
      const marketHashName = parsed.args.marketHashName;
      if (typeof marketHashName !== "string" || !marketHashName.trim()) {
        err("Missing --market-hash-name for batch-list");
        return 1;
      }
      const invRes = await client.callTool({
        name: "steam_inventory",
        arguments: { marketHashName },
      });
      const invContent = Array.isArray(invRes.content) ? invRes.content : [];
      const invText = invContent.find(
        (c: { type?: string; text?: string }) => c.type === "text",
      );
      if (invRes.isError) {
        err(invText?.text ?? "Failed to read inventory");
        return 1;
      }
      const items = (
        JSON.parse(invText?.text ?? "[]") as Array<{
          assetid?: string;
          assetId?: string;
          marketable?: number | boolean;
        }>
      ).filter((x) => x.marketable === 1 || x.marketable === true);
      if (items.length < parsed.prices.length) {
        err(
          `Not enough marketable "${marketHashName}": need ${parsed.prices.length}, have ${items.length}.`,
        );
        return 1;
      }
      const results: Array<Record<string, unknown>> = [];
      for (let i = 0; i < parsed.prices.length; i++) {
        const assetId = String(items[i]!.assetid ?? items[i]!.assetId);
        const buyerPaysCents = parsed.prices[i]!;
        const prep = await client.callTool({
          name: "steam_prepare_listing",
          arguments: { assetId, buyerPaysCents },
        });
        const prepContent = Array.isArray(prep.content) ? prep.content : [];
        const prepText = prepContent.find(
          (c: { type?: string; text?: string }) => c.type === "text",
        );
        if (prep.isError) {
          results.push({
            assetId,
            buyerPaysCents,
            status: "prepare_failed",
            error: prepText?.text,
          });
          break;
        }
        const plan = JSON.parse(prepText?.text ?? "{}") as { id: string };
        const exec = await client.callTool({
          name: "steam_execute_plan",
          arguments: { planId: plan.id },
        });
        const execContent = Array.isArray(exec.content) ? exec.content : [];
        const execText = execContent.find(
          (c: { type?: string; text?: string }) => c.type === "text",
        );
        const execData = JSON.parse(execText?.text ?? "{}") as {
          status?: string;
          items?: Array<{ listingId?: string; message?: string }>;
        };
        results.push({
          assetId,
          buyerPaysCents,
          planId: plan.id,
          status: exec.isError ? "error" : execData.status,
          listingId: execData.items?.[0]?.listingId,
          message: exec.isError ? execText?.text : execData.items?.[0]?.message,
        });
        if (i < parsed.prices.length - 1 && (parsed.delayMs ?? 0) > 0) {
          await Bun.sleep(parsed.delayMs!);
        }
      }
      out(JSON.stringify({ count: results.length, results }, null, 2));
      return results.every(
        (r) =>
          r.status === "awaiting_guard" ||
          r.status === "accepted" ||
          r.status === "verified",
      )
        ? 0
        : 1;
    }

    if (
      parsed.toolName === "steam_reconcile" &&
      (parsed.wait || (parsed.planIds && parsed.planIds.length > 1))
    ) {
      const ids = parsed.planIds?.length
        ? parsed.planIds
        : [String(parsed.args.planId)];
      const pending = new Set(ids);
      const finalResults = new Map<string, Record<string, unknown>>();
      const deadline = Date.now() + (parsed.timeoutSeconds ?? 180) * 1000;
      do {
        for (const planId of [...pending]) {
          const res = await client.callTool({
            name: "steam_reconcile",
            arguments: { planId },
          });
          const content = Array.isArray(res.content) ? res.content : [];
          const textItem = content.find(
            (c: { type?: string; text?: string }) => c.type === "text",
          );
          if (res.isError) {
            finalResults.set(planId, {
              id: planId,
              status: "error",
              message: textItem?.text,
            });
            pending.delete(planId);
            continue;
          }
          const data = JSON.parse(textItem?.text ?? "{}") as Record<
            string,
            unknown
          >;
          const status = typeof data.status === "string" ? data.status : "";
          finalResults.set(planId, data);
          if (
            !parsed.wait ||
            (status &&
              status !== "awaiting_guard" &&
              status !== "checking" &&
              status !== "sending")
          ) {
            pending.delete(planId);
          }
        }
        if (pending.size === 0 || !parsed.wait) break;
        await Bun.sleep(4000);
      } while (Date.now() < deadline);

      const list = ids.map(
        (id) => finalResults.get(id) ?? { id, status: "unknown" },
      );
      out(
        parsed.table
          ? formatTable("steam_plan_status", list.length === 1 ? list[0] : list)
          : JSON.stringify(list.length === 1 ? list[0] : list, null, 2),
      );
      if (pending.size > 0) {
        err(`Timed out waiting for ${pending.size} plan(s).`);
        return 1;
      }
      return list.every((r) => r.status === "verified") ? 0 : 1;
    }

    const result = await client.callTool({
      name: parsed.toolName!,
      arguments: parsed.args,
    });
    const content = Array.isArray(result.content) ? result.content : [];
    const textItem = content.find(
      (c: { type?: string; text?: string }) => c.type === "text",
    );
    if (result.isError) {
      err(textItem?.text ?? JSON.stringify(result, null, 2));
      return 1;
    }

    const savedQr =
      parsed.qrOut && parsed.toolName === "steam_login_start"
        ? saveQrImage(content, parsed.qrOut)
        : undefined;

    if (textItem?.text) {
      try {
        const data = JSON.parse(textItem.text);
        if (savedQr && data && typeof data === "object") {
          data.qrImagePath = savedQr;
        }
        if (parsed.table) {
          out(formatTable(parsed.toolName!, data));
        } else {
          out(JSON.stringify(data, null, 2));
        }
        if (
          parsed.qrAscii &&
          parsed.toolName === "steam_login_start" &&
          typeof data?.qrUrl === "string"
        ) {
          const ascii = await renderQrAscii(data.qrUrl);
          err(ascii.trimEnd());
        }
        if (parsed.wait && parsed.toolName === "steam_login_start") {
          const deadline = Date.now() + (parsed.timeoutSeconds ?? 130) * 1000;
          while (Date.now() < deadline) {
            await Bun.sleep(2000);
            const res = await client.callTool({
              name: "steam_login_status",
              arguments: {},
            });
            const c = Array.isArray(res.content) ? res.content : [];
            const ti = c.find(
              (x: { type?: string; text?: string }) => x.type === "text",
            );
            const st = JSON.parse(ti?.text ?? "{}") as {
              login?: { status?: string };
            };
            const s = st.login?.status;
            if (s === "authenticated") {
              out(JSON.stringify(st, null, 2));
              return 0;
            }
            if (s === "failed" || s === "expired" || s === "idle") {
              err(ti?.text ?? `login ended with status: ${s}`);
              return 1;
            }
          }
          err("Timed out waiting for Steam QR login confirmation.");
          return 1;
        }
      } catch {
        out(textItem.text);
      }
      return 0;
    }
    out(JSON.stringify(savedQr ? { qrImagePath: savedQr } : result, null, 2));
    return 0;
  } catch (e) {
    err(
      formatNetworkError(e, {
        url: parsed.url,
        proxy: parsed.proxy,
        local: parsed.local,
      }),
    );
    return 1;
  } finally {
    await client.close().catch(() => {});
    await localServer?.close().catch(() => {});
    localApp?.db.close();
  }
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2));
  // Let piped stdout drain before exiting, especially full history JSON.
  process.exitCode = code;
}
