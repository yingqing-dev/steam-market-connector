#!/usr/bin/env bun
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const DEFAULT_URL = "http://127.0.0.1:8787/mcp";
const INTEGER_KEYS = new Set([
  "appId",
  "currency",
  "page",
  "limit",
  "quantity",
  "buyerPaysCents",
  "steamRate",
  "publisherRate",
  "minimum",
  "increment",
]);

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
  kind: "help" | "tools" | "call";
  url: string;
  token?: string;
  toolName?: string;
  args: Record<string, unknown>;
  raw?: boolean;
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
  return value;
}

export function resolveToken(
  explicit?: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (explicit) return explicit.trim();
  const fromEnv = env.STEAM_CONNECTOR_TOKEN ?? env.STEAM_MCP_TOKEN;
  if (fromEnv) return fromEnv.trim();

  const home = env.HOME ?? homedir();
  const candidates = [
    join(home, ".config", "steam-market-connector", "token"),
    join(home, ".config", "steam-market-mcp", "token"),
  ];
  for (const file of candidates) {
    try {
      const content = readFileSync(file, "utf8").trim();
      if (content) return content;
    } catch {
      // Ignore missing or unreadable default token files
    }
  }
  return undefined;
}

export function parseCliArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): ParsedCli {
  let url = env.STEAM_CONNECTOR_URL ?? env.STEAM_MCP_URL ?? DEFAULT_URL;
  let token: string | undefined;
  let jsonArgs: Record<string, unknown> = {};
  const flags: Record<string, unknown> = {};
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help" || arg === "help") {
      return { kind: "help", url, args: {} };
    }
    if (arg === "--url" || arg === "--token" || arg === "--json") {
      const next = argv[++i];
      if (next === undefined) throw new Error(`Missing value for ${arg}`);
      if (arg === "--url") url = next;
      else if (arg === "--token") token = next;
      else {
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
    return { kind: "help", url, args: {} };
  }

  const resolvedToken = resolveToken(token, env);

  if (command === "tools") {
    return { kind: "tools", url, token: resolvedToken, args: {} };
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
      token: resolvedToken,
      toolName,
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

  return {
    kind: "call",
    url,
    token: resolvedToken,
    toolName,
    args: merged,
  };
}

export function helpText(): string {
  return `steam-market-connector CLI (thin client over the shared MCP HTTP server)

Usage:
  steam-market [--url <url>] [--token <token>] <command> [arg] [--flag value] [--json '{}']

Global options:
  --url <url>      MCP endpoint (default: ${DEFAULT_URL}, env: STEAM_CONNECTOR_URL / STEAM_MCP_URL)
  --token <token>  Bearer token (env: STEAM_CONNECTOR_TOKEN / STEAM_MCP_TOKEN, or ~/.config/steam-market-{connector,mcp}/token)
  --json <object>  Pass raw JSON arguments merged with flags

Discovery:
  tools            List all tools exposed by the server
  call <tool> [j]  Call any MCP tool directly by name

Session commands:
  status           Show user, linked Steam id, session and QR login state
  login-start      Start Steam Mobile QR login
  login-status     Poll QR login state
  login-cancel     Cancel pending QR login
  attach           Attach community cookie (--cookie <header>)
  logout           Clear in-memory session and expire pending plans

Read commands:
  inventory        List inventory assets (--steam-id, --app-id, --search, --market-hash-name, --asset-id)
  price [name]     Price overview and direct order book
  book [name]      Bid/ask order book (--item-name-id, --asset-id, --currency)
  history [name]   Price history series
  trades           Market trade history (--page, --event, --market-key)
  listings         Current active listings (--page)
  fee [cents]      Local fee estimate (e.g. fee 555)
  sell-plan        Group marketable inventory with current prices (--limit, --currency)

Trade commands (require 'trade' token scope):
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

  if (!parsed.token) {
    err(
      "Missing Bearer token. Set STEAM_CONNECTOR_TOKEN / STEAM_MCP_TOKEN, pass --token, or create ~/.config/steam-market-connector/token.",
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
    if (textItem?.text) {
      try {
        out(JSON.stringify(JSON.parse(textItem.text), null, 2));
      } catch {
        out(textItem.text);
      }
      return 0;
    }
    out(JSON.stringify(result, null, 2));
    return 0;
  } catch (e) {
    err(e instanceof Error ? e.message : String(e));
    return 1;
  } finally {
    await client.close().catch(() => {});
  }
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}
