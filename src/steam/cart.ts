import { storeCookieHeader } from "./store";

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const STEAM_CHECKOUT_URL =
  "https://checkout.steampowered.com/checkout/?accountcart=1";

export interface CartLineItem {
  lineItemId: string;
  packageId: number;
  name?: string;
  priceCents?: number;
  formattedPrice?: string;
}

export interface CartInfo {
  lineItems: CartLineItem[];
  subtotalCents: number;
  formattedSubtotal: string;
  currencyCode: number;
  isValid: boolean;
  checkoutUrl: string;
}

interface SsrQuery {
  queryKey?: unknown;
  state?: { data?: unknown };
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
  accountScoped = false,
): SsrQuery | undefined {
  return queries?.find(
    (q) =>
      Array.isArray(q.queryKey) &&
      q.queryKey[0] === name &&
      (!accountScoped || q.queryKey[1] === "account"),
  );
}

export function parseCart(html: string): CartInfo {
  const queries = readSsrQueries(html);
  const data = (findQuery(queries, "shopping_cart", true)?.state?.data ??
    {}) as {
    line_items?: Array<{
      line_item_id?: string;
      packageid?: number;
      is_valid?: boolean;
      price_when_added?: {
        amount_in_cents?: string;
        formatted_amount?: string;
      };
    }>;
    subtotal?: {
      amount_in_cents?: string;
      formatted_amount?: string;
      currency_code?: number;
    };
    is_valid?: boolean;
  };
  const itemsData = (findQuery(queries, "validate_checkout", true)?.state
    ?.data ?? {}) as {
    cart_items?: Array<{
      line_item_id?: string;
      store_item?: { name?: string };
    }>;
  };
  const names = new Map<string, string>();
  for (const item of itemsData.cart_items ?? []) {
    if (item.line_item_id && item.store_item?.name)
      names.set(item.line_item_id, item.store_item.name);
  }
  const lineItems = (data.line_items ?? [])
    .filter(
      (l): l is typeof l & { line_item_id: string; packageid: number } =>
        typeof l.line_item_id === "string" && typeof l.packageid === "number",
    )
    .map((l) => ({
      lineItemId: l.line_item_id,
      packageId: l.packageid,
      name: names.get(l.line_item_id),
      priceCents: l.price_when_added?.amount_in_cents
        ? Number(l.price_when_added.amount_in_cents)
        : undefined,
      formattedPrice: l.price_when_added?.formatted_amount,
    }));
  return {
    lineItems,
    subtotalCents: data.subtotal?.amount_in_cents
      ? Number(data.subtotal.amount_in_cents)
      : 0,
    formattedSubtotal: data.subtotal?.formatted_amount ?? "¥0.00",
    currencyCode: data.subtotal?.currency_code ?? 23,
    isValid: data.is_valid !== false,
    checkoutUrl: STEAM_CHECKOUT_URL,
  };
}

export function findPackageId(html: string): number | undefined {
  const m = /name="subid"\s+value="(\d+)"/i.exec(html);
  return m ? Number(m[1]) : undefined;
}

export async function fetchCart(
  cookie: string,
  http: typeof fetch = fetch,
): Promise<CartInfo> {
  const res = await http("https://store.steampowered.com/cart/", {
    headers: {
      Cookie: storeCookieHeader(cookie),
      "User-Agent": BROWSER_UA,
      "accept-encoding": "identity",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Steam cart HTTP ${res.status}`);
  return parseCart(await res.text());
}

export async function fetchAppPackageId(
  appId: number,
  cookie: string,
  http: typeof fetch = fetch,
): Promise<number | undefined> {
  const res = await http(`https://store.steampowered.com/app/${appId}/`, {
    headers: {
      Cookie: storeCookieHeader(cookie),
      "User-Agent": BROWSER_UA,
      "accept-encoding": "identity",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Steam app page HTTP ${res.status}`);
  return findPackageId(await res.text());
}

export async function addPackageToCart(
  cookie: string,
  sessionId: string,
  packageId: number,
  http: typeof fetch = fetch,
): Promise<{ success: boolean; itemCount: number }> {
  const body = new URLSearchParams({
    sessionid: sessionId,
    action: "add_to_cart",
    subid: String(packageId),
  });
  const res = await http("https://store.steampowered.com/cart/addtocart/", {
    method: "POST",
    headers: {
      Cookie: storeCookieHeader(cookie),
      "User-Agent": BROWSER_UA,
      "Content-Type": "application/x-www-form-urlencoded",
      "accept-encoding": "identity",
    },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Steam add to cart HTTP ${res.status}`);
  const data = (await res.json()) as {
    success?: boolean;
    itemcount?: number;
  };
  return {
    success: data.success === true,
    itemCount: typeof data.itemcount === "number" ? data.itemcount : 0,
  };
}
