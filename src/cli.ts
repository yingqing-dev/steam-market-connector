#!/usr/bin/env bun
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { estimate } from "./steam/fees";

const DEFAULT_URL = "http://127.0.0.1:8787/mcp";
const INTEGER_KEYS = new Set([
  "appId",
  "currency",
  "page",
  "limit",
  "quantity",
  "buyerPaysCents",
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
  price: "steam_item_price",
  book: "steam_order_book",
  "order-book": "steam_order_book",
  history: "steam_price_history",
  "price-history": "steam_price_history",
  trades: "steam_trade_history",
  "trade-history": "steam_trade_history",
  listings: "steam_my_listings",
  "my-listings": "steam_my_listings",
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
  price: "marketHashName",
  book: "marketHashName",
  "order-book": "marketHashName",
  history: "marketHashName",
  "price-history": "marketHashName",
  fee: "buyerPaysCents",
  execute: "planId",
  dismiss: "planId",
  plan: "planId",
  reconcile: "planId",
  "prepare-update": "listingId",
  "prepare-cancel": "listingId",
};

export interface ParsedCli {
  kind: "help" | "tools" | "call" | "local-fee";
  url: string;
  explicitUrl: boolean;
  token?: string;
  toolName?: string;
  args: Record<string, unknown>;
  qrOut?: string;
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

export function resolveToken(
  explicit?: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (explicit) return explicit.trim();
  if (env.STEAM_CONNECTOR_TOKEN) return env.STEAM_CONNECTOR_TOKEN.trim();

  const home = env.HOME ?? homedir();
  const file = join(home, ".config", "steam-market-connector", "token");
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
  let url = env.STEAM_CONNECTOR_URL ?? DEFAULT_URL;
  let explicitUrl = Boolean(env.STEAM_CONNECTOR_URL);
  let token: string | undefined;
  let qrOut: string | undefined;
  let jsonArgs: Record<string, unknown> = {};
  const flags: Record<string, unknown> = {};
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help" || arg === "help") {
      return { kind: "help", url, explicitUrl, args: {} };
    }
    if (arg === "--url" || arg === "--token" || arg === "--json" || arg === "--qr-out") {
      const next = argv[++i];
      if (next === undefined) throw new Error(`Missing value for ${arg}`);
      if (arg === "--url") {
        url = next;
        explicitUrl = true;
      } else if (arg === "--token") {
        token = next;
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
    return { kind: "help", url, explicitUrl, args: {} };
  }

  const resolvedToken = resolveToken(token, env);

  if (command === "tools") {
    return { kind: "tools", url, explicitUrl, token: resolvedToken, args: {} };
  }

  if (command === "call") {
    const toolName = positionals[1];
    if (!toolName) throw new Error("Usage: steam-market call <tool-name> [json]");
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
      token: resolvedToken,
      toolName,
      qrOut,
      args: { ...jsonArgs, ...inlineJson, ...flags },
    };
  }

  const toolName = COMMAND_TO_TOOL[command];
  if (!toolName) {
    throw new Error(`Unknown command "${command}". Run with --help to see available commands.`);
  }

  const merged: Record<string, unknown> = { ...jsonArgs, ...flags };
  const positionalKey = POSITIONAL_MAP[command];
  if (positionalKey && positionals[1] !== undefined && merged[positionalKey] === undefined) {
    merged[positionalKey] = coerceValue(positionalKey, positionals[1]);
  }

  // Stateless fee estimation works completely offline without requiring the server.
  if (command === "fee" && !explicitUrl) {
    return {
      kind: "local-fee",
      url,
      explicitUrl,
      token: resolvedToken,
      toolName,
      args: merged,
    };
  }

  return {
    kind: "call",
    url,
    explicitUrl,
    token: resolvedToken,
    toolName,
    qrOut,
    args: merged,
  };
}

export function saveQrImage(
  content: Array<{ type?: string; data?: string; mimeType?: string }>,
  qrOut: string,
): string | undefined {
  const img = content.find((c) => c.type === "image" && typeof c.data === "string");
  if (!img?.data) return undefined;
  mkdirSync(dirname(qrOut), { recursive: true });
  writeFileSync(qrOut, Buffer.from(img.data, "base64"));
  return qrOut;
}

export function helpText(): string {
  return `steam-market-connector CLI

Usage:
  steam-market [--url <url>] [--token <token>] <command> [arg] [--flag value] [--json '{}']

Global options:
  --url <url>      Server MCP endpoint (default: ${DEFAULT_URL}, env: STEAM_CONNECTOR_URL)
  --token <token>  Bearer token (env: STEAM_CONNECTOR_TOKEN, or ~/.config/steam-market-connector/token)
  --json <object>  Pass raw JSON arguments merged with flags
  --qr-out <path>  Save QR image PNG from login-start to disk

Offline commands (no server required):
  fee <cents>      Estimate Steam & publisher fees locally (e.g. fee 555)

Server commands (require a running 'bun run start' server; CLI never auto-starts it):
  tools            List all tools exposed by the server
  call <tool> [j]  Call any MCP tool directly by name
  status           Show user, linked Steam id, session and QR login state
  login-start      Start Steam Mobile QR login (use --qr-out <path> to save PNG)
  login-status     Poll QR login state
  login-cancel     Cancel pending QR login
  attach           Attach community cookie (--cookie <header>)
  logout           Clear in-memory session and expire pending plans
  inventory        List inventory assets (--steam-id, --app-id, --search, --market-hash-name, --asset-id)
  price [name]     Price overview and direct order book
  book [name]      Bid/ask order book (--item-name-id, --asset-id, --currency)
  history [name]   Price history series
  trades           Market trade history (--page, --event, --market-key)
  listings         Current active listings (--page)
  sell-plan        Group marketable inventory with current prices (--limit, --currency)
  prepare-listing  Prepare sell plan (--market-hash-name, --quantity, --asset-id, --asset-ids, --buyer-pays-cents)
  prepare-update   Prepare price change (--listing-id, --buyer-pays-cents)
  prepare-cancel   Prepare cancellation (--listing-id)
  execute <planId> Recheck and execute a prepared plan
  dismiss <planId> Discard an unexecuted plan
  pending          List unexecuted plans
  plan [planId]    Show one plan or recent plans
  reconcile <id>   Recheck plan listings without resubmitting
`;
}

export async function runCli(
  argv: string[],
  io: {
    env?: Record<string, string | undefined>;
    stdout?: (text: string) => void;
    stderr?: (text: string) => void;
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

  if (parsed.kind === "local-fee") {
    const cents = parsed.args.buyerPaysCents;
    if (typeof cents !== "number" || !Number.isSafeInteger(cents) || cents < 1) {
      err("Usage: steam-market fee <positive-integer-cents> [--steam-rate N] [--publisher-rate N]");
      return 1;
    }
    const result = estimate(
      cents,
      typeof parsed.args.steamRate === "number" ? parsed.args.steamRate : undefined,
      typeof parsed.args.publisherRate === "number" ? parsed.args.publisherRate : undefined,
      {
        minimum: typeof parsed.args.minimum === "number" ? parsed.args.minimum : undefined,
        increment: typeof parsed.args.increment === "number" ? parsed.args.increment : undefined,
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

  const client = new Client({ name: "steam-market-connector-cli", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(new URL(parsed.url), {
    requestInit: { headers: { Authorization: `Bearer ${parsed.token}` } },
  });

  try {
    await client.connect(transport);
    if (parsed.kind === "tools") {
      const result = await client.listTools();
      out(
        JSON.stringify(
          result.tools.map((t) => ({ name: t.name, title: t.title, description: t.description })),
          null,
          2,
        ),
      );
      return 0;
    }

    const result = await client.callTool({
      name: parsed.toolName!,
      arguments: parsed.args,
    });
    const content = Array.isArray(result.content) ? result.content : [];
    const textItem = content.find((c: { type?: string; text?: string }) => c.type === "text");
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
        out(JSON.stringify(data, null, 2));
      } catch {
        out(textItem.text);
      }
      return 0;
    }
    out(JSON.stringify(savedQr ? { qrImagePath: savedQr } : result, null, 2));
    return 0;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/ECONNREFUSED|Unable to connect|fetch failed/i.test(msg)) {
      err(
        `Cannot reach server at ${parsed.url}. Start it first with "bun run start" (or pass --url). CLI mode does not auto-start a daemon.`,
      );
    } else {
      err(msg);
    }
    return 1;
  } finally {
    await client.close().catch(() => {});
  }
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}
