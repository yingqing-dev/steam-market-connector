import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { App } from "../app";
import type { Auth } from "../auth/users";
import { buildServer } from "./server";

function bearer(request: Request): string | undefined {
  const match = /^Bearer\s+(.+)$/i.exec(
    request.headers.get("authorization") ?? "",
  );
  return match?.[1]?.trim();
}

export function authenticateRequest(
  app: App,
  request: Request,
): Auth | undefined {
  const token = bearer(request);
  return token ? app.users.authenticate(token) : undefined;
}

export function startHttpServer(app: App) {
  return Bun.serve({
    hostname: app.config.host,
    port: app.config.port,
    idleTimeout: 240,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/health")
        return Response.json({
          ok: true,
          name: app.config.name,
          version: app.config.version,
        });
      if (url.pathname !== "/mcp")
        return new Response("Not Found", { status: 404 });
      const auth = authenticateRequest(app, request);
      if (!auth)
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: {
            "content-type": "application/json",
            "www-authenticate": 'Bearer realm="steam-market-mcp"',
          },
        });
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      const server = buildServer(app, auth);
      await server.connect(transport);
      return transport.handleRequest(request);
    },
  });
}
