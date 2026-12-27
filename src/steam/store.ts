export interface StoreGameItem {
  id: number;
  name: string;
  currency?: string;
  priceCents?: number;
  priceFormatted?: string;
  storeUrl: string;
}

export interface AccountHistoryRow {
  date: string;
  item: string;
  type: string;
  total: string;
  balance: string;
}

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** Search Steam Store game prices via the official public JSON API (no login needed). */
export async function searchStoreGames(
  term: string,
  options: { cc?: string; language?: string; limit?: number } = {},
  http: typeof fetch = fetch,
): Promise<StoreGameItem[]> {
  const q = term.trim();
  if (!q) throw new Error("Search term cannot be empty");
  const cc = options.cc ?? "CN";
  const lang = options.language ?? "schinese";
  const limit = Math.max(1, Math.min(options.limit ?? 10, 25));
  const url =
    `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(q)}` +
    `&l=${encodeURIComponent(lang)}&cc=${encodeURIComponent(cc)}`;
  const res = await http(url, {
    headers: { "accept-encoding": "identity" },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Steam storesearch HTTP ${res.status}`);
  const data = (await res.json()) as {
    items?: Array<{
      id: number;
      name: string;
      price?: { currency?: string; final?: number };
    }>;
  };
  return (data.items ?? []).slice(0, limit).map((item) => {
    const cents = typeof item.price?.final === "number" ? item.price.final : undefined;
    const currency = item.price?.currency;
    const sym = currency === "CNY" ? "¥" : currency === "USD" ? "$" : "";
    return {
      id: item.id,
      name: item.name,
      currency,
      priceCents: cents,
      priceFormatted:
        cents !== undefined
          ? cents === 0
            ? "Free"
            : `${sym}${(cents / 100).toFixed(2)}`
          : undefined,
      storeUrl: `https://store.steampowered.com/app/${item.id}/`,
    };
  });
}

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}

export function parseAccountHistory(html: string, limit = 25): AccountHistoryRow[] {
  const rows: AccountHistoryRow[] = [];
  const matches = html.matchAll(/<tr[^>]*class="[^"]*wallet_table_row[^"]*"[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const m of matches) {
    const tr = m[1]!;
    const cell = (cls: string) => {
      const cm = tr.match(new RegExp(`class="[^"]*${cls}[^"]*"[^>]*>([\\s\\S]*?)<\\/td>`, "i"));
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

export async function fetchAccountHistory(
  cookie: string,
  options: { limit?: number } = {},
  http: typeof fetch = fetch,
): Promise<AccountHistoryRow[]> {
  const res = await http("https://store.steampowered.com/account/history/", {
    headers: {
      Cookie: cookie,
      "User-Agent": BROWSER_UA,
      "accept-encoding": "identity",
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Steam account history HTTP ${res.status}`);
  return parseAccountHistory(await res.text(), options.limit ?? 25);
}
