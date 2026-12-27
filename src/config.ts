import { VERSION } from "./version";

export type Config = {
  name: string;
  version: string;
  host: string;
  port: number;
  dbPath: string;
  defaultMarketHashName?: string;
  /** Optional AES-256-GCM secret for persisting Steam sessions in SQLite (off by default). */
  sessionKey?: string;
};

export function loadConfig(
  env: Record<string, string | undefined> = Bun.env as Record<
    string,
    string | undefined
  >,
): Config {
  const port = Number(env.STEAM_MCP_PORT ?? 8787);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535)
    throw new Error("Invalid STEAM_MCP_PORT");
  return {
    name: "steam-market-connector",
    version: VERSION,
    host: env.STEAM_MCP_HOST ?? "127.0.0.1",
    port,
    dbPath: env.STEAM_MCP_DB ?? "data/steam-market.sqlite",
    sessionKey: env.STEAM_CONNECTOR_SESSION_KEY || undefined,
  };
}
