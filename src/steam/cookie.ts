import type { Identity } from "./login";
import { hasAsciiControl } from "../ascii";

const COOKIE_LIMIT = 32768;

export function parseCookie(cookie: string | undefined, key: string) {
  if (!cookie) return undefined;
  return cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(key + "="))
    ?.slice(key.length + 1);
}

export function sessionIdFromCookie(cookie: string | undefined) {
  return parseCookie(cookie, "sessionid");
}

// Accept a locally supplied Steam Community cookie header. Only the two
// cookies needed for the market session are retained.
export function parseCommunitySession(raw: string): Identity {
  if (
    typeof raw !== "string" ||
    raw.length > COOKIE_LIMIT ||
    hasAsciiControl(raw)
  )
    throw Error("Invalid session input");
  const fields = new Map<string, string>();
  for (const pair of raw
    .trim()
    .replace(/^cookie:\s*/i, "")
    .split(";")) {
    const i = pair.indexOf("=");
    if (i === -1) continue;
    const key = pair.slice(0, i).trim();
    if (key !== "steamLoginSecure" && key !== "sessionid") continue;
    const value = pair.slice(i + 1).trim();
    if (fields.has(key) || !/^[\x21-\x7e]+$/.test(value))
      throw Error("Ambiguous or missing Steam cookie");
    fields.set(key, value);
  }
  const login = fields.get("steamLoginSecure");
  const sid = fields.get("sessionid");
  const steamId = login?.match(/^(\d{17})(?:%7c%7c|\|\|).+$/i)?.[1];
  if (!steamId || !login) throw Error("Missing Steam Community credentials");
  return {
    steamId,
    cookie: "steamLoginSecure=" + login + (sid ? "; sessionid=" + sid : ""),
  };
}

// The market doesn't always expose sessionid in the browser's persistent
// cookie store. Steam mints one on a normal community request, so a
// steamLoginSecure-only session can be completed server-side.
export async function completeSessionId(
  identity: Identity,
  http: typeof fetch = fetch,
): Promise<Identity> {
  if (sessionIdFromCookie(identity.cookie)) return identity;
  const login = parseCookie(identity.cookie, "steamLoginSecure");
  if (!login) throw Error("Missing Steam Community credentials");
  const response = await http("https://steamcommunity.com/", {
    redirect: "manual",
    headers: {
      accept: "text/html",
      "user-agent": "Mozilla/5.0",
      cookie: "steamLoginSecure=" + login,
    },
    signal: AbortSignal.timeout(15000),
  });
  const headers = response.headers as Headers & {
    getSetCookie?: () => string[];
  };
  const setCookie =
    headers.getSetCookie?.().join("; ") ??
    response.headers.get("set-cookie") ??
    "";
  const sid = setCookie.match(/(?:^|;\s*)sessionid=([^;]+)/)?.[1];
  if (response.status !== 200 || !sid)
    throw Error("Steam did not issue a community session id");
  return {
    steamId: identity.steamId,
    cookie: "steamLoginSecure=" + login + "; sessionid=" + sid,
  };
}
