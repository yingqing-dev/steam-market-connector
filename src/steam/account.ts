export interface WalletBalance {
  currency: string;
  balanceCents: number;
  formatted: string;
  source: "market_page";
}

export interface TradeOfferRow {
  date: string;
  time: string;
  description: string;
  partner?: string;
  received: boolean;
  sent: boolean;
  snippet: string;
}

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function stripHtml(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseWalletBalance(html: string): WalletBalance {
  // 1. New Steam market SPA embeds `"View my wallet: <1>¥35.49</1>"`
  const labelMatch = html.match(
    /View my wallet:\s*(?:\\u003c[^>]*\\u003e|<[^>]*>)*\s*([¥$€£])\s*([0-9][0-9,]*\.\d{2})/i,
  );
  if (labelMatch) {
    const symbol = labelMatch[1]!;
    const rawNum = labelMatch[2]!.replace(/,/g, "");
    const currency =
      symbol === "¥"
        ? "CNY"
        : symbol === "$"
          ? "USD"
          : symbol === "€"
            ? "EUR"
            : "GBP";
    return {
      currency,
      balanceCents: Math.round(Number(rawNum) * 100),
      formatted: `${symbol}${rawNum}`,
      source: "market_page",
    };
  }

  // 2. Classic `g_rgWalletInfo = {...}` fallback
  const infoMatch = html.match(/g_rgWalletInfo\s*=\s*(\{[^;]+\})/);
  if (infoMatch) {
    const info = JSON.parse(infoMatch[1]!) as {
      wallet_balance?: string | number;
      wallet_currency?: number;
    };
    const cents = Number(info.wallet_balance);
    if (Number.isFinite(cents)) {
      const currency =
        info.wallet_currency === 23
          ? "CNY"
          : info.wallet_currency === 1
            ? "USD"
            : String(info.wallet_currency ?? "UNKNOWN");
      const symbol = currency === "CNY" ? "¥" : currency === "USD" ? "$" : "";
      return {
        currency,
        balanceCents: Math.round(cents),
        formatted: `${symbol}${(cents / 100).toFixed(2)}`,
        source: "market_page",
      };
    }
  }

  throw new Error(
    "Could not find Steam wallet balance in the market page response.",
  );
}

export function parseTradeOffers(
  html: string,
  options: { search?: string } = {},
): TradeOfferRow[] {
  const blocks = html.split(/class="tradehistoryrow"/).slice(1);
  const needle = options.search?.trim().toLowerCase();
  const rows: TradeOfferRow[] = [];

  for (const block of blocks) {
    if (needle && !block.toLowerCase().includes(needle)) continue;
    const dateM = block.match(/class="tradehistory_date">([^<]+)/);
    const timeM = block.match(/class="tradehistory_timestamp">([^<]+)/);
    const descM = block.match(
      /class="tradehistory_event_description">([\s\S]*?)<\/div>/,
    );
    const date = stripHtml(dateM?.[1] ?? "");
    const time = stripHtml(timeM?.[1] ?? "");
    const description = stripHtml(descM?.[1] ?? "");
    const partnerM = description.match(/traded with\s+"([^"]+)"/i);
    const received = /class="tradehistory_items_plusminus">\+/.test(block);
    const sent = /class="tradehistory_items_plusminus">-/.test(block);
    rows.push({
      date,
      time,
      description,
      partner: partnerM?.[1],
      received,
      sent,
      snippet: description,
    });
  }
  return rows;
}

export async function fetchWalletBalance(
  cookie: string,
  http: typeof fetch = fetch,
): Promise<WalletBalance> {
  const res = await http("https://steamcommunity.com/market/?l=english", {
    headers: {
      Cookie: cookie,
      "User-Agent": BROWSER_UA,
      "accept-encoding": "identity",
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Steam wallet page HTTP ${res.status}`);
  return parseWalletBalance(await res.text());
}

export async function fetchTradeOffers(
  cookie: string,
  options: { search?: string } = {},
  http: typeof fetch = fetch,
): Promise<TradeOfferRow[]> {
  const res = await http(
    "https://steamcommunity.com/my/tradehistory/?l=english",
    {
      headers: {
        Cookie: cookie,
        "User-Agent": BROWSER_UA,
        "accept-encoding": "identity",
      },
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!res.ok) throw new Error(`Steam trade history page HTTP ${res.status}`);
  return parseTradeOffers(await res.text(), options);
}
