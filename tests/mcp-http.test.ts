import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { App } from "../src/app";
import { startHttpServer } from "../src/mcp/http";
import type { Config } from "../src/config";

const config: Config = {
  name: "steam-market-mcp-test",
  version: "2.0.0",
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
};

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): unknown {
  const { content, isError } = CallToolResultSchema.parse(result);
  const item = content.find((c) => c.type === "text");
  if (isError) throw new Error(item?.text ?? "tool error");
  if (!item) throw new Error("No text content");
  return JSON.parse(item.text);
}

async function connect(port: number, token: string) {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${port}/mcp`),
    { requestInit: { headers: { Authorization: "Bearer " + token } } },
  );
  await client.connect(transport);
  return client;
}

test("standard MCP HTTP supports bearer auth and per-user contexts", async () => {
  const app = new App(config);
  const alice = app.users.createUser({ name: "alice" });
  const bob = app.users.createUser({ name: "bob" });
  const reader = app.users.createUser({ name: "reader" });
  const aliceToken = app.users.createToken(alice.id, {
    scopes: "read,trade",
  }).token;
  const bobToken = app.users.createToken(bob.id, {
    scopes: "read,trade",
  }).token;
  const readerToken = app.users.createToken(reader.id, {
    scopes: "read",
  }).token;
  const server = startHttpServer(app);
  const port = server.port;
  if (port === undefined) throw new Error("HTTP test server has no port");
  const aliceClient = await connect(port, aliceToken);
  const bobClient = await connect(port, bobToken);
  const readerClient = await connect(port, readerToken);
  try {
    const unauthorized = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      }),
    });
    expect(unauthorized.status).toBe(401);

    const tools = await aliceClient.listTools();
    expect(tools.tools.map((t) => t.name)).toContain("steam_session_status");
    expect(tools.tools.length).toBeGreaterThanOrEqual(20);

    expect(
      textOf(
        await aliceClient.callTool({
          name: "steam_session_status",
          arguments: {},
        }),
      ),
    ).toMatchObject({ user: { id: alice.id } });
    expect(
      textOf(
        await bobClient.callTool({
          name: "steam_session_status",
          arguments: {},
        }),
      ),
    ).toMatchObject({ user: { id: bob.id } });

    const fee = textOf(
      await aliceClient.callTool({
        name: "steam_fee_calculate",
        arguments: { buyerPaysCents: 555 },
      }),
    );
    expect(fee).toMatchObject({ sellerReceivesCents: 483, exact: true });

    const denied = await readerClient.callTool({
      name: "steam_prepare_listing",
      arguments: { assetId: "1", buyerPaysCents: 555 },
    });
    expect(denied.isError).toBe(true);
    expect(() => textOf(denied)).toThrow("trade scope");
  } finally {
    await aliceClient.close();
    await bobClient.close();
    await readerClient.close();
    await server.stop(true);
  }
});
