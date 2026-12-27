process.umask(0o077);
import { loadConfig } from "./config";
import { App } from "./app";
import { startHttpServer } from "./mcp/http";
import { startStdioServer } from "./mcp/stdio";

const args = process.argv.slice(2);
const config = loadConfig();
const app = new App(config);

if (args.includes("--help")) {
  console.log(`steam-market-connector

Usage:
  bun run src/index.ts [--http] [--stdio]

Environment:
  STEAM_MCP_HOST=127.0.0.1
  STEAM_MCP_PORT=8787
  STEAM_MCP_DB=data/steam-market.sqlite
  STEAM_CONNECTOR_SESSION_KEY=<secret>  (optional: enable AES-256-GCM session persistence)
  STEAM_MCP_TOKEN=<token>               (required for --stdio)

Multi-user HTTP:
  POST /mcp with Authorization: Bearer <token>
  Each user must attach a Steam session with steam_login_start or steam_attach_session.
`);
} else if (args.includes("--stdio")) {
  const token = Bun.env.STEAM_MCP_TOKEN;
  if (!token) {
    console.error("STEAM_MCP_TOKEN is required for stdio mode");
    process.exit(1);
  }
  await app.sessions.restorePersisted();
  await startStdioServer(app, token);
} else {
  const { restored, dropped } = await app.sessions.restorePersisted();
  if (restored || dropped) {
    console.log(
      `steam-market-connector restored ${restored} persisted session(s), dropped ${dropped}`,
    );
  }
  const server = startHttpServer(app);
  console.log(
    `steam-market-connector HTTP listening on http://${server.hostname}:${server.port}/mcp`,
  );
}
