import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { App } from "../src/app";
import {
  defaultTokenPath,
  formatTable,
  parseCliArgs,
  renderQrAscii,
  runCli,
  runDoctor,
  saveQrImage,
} from "../src/cli";
import type { Config } from "../src/config";
import { startHttpServer } from "../src/mcp/http";

test("defaultTokenPath honors XDG_CONFIG_HOME and falls back to HOME/.config", () => {
  expect(
    defaultTokenPath({ XDG_CONFIG_HOME: "/custom/cfg", HOME: "/home/u" }),
  ).toBe("/custom/cfg/steam-market-connector/token");
  expect(defaultTokenPath({ HOME: "/home/u" })).toBe(
    "/home/u/.config/steam-market-connector/token",
  );
});

test("parseCliArgs maps shortcuts, coercion, and json merging", () => {
  const fee = parseCliArgs(["fee", "555"], {});
  expect(fee.kind).toBe("local-fee");
  expect(fee.toolName).toBe("steam_fee_calculate");
  expect(fee.args).toEqual({ buyerPaysCents: 555 });

  const remoteFee = parseCliArgs(
    ["fee", "555", "--url", "http://127.0.0.1:9999/mcp"],
    {
      STEAM_CONNECTOR_TOKEN: "tok",
    },
  );
  expect(remoteFee.kind).toBe("call");
  expect(remoteFee.token).toBe("tok");

  const doc = parseCliArgs(["doctor", "--table"], {});
  expect(doc.kind).toBe("doctor");
  expect(doc.table).toBe(true);

  const rec = parseCliArgs(
    ["reconcile", "plan-123", "--wait", "--timeout", "90"],
    {},
  );
  expect(rec.toolName).toBe("steam_reconcile");
  expect(rec.wait).toBe(true);
  expect(rec.timeoutSeconds).toBe(90);
  expect(rec.args).toEqual({ planId: "plan-123" });

  const login = parseCliArgs(
    ["login-start", "--qr-out", "/tmp/qr.png", "--qr-ascii"],
    {},
  );
  expect(login.toolName).toBe("steam_login_start");
  expect(login.qrOut).toBe("/tmp/qr.png");
  expect(login.qrAscii).toBe(true);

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
    { STEAM_CONNECTOR_TOKEN: "tok" },
  );
  expect(list.toolName).toBe("steam_prepare_listing");
  expect(list.args).toEqual({
    marketHashName: "Recoil Case",
    quantity: 3,
    buyerPaysCents: 185,
    assetIds: ["11", "22"],
  });

  const raw = parseCliArgs(
    ["call", "steam_fee_calculate", '{"buyerPaysCents":100}'],
    {
      STEAM_CONNECTOR_TOKEN: "tok",
    },
  );
  expect(raw.toolName).toBe("steam_fee_calculate");
  expect(raw.args).toEqual({ buyerPaysCents: 100 });
});

test("fee runs completely offline without server or token", async () => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(["fee", "555"], {
    env: {},
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
  });
  expect(code).toBe(0);
  expect(err).toEqual([]);
  expect(JSON.parse(out.join("\n"))).toMatchObject({
    sellerReceivesCents: 483,
    exact: true,
  });
});

test("saveQrImage writes base64 PNG and renderQrAscii produces terminal QR", async () => {
  const dir = mkdtempSync(join(tmpdir(), "steam-qr-"));
  const target = join(dir, "login.png");
  try {
    const payload = Buffer.from("fake-png-bytes").toString("base64");
    const saved = saveQrImage(
      [{ type: "image", mimeType: "image/png", data: payload }],
      target,
    );
    expect(saved).toBe(target);
    expect(readFileSync(target).toString("utf8")).toBe("fake-png-bytes");

    const ascii = await renderQrAscii("https://s.team/q/1/2");
    expect(ascii.length).toBeGreaterThan(20);
    expect(ascii).toContain("\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("formatTable renders readable tables for inventory, listings, trades, and plans", () => {
  const inv = formatTable("steam_inventory", [
    { assetId: "12345", market_hash_name: "Recoil Case", marketable: 1 },
    { assetId: "12346", market_hash_name: "Locked Case", marketable: 0 },
  ]);
  expect(inv).toContain("ASSET_ID");
  expect(inv).toContain("Recoil Case");
  expect(inv).toContain("yes");
  expect(inv).toContain("no");

  const listings = formatTable("steam_my_listings", {
    rows: [{ listingId: "99", name: "Recoil Case", buyerPaysCents: 185 }],
  });
  expect(listings).toContain("LISTING_ID");
  expect(listings).toContain("¥1.85");

  const trades = formatTable("steam_trade_history", {
    rows: [
      {
        event: "sold",
        date: "2026-12-27",
        name: "Recoil Case",
        amountCents: 158,
      },
    ],
  });
  expect(trades).toContain("sold");
  expect(trades).toContain("¥1.58");

  const plans = formatTable("steam_pending_plans", [
    { id: "p-1", status: "pending", expiresAt: "2026-12-27T12:00:00Z" },
  ]);
  expect(plans).toContain("PLAN_ID");
  expect(plans).toContain("p-1");
});

test("doctor reports healthy checks against a live test server", async () => {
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
    const parsed = parseCliArgs(["doctor", "--url", url, "--token", token], {});
    const mockFetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      if (String(input).includes("steamcommunity.com")) {
        return new Response(null, { status: 200 });
      }
      return fetch(input, init);
    }) as typeof fetch;

    const report = await runDoctor(
      parsed,
      { STEAM_CONNECTOR_TOKEN: token },
      mockFetch,
    );
    const byName = Object.fromEntries(report.checks.map((c) => [c.name, c]));
    expect(byName.bun?.ok).toBe(true);
    expect(byName.token?.ok).toBe(true);
    expect(byName.server?.ok).toBe(true);
    expect(byName.steam_network?.ok).toBe(true);
    expect(byName.session?.detail).toContain("no Steam session attached");
  } finally {
    await server.stop(true);
  }
});

