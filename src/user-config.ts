import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface UserConfig {
  /** Optional proxy URL for Steam requests only (e.g. http://127.0.0.1:7890). Default: off. */
  proxy?: string;
  /** Optional default Server MCP URL. */
  url?: string;
  /** Optional AES-256-GCM key for encrypted SQLite session persistence. */
  sessionKey?: string;
  /** Default to zero-daemon in-process CLI mode when true. */
  local?: boolean;
}

export function configDir(
  env: Record<string, string | undefined> = process.env,
): string {
  const base = env.XDG_CONFIG_HOME || join(env.HOME ?? homedir(), ".config");
  return join(base, "steam-market-connector");
}

export function configFilePath(
  env: Record<string, string | undefined> = process.env,
): string {
  return join(configDir(env), "config.json");
}

export function validateProxyUrl(proxy: string): string {
  let parsed: URL;
  try {
    parsed = new URL(proxy);
  } catch {
    throw new Error(
      `Invalid proxy URL "${proxy}". Expected e.g. http://127.0.0.1:7890`,
    );
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error(
      `Unsupported proxy protocol "${parsed.protocol}". Use http:// or https:// proxy URL.`,
    );
  }
  return proxy;
}

/** Redact any embedded credentials before displaying a proxy URL in logs/errors. */
export function redactProxy(proxy?: string): string | undefined {
  if (!proxy) return undefined;
  try {
    const u = new URL(proxy);
    if (u.username || u.password) {
      u.username = "***";
      u.password = "***";
    }
    return u.toString().replace(/\/$/, "");
  } catch {
    return "<invalid-proxy>";
  }
}

export function loadUserConfig(
  env: Record<string, string | undefined> = process.env,
): UserConfig {
  const file = configFilePath(env);
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e: unknown) {
    if ((e as { code?: string })?.code === "ENOENT") return {};
    throw new Error(
      `Failed to read ${file}: ${e instanceof Error ? e.message : String(e)}`,
      { cause: e },
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`Invalid JSON in ${file}`, { cause: e });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Expected a JSON object in ${file}`);
  }
  const obj = parsed as Record<string, unknown>;
  const cfg: UserConfig = {};
  if (typeof obj.proxy === "string" && obj.proxy.trim()) {
    cfg.proxy = validateProxyUrl(obj.proxy.trim());
  }
  if (typeof obj.url === "string" && obj.url.trim()) {
    cfg.url = obj.url.trim();
  }
  if (typeof obj.sessionKey === "string" && obj.sessionKey.trim()) {
    cfg.sessionKey = obj.sessionKey.trim();
  }
  if (typeof obj.local === "boolean") {
    cfg.local = obj.local;
  }
  return cfg;
}

export function formatNetworkError(
  error: unknown,
  context: { url: string; proxy?: string; local: boolean },
): string {
  const msg = error instanceof Error ? error.message : String(error);
  const proxyInfo = context.proxy
    ? `active proxy: ${redactProxy(context.proxy)}`
    : "proxy: disabled (direct)";

  if (/429/.test(msg)) {
    return `Steam rate-limited the request (HTTP 429). Wait briefly or use the order book ('steam-market book <name>') instead. [${proxyInfo}]`;
  }
  if (/ECONNREFUSED|Unable to connect|fetch failed/i.test(msg)) {
    if (context.local) {
      return `Network request failed (${msg}). Check internet/proxy reachability to steamcommunity.com or set "proxy" in config.json / --proxy. [${proxyInfo}]`;
    }
    return `Cannot reach server at ${context.url}. Start it with "bun run start", pass --url, or use --local for zero-daemon mode. [${proxyInfo}]`;
  }
  if (/timeout|aborted/i.test(msg)) {
    return `Network request timed out (${msg}). Steam or the proxy may be slow/unreachable. [${proxyInfo}]`;
  }
  return msg;
}

// Only local CLI mode opts into discovery. Server keys stay explicit.
export function localSessionKey(
  env: Record<string, string | undefined>,
  configured?: string,
) {
  if (configured !== undefined) return configured;
  const path = join(configDir(env), "session.key");
  try {
    const st = lstatSync(path);
    if (
      !st.isFile() ||
      (process.platform !== "win32" &&
        ((st.mode & 0o077) !== 0 || st.uid !== process.getuid?.()))
    )
      throw Error();
    const key = readFileSync(path, "utf8").trim();
    if (!key) throw Error();
    return key;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw Error(
      "Check session.key ownership, permissions (0600) and contents",
      { cause: e },
    );
  }
}
