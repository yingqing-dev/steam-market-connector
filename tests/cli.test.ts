import { expect, test } from "bun:test";
import { App } from "../src/app";
import { parseCliArgs, runCli } from "../src/cli";
import type { Config } from "../src/config";
import { startHttpServer } from "../src/mcp/http";

test("parseCliArgs maps shortcuts, coercion, and json merging", () => {
  const fee = parseCliArgs(["fee", "555"], { STEAM_CONNECTOR_TOKEN: "tok" });
  expect(fee.kind).toBe("call");
  expect(fee.toolName).toBe("steam_fee_calculate");
  expect(fee.args).toEqual({ buyerPaysCents: 555 });
  expect(fee.token).toBe("tok");

  const list = parseCliArgs(
    [
      "prepare-listing",
      "--market-hash-name",
      "Recoil Case",
      "--quantity",
      "3",
      "--buyer-pays-cents",
      "185",
      "--asset-ids",
      "11, 22",
    ],
    { STEAM_MCP_TOKEN: "legacy-tok" },
  );
  expect(list.toolName).toBe("steam_prepare_listing");
  expect(list.token).toBe("legacy-tok");
  expect(list.args).toEqual({
    marketHashName: "Recoil Case",
    quantity: 3,
    buyerPaysCents: 185,
    assetIds: ["11", "22"],
  });

  const raw = parseCliArgs(["call", "steam_fee_calculate", '{"buyerPaysCents":100}'], {
    STEAM_CONNECTOR_TOKEN: "tok",
  });
  expect(raw.toolName).toBe("steam_fee_calculate");
  expect(raw.args).toEqual({ buyerPaysCents: 100 });
});

test("CLI runs against the live shared MCP HTTP server", async () => {
  const config: Config = {
    name: "steam-market-connector-test",
    version: "0.1.0",
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
  };
  const app = new App(config);
  const alice = app.users.createUser({ name: "alice" });
  const token = app.users.createToken(alice.id, { scopes: "read,trade" }).token;
  const server = startHttpServer(app);
  const port = server.port;
  if (port === undefined) throw new Error("HTTP test server has no port");
  const url = `http://127.0.0.1:${port}/mcp`;

  try {
    const out: string[] = [];
    const err: string[] = [];

    const code1 = await runCli(["--url", url, "--token", token, "tools"], {
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
    });
    expect(code1).toBe(0);
    expect(err).toEqual([]);
    const tools = JSON.parse(out.join("\n")) as Array<{ name: string }>;
    expect(tools.length).toBeGreaterThanOrEqual(20);
    expect(tools.some((t) => t.name === "steam_session_status")).toBe(true);

    out.length = 0;
    const code2 = await runCli(["--url", url, "--token", token, "fee", "555"], {
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
    });
    expect(code2).toBe(0);
    expect(JSON.parse(out.join("\n"))).toMatchObject({ sellerReceivesCents: 483, exact: true });
  } finally {
    await server.stop(true);
  }
});
