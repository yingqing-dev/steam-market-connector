const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export interface OwnedGame {
  appId: number;
  name: string;
  playtimeMinutes: number;
  lastPlayedAt: number | null;
}

export interface WishlistItem {
  appId: number;
  name: string;
}

interface SsrQuery {
  queryKey?: unknown;
  state?: { data?: unknown };
}

interface RawGame {
  appid?: unknown;
  name?: unknown;
  playtime_forever?: unknown;
  rtime_last_played?: unknown;
}

function isRawGame(
  value: unknown,
): value is RawGame & { appid: number; name: string } {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as RawGame).appid === "number" &&
    typeof (value as RawGame).name === "string"
  );
}

function findGameArray(value: unknown, depth = 0): RawGame[] | null {
  if (!value || typeof value !== "object" || depth > 8) return null;
  if (Array.isArray(value)) {
    if (value.length > 0 && isRawGame(value[0])) return value as RawGame[];
    for (const item of value) {
      const found = findGameArray(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  for (const item of Object.values(value)) {
    const found = findGameArray(item, depth + 1);
    if (found) return found;
  }
  return null;
}

function normalizeGames(games: RawGame[]): OwnedGame[] {
  return games
    .filter(isRawGame)
    .map((g) => ({
      appId: g.appid,
      name: g.name,
      playtimeMinutes:
        typeof g.playtime_forever === "number" ? g.playtime_forever : 0,
      lastPlayedAt:
        typeof g.rtime_last_played === "number" && g.rtime_last_played > 0
          ? g.rtime_last_played
          : null,
    }))
    .sort(
      (a, b) =>
        b.playtimeMinutes - a.playtimeMinutes || a.name.localeCompare(b.name),
    );
}

function readSsrQueries(html: string): SsrQuery[] | null {
  const ssr = html.match(
    /<script type="application\/json" id="valve-ssr-data"[^>]*>([\s\S]*?)<\/script>/i,
  );
  if (!ssr?.[1]) return null;
  try {
    const data = JSON.parse(ssr[1]) as {
      renderContext?: { queryData?: unknown };
    };
    const queryData = data.renderContext?.queryData;
    if (typeof queryData !== "string") return null;
    return (JSON.parse(queryData) as { queries?: SsrQuery[] }).queries ?? null;
  } catch {
    return null;
  }
}

function findQuery(
  queries: SsrQuery[] | null,
  name: string,
): SsrQuery | undefined {
  return queries?.find(
    (q) => Array.isArray(q.queryKey) && q.queryKey[0] === name,
  );
}

export function parseOwnedGames(html: string): OwnedGame[] {
  const owned = findQuery(readSsrQueries(html), "OwnedGames");
  const games = owned && findGameArray(owned.state?.data);
  if (games) return normalizeGames(games);

  const legacy = html.match(/var\s+rgGames\s*=\s*(\[[\s\S]*?\])\s*;/);
  if (legacy?.[1]) {
    const games = JSON.parse(legacy[1]) as RawGame[];
    return normalizeGames(games);
  }
  return [];
}

export function parseWishlist(html: string): WishlistItem[] {
  const wishlist = findQuery(readSsrQueries(html), "WishlistSortedFiltered");
  const items = wishlist && findGameArray(wishlist.state?.data);
  return (items ?? [])
    .filter(isRawGame)
    .map((g) => ({ appId: g.appid, name: g.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function fetchOwnedGames(
  cookie: string,
  steamId: string,
  http: typeof fetch = fetch,
): Promise<OwnedGame[]> {
  const res = await http(
    `https://steamcommunity.com/profiles/${encodeURIComponent(steamId)}/games/?tab=all`,
    {
      headers: {
        Cookie: cookie,
        "User-Agent": BROWSER_UA,
        "accept-encoding": "identity",
      },
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (!res.ok) throw new Error(`Steam owned games HTTP ${res.status}`);
  return parseOwnedGames(await res.text());
}

export async function fetchWishlist(
  cookie: string,
  steamId: string,
  http: typeof fetch = fetch,
): Promise<WishlistItem[]> {
  const res = await http(
    `https://steamcommunity.com/profiles/${encodeURIComponent(steamId)}/wishlist/`,
    {
      headers: {
        Cookie: cookie,
        "User-Agent": BROWSER_UA,
        "accept-encoding": "identity",
      },
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (!res.ok) throw new Error(`Steam wishlist HTTP ${res.status}`);
  return parseWishlist(await res.text());
}
