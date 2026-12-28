import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import {
  formatNetworkError,
  loadUserConfig,
  redactProxy,
  validateProxyUrl,
} from "../src/user-config";

test("loadUserConfig returns empty object when config.json is absent", () => {
  const dir = mkdtempSync(join(tmpdir(), "steam-cfg-"));
  try {
    expect(loadUserConfig({ XDG_CONFIG_HOME: dir })).toEqual({});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadUserConfig parses proxy, url, sessionKey, and local", () => {
  const dir = mkdtempSync(join(tmpdir(), "steam-cfg-"));
  try {
    const appDir = join(dir, "steam-market-connector");
    Bun.spawnSync(["mkdir", "-p", appDir]);
    writeFileSync(
      join(appDir, "config.json"),
      JSON.stringify({
        proxy: "http://127.0.0.1:7890",
        url: "http://127.0.0.1:9000/mcp",
        sessionKey: "secret-key",
        local: true,
      }),
    );
    expect(loadUserConfig({ XDG_CONFIG_HOME: dir })).toEqual({
      proxy: "http://127.0.0.1:7890",
      url: "http://127.0.0.1:9000/mcp",
      sessionKey: "secret-key",
      local: true,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("validateProxyUrl rejects invalid protocols and redactProxy hides credentials", () => {
  expect(validateProxyUrl("http://127.0.0.1:7890")).toBe(
    "http://127.0.0.1:7890",
  );
  expect(() => validateProxyUrl("ftp://127.0.0.1:21")).toThrow(
    "Unsupported proxy protocol",
  );
  expect(() => validateProxyUrl("not-a-url")).toThrow("Invalid proxy URL");
  expect(redactProxy("http://alice:secret@127.0.0.1:7890")).toBe(
    "http://***:***@127.0.0.1:7890",
  );
});

test("formatNetworkError distinguishes 429, unreachable, and timeout with proxy context", () => {
  expect(
    formatNetworkError(new Error("Steam HTTP 429"), {
      url: "http://127.0.0.1:8787/mcp",
      proxy: "http://127.0.0.1:7890",
      local: true,
    }),
  ).toContain("rate-limited");

  expect(
    formatNetworkError(new Error("ECONNREFUSED"), {
      url: "http://127.0.0.1:8787/mcp",
      local: false,
    }),
  ).toContain("bun run start");

  expect(
    formatNetworkError(new Error("ECONNREFUSED"), {
      url: "http://127.0.0.1:8787/mcp",
      proxy: "http://alice:pw@127.0.0.1:7890",
      local: true,
    }),
  ).toContain("***:***");

  expect(
    formatNetworkError(new Error("Request timed out"), {
      url: "http://127.0.0.1:8787/mcp",
      local: true,
    }),
  ).toContain("timed out");
});

import { chmodSync, mkdirSync } from "node:fs";
import { localSessionKey, configDir } from "../src/user-config";
test("local key discovery honors configured secrets and rejects unsafe files", () => {
  const dir = mkdtempSync(join(tmpdir(), "steam-key-"));
  try {
    const env = { XDG_CONFIG_HOME: dir };
    expect(localSessionKey(env)).toBeUndefined();
    mkdirSync(configDir(env));
    const file = join(configDir(env), "session.key");
    writeFileSync(file, "example\n", { mode: 0o600 });
    expect(localSessionKey(env)).toBe("example");
    expect(localSessionKey(env, "explicit")).toBe("explicit");
    if (process.platform !== "win32") {
      chmodSync(file, 0o644);
      expect(() => localSessionKey(env)).toThrow("0600");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
