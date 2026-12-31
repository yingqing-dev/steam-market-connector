export interface StoreGameItem {
  id: number;
  name: string;
  currency?: string;
  priceCents?: number;
  priceFormatted?: string;
  storeUrl: string;
}

export interface GameDetails {
  appId: number;
  name: string;
  isFree: boolean;
  currency?: string;
  initialCents?: number;
  finalCents?: number;
  discountPercent?: number;
  priceFormatted?: string;
  developers: string[];
  publishers: string[];
  releaseDate?: string;
  type?: string;
  shortDescription?: string;
  simplifiedChinese: boolean;
  controllerSupport: "full" | "partial" | "none";
  minimumRequirements?: string;
  storeUrl: string;
}

export interface FeaturedItem {
  id: number;
  name: string;
  discountPercent: number;
  currency?: string;
  finalCents?: number;
  priceFormatted?: string;
}

function stripHtml(value: string): string {
  return value
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatCents(
  cents: number | undefined,
  currency: string | undefined,
): string | undefined {
  if (cents === undefined) return undefined;
  if (cents === 0) return "Free";
  const sym =
    currency === "CNY"
      ? "¥"
      : currency === "USD"
        ? "$"
        : currency === "EUR"
          ? "€"
          : "";
  return `${sym}${(cents / 100).toFixed(2)}`;
}

/**
 * Unauthenticated (zero-cookie) Steam public JSON API client.
 * Prefer this client whenever login state is not required; keep account actions in DirectMarket.
 */
export class PublicSteamClient {
  constructor(private readonly http: typeof fetch = fetch) {}

  private async getJson<T>(url: string, label: string): Promise<T> {
    const res = await this.http(url, {
      headers: { "accept-encoding": "identity" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`${label} HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  async searchGames(
    term: string,
    options: { cc?: string; language?: string; limit?: number } = {},
  ): Promise<StoreGameItem[]> {
    const q = term.trim();
    if (!q) throw new Error("Search term cannot be empty");
    const cc = options.cc ?? "CN";
    const lang = options.language ?? "schinese";
    const limit = Math.max(1, Math.min(options.limit ?? 10, 25));
    const url =
      `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(q)}` +
      `&l=${encodeURIComponent(lang)}&cc=${encodeURIComponent(cc)}`;
    const data = await this.getJson<{
      items?: Array<{
        id: number;
        name: string;
        price?: { currency?: string; final?: number };
      }>;
    }>(url, "Steam storesearch");
    return (data.items ?? []).slice(0, limit).map((item) => ({
      id: item.id,
      name: item.name,
      currency: item.price?.currency,
      priceCents:
        typeof item.price?.final === "number" ? item.price.final : undefined,
      priceFormatted: formatCents(item.price?.final, item.price?.currency),
      storeUrl: `https://store.steampowered.com/app/${item.id}/`,
    }));
  }

  async getGameDetails(
    appId: number,
    options: { cc?: string; language?: string } = {},
  ): Promise<GameDetails> {
    const cc = options.cc ?? "CN";
    const lang = options.language ?? "schinese";
    const url =
      `https://store.steampowered.com/api/appdetails?appids=${appId}` +
      `&cc=${encodeURIComponent(cc)}&l=${encodeURIComponent(lang)}`;
    const data = await this.getJson<
      Record<
        string,
        {
          success?: boolean;
          data?: {
            name?: string;
            type?: string;
            is_free?: boolean;
            short_description?: string;
            developers?: string[];
            publishers?: string[];
            release_date?: { date?: string };
            supported_languages?: string;
            controller_support?: string;
            pc_requirements?: { minimum?: string };
            price_overview?: {
              currency?: string;
              initial?: number;
              final?: number;
              discount_percent?: number;
              final_formatted?: string;
            };
          };
        }
      >
    >(url, "Steam appdetails");
    const entry = data[String(appId)];
    if (!entry?.success || !entry.data) {
      throw new Error(
        `Steam app ${appId} not found or unavailable in region ${cc}`,
      );
    }
    const d = entry.data;
    const po = d.price_overview;
    const languages = d.supported_languages ?? "";
    const minimum = stripHtml(d.pc_requirements?.minimum ?? "").slice(0, 600);
    return {
      appId,
      name: d.name ?? String(appId),
      isFree: Boolean(d.is_free),
      currency: po?.currency,
      initialCents: po?.initial,
      finalCents: po?.final,
      discountPercent: po?.discount_percent,
      priceFormatted: po?.final_formatted ?? (d.is_free ? "Free" : undefined),
      developers: d.developers ?? [],
      publishers: d.publishers ?? [],
      releaseDate: d.release_date?.date,
      type: d.type,
      shortDescription: d.short_description,
      simplifiedChinese:
        languages.includes("简体中文") ||
        languages.includes("Simplified Chinese"),
      controllerSupport:
        d.controller_support === "full" || d.controller_support === "partial"
          ? d.controller_support
          : "none",
      minimumRequirements: minimum || undefined,
      storeUrl: `https://store.steampowered.com/app/${appId}/`,
    };
  }

  async getFeatured(
    options: {
      cc?: string;
      language?: string;
      category?: "specials" | "top_sellers";
    } = {},
  ): Promise<FeaturedItem[]> {
    const cc = options.cc ?? "CN";
    const lang = options.language ?? "schinese";
    const category = options.category ?? "specials";
    const url =
      `https://store.steampowered.com/api/featuredcategories?cc=${encodeURIComponent(cc)}` +
      `&l=${encodeURIComponent(lang)}`;
    const data = await this.getJson<
      Record<
        string,
        {
          items?: Array<{
            id: number;
            name: string;
            discount_percent?: number;
            currency?: string;
            final_price?: number;
          }>;
        }
      >
    >(url, "Steam featuredcategories");
    const items = data[category]?.items ?? [];
    return items.slice(0, 20).map((it) => ({
      id: it.id,
      name: it.name,
      discountPercent: it.discount_percent ?? 0,
      currency: it.currency,
      finalCents: it.final_price,
      priceFormatted: formatCents(it.final_price, it.currency),
    }));
  }

  async getPlayerCount(
    appId: number,
  ): Promise<{ appId: number; playerCount: number }> {
    const url = `https://api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1/?appid=${appId}`;
    const data = await this.getJson<{
      response?: { player_count?: number; result?: number };
    }>(url, "Steam GetNumberOfCurrentPlayers");
    if (typeof data.response?.player_count !== "number") {
      throw new Error(`Player count unavailable for app ${appId}`);
    }
    return { appId, playerCount: data.response.player_count };
  }
}
