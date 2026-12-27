import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { App } from "../app";
import { buildServer } from "./server";

export async function startStdioServer(app: App, token: string) {
  const auth = app.users.authenticate(token);
  if (!auth) throw new Error("Invalid STEAM_MCP_TOKEN");
  const server = buildServer(app, auth);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
