import { PublicSteamClient, type StoreGameItem } from "./public-client";

export type { StoreGameItem };

export interface AccountHistoryRow {
  date: string;
  item: string;
  type: string;
  total: string;
  balance: string;
}

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** Search Steam Store game prices via PublicSteamClient (official public JSON API). */
export async function searchStoreGames(
  term: string,
  options: { cc?: string; language?: string; limit?: number } = {},
  http: typeof fetch = fetch,
): Promise<StoreGameItem[]> {
  return new PublicSteamClient(http).searchGames(term, options);
}

function stripTags(s: string): string {
  return s
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseAccountHistory(
  html: string,
  limit = 25,
): AccountHistoryRow[] {
  const rows: AccountHistoryRow[] = [];
  const matches = html.matchAll(
    /<tr[^>]*class="[^"]*wallet_table_row[^"]*"[^>]*>([\s\S]*?)<\/tr>/gi,
  );
  for (const m of matches) {
    const tr = m[1]!;
    const cell = (cls: string) => {
      const cm = tr.match(
        new RegExp(`class="[^"]*${cls}[^"]*"[^>]*>([\\s\\S]*?)<\\/td>`, "i"),
      );
      return stripTags(cm?.[1] ?? "");
    };
    rows.push({
      date: cell("wht_date"),
      item: cell("wht_items"),
      type: cell("wht_type"),
      total: cell("wht_total"),
      balance: cell("wht_wallet_balance"),
    });
    if (rows.length >= limit) break;
  }
  return rows;
}

/** Store pages self-redirect forever unless Steam_Language is present. */
export function storeCookieHeader(cookie: string): string {
  return /Steam_Language=/i.test(cookie)
    ? cookie
    : `${cookie}; Steam_Language=schinese`;
}

export async function fetchAccountHistory(
  cookie: string,
  options: { limit?: number } = {},
  http: typeof fetch = fetch,
): Promise<AccountHistoryRow[]> {
  const res = await http("https://store.steampowered.com/account/history/", {
    headers: {
      Cookie: storeCookieHeader(cookie),
      "User-Agent": BROWSER_UA,
      "accept-encoding": "identity",
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Steam account history HTTP ${res.status}`);
  return parseAccountHistory(await res.text(), options.limit ?? 25);
}
