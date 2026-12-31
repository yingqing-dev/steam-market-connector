import { id } from "./validation";

export type Identity = { steamId: string; cookie: string };

// Extract only the Steam Community cookies from the auth library's cookie list.
export function communityIdentity(
  steamId: string,
  cookies: string[],
): Identity {
  const values = new Map<string, string>();
  for (const raw of cookies) {
    if (!/;\s*Domain=\.?steamcommunity\.com\s*(?:;|$)/i.test(raw)) continue;
    const [, key, value] =
      /^(steamLoginSecure|sessionid)=([^;\s]+)/.exec(raw) ?? [];
    if (key && value) values.set(key, value);
  }
  const login = values.get("steamLoginSecure"),
    sid = values.get("sessionid");
  if (
    !login ||
    !sid ||
    (!login.startsWith(id(steamId, "SteamID") + "%7C%7C") &&
      !login.startsWith(steamId + "||"))
  )
    throw Error("Steam did not issue a matching community session");
  return {
    steamId,
    cookie: "steamLoginSecure=" + login + "; sessionid=" + sid,
  };
}

/**
 * Extract the optional store.steampowered.com cookies for account/history reads.
 * Steam_Language is required to avoid a 302 self-redirect loop on store pages.
 */
export function storeIdentity(
  steamId: string,
  cookies: string[],
): string | undefined {
  const values = new Map<string, string>();
  for (const raw of cookies) {
    if (!/;\s*Domain=\.?store\.steampowered\.com\s*(?:;|$)/i.test(raw))
      continue;
    const [, key, value] =
      /^(steamLoginSecure|sessionid|Steam_Language)=([^;\s]+)/.exec(raw) ?? [];
    if (key && value) values.set(key, value);
  }
  const login = values.get("steamLoginSecure");
  const sid = values.get("sessionid");
  if (!login || !sid) return undefined;
  if (
    !login.startsWith(id(steamId, "SteamID") + "%7C%7C") &&
    !login.startsWith(steamId + "||")
  ) {
    return undefined;
  }
  return `steamLoginSecure=${login}; sessionid=${sid}; Steam_Language=${values.get("Steam_Language") ?? "schinese"}`;
}