test("CLI --local runs in-process without HTTP server using shared auth and scopes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "steam-cli-local-"));
  const dbPath = join(dir, "test.sqlite");
  try {
    const app = new App({
      name: "steam-market-connector",
      version: "0.1.8",
      host: "127.0.0.1",
      port: 0,
      dbPath,
    });
    const reader = app.users.createUser({ name: "reader" });
    const readerToken = app.users.createToken(reader.id, {
      scopes: "read",
    }).token;
    app.db.close();

    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(["--local", "--token", readerToken, "status"], {
      env: { STEAM_MCP_DB: dbPath },
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
    });
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(JSON.parse(out.join("\n")).user.name).toBe("reader");

    // Scope enforcement still applies in zero-server --local mode.
    out.length = 0;
    err.length = 0;
    const denied = await runCli(
      [
        "--local",
        "--token",
        readerToken,
        "prepare-listing",
        "--asset-id",
        "1",
        "--buyer-pays-cents",
        "555",
      ],
      {
        env: { STEAM_MCP_DB: dbPath },
        stdout: (s) => out.push(s),
        stderr: (s) => err.push(s),
      },
    );
    expect(denied).toBe(1);
    expect(err.join("\n")).toContain("trade scope");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
    expect(JSON.parse(out.join("\n"))).toMatchObject({
      sellerReceivesCents: 483,
      exact: true,
    });
  } finally {
    await server.stop(true);
  }
});

test("local doctor separates reachable network from HTTP 404 without probing a server", async () => {
  const env = { STEAM_MCP_DB: ":memory:", STEAM_CONNECTOR_SESSION_KEY: "test" };
  const report = await runDoctor(
    parseCliArgs(["doctor"], env),
    env,
    (async () =>
      new Response(null, { status: 404 })) as unknown as typeof fetch,
  );
  const checks = Object.fromEntries(report.checks.map((c) => [c.name, c.ok]));
  expect(checks.server).toBeUndefined();
  expect(checks.steam_network).toBe(true);
  expect(checks.steam_market).toBe(false);
});

test("doctor checks single CLI entrypoint and warns on duplicate PATH entries", async () => {
  const dir = mkdtempSync(join(tmpdir(), "steam-doctor-bin-"));
  const localBin = join(dir, ".local", "bin");
  const bunBin = join(dir, ".bun", "bin");
  const expected = join(localBin, "steam-market");
  const duplicate = join(bunBin, "steam-market");
  try {
    mkdirSync(localBin, { recursive: true });
    mkdirSync(bunBin, { recursive: true });
    writeFileSync(expected, "#!/bin/sh\n");
    chmodSync(expected, 0o755);

    const mockFetch = (async () =>
      new Response(null, { status: 200 })) as unknown as typeof fetch;

    const singleEnv = {
      HOME: dir,
      PATH: `${localBin}:/usr/bin:/bin`,
      STEAM_MCP_DB: ":memory:",
      STEAM_CONNECTOR_SESSION_KEY: "test",
    };
    const single = await runDoctor(
      parseCliArgs(["doctor"], singleEnv),
      singleEnv,
      mockFetch,
    );
    expect(single.expectedBin).toBe(expected);
    expect(single.binPaths).toEqual([expected]);
    expect(single.warnings).toEqual([]);
    expect(single.checks.find((c) => c.name === "cli_entrypoint")?.ok).toBe(
      true,
    );

    writeFileSync(duplicate, "#!/bin/sh\n");
    chmodSync(duplicate, 0o755);
    const dupEnv = {
      HOME: dir,
      PATH: `${localBin}:${bunBin}:/usr/bin:/bin`,
      STEAM_MCP_DB: ":memory:",
      STEAM_CONNECTOR_SESSION_KEY: "test",
    };
    const dup = await runDoctor(
      parseCliArgs(["doctor"], dupEnv),
      dupEnv,
      mockFetch,
    );
    expect(dup.binPaths).toEqual([expected, duplicate]);
    expect(dup.warnings.length).toBeGreaterThan(0);
    expect(dup.warnings[0]).toContain("multiple steam-market entries");
    expect(dup.checks.find((c) => c.name === "cli_entrypoint")?.ok).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
