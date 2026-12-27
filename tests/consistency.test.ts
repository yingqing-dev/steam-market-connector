import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { App } from "../src/app";
import { COMMAND_TO_TOOL } from "../src/cli";
import { loadConfig, type Config } from "../src/config";
import { startHttpServer } from "../src/mcp/http";
import { VERSION } from "../src/version";

test("version is consistent across package.json, config, README, and live MCP server", async () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
    version: string;
  };
  expect(VERSION).toBe(pkg.version);
  expect(loadConfig({}).version).toBe(pkg.version);

  const readme = readFileSync("README.md", "utf8");
  expect(readme).toContain(`当前版本：**${pkg.version}**`);

  const config: Config = {
    name: "steam-market-connector",
    version: VERSION,
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
  };
  const app = new App(config);
  const user = app.users.createUser({ name: "consistency" });
  const token = app.users.createToken(user.id, { scopes: "read" }).token;
  const server = startHttpServer(app);
  const port = server.port!;
  const client = new Client({ name: "consistency-test", version: VERSION });
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${port}/mcp`),
    {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    },
  );

  try {
    await client.connect(transport);
    expect(client.getServerVersion()?.version).toBe(pkg.version);

    // Every MCP tool registered on the server must have a CLI shortcut, and vice versa.
    const registered = new Set(
      (await client.listTools()).tools.map((t) => t.name),
    );
    const mapped = new Set(Object.values(COMMAND_TO_TOOL));
    expect([...mapped].filter((name) => !registered.has(name))).toEqual([]);
    expect([...registered].filter((name) => !mapped.has(name))).toEqual([]);
  } finally {
    await client.close();
    await server.stop(true);
  }
});

test("all test files live under tests/ and none remain in src/", () => {
  const glob = new Bun.Glob("**/*.test.ts");
  const inSrc = Array.from(glob.scanSync({ cwd: "src" }));
  expect(inSrc).toEqual([]);
});
