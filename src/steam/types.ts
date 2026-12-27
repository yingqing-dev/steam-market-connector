export type SteamInventoryItem = {
  assetid: string;
  classid: string;
  instanceid: string;
  amount: string;
  appid: number;
  contextid: string;
  name: string;
  market_hash_name?: string;
  type?: string;
  icon_url?: string;
  marketable?: number;
  market_fee?: string;
  tradable?: number;
};
export type SteamPrice = {
  success: boolean;
  lowest_price?: string;
  median_price?: string;
  volume?: string;
};
export type Row = {
  currencyId?: number;
  page?: number;
  name: string;
  marketKey?: string;
  listingId?: string;
  date?: string;
  event: string;
  raw: string;
  buyerPaysCents?: number;
  sellerReceivesCents?: number;
  amountCents?: number;
  quantity?: number;
  currency?: string;
};
export type Page = {
  steamId: string;
  page: number;
  hasNext: boolean;
  rows: Row[];
};
export type Action = "sell" | "update" | "cancel";
export type Target = {
  action: Action;
  steamId: string;
  appId: number;
  contextId: string;
  assetId?: string;
  listingId?: string;
  page?: number;
  marketHashName: string;
  name: string;
  buyerPaysCents: number;
  currencyId?: number;
  previousBuyerPaysCents?: number;
  previousSellerReceivesCents?: number;
  currency: "CNY";
  quantity: 1;
};
export type Quote = Target & {
  sellerReceivesCents: number;
  source?: string;
  steamFeeCents?: number;
  publisherFeeCents?: number;
};
export type Outcome = {
  status: "accepted" | "awaiting_guard" | "unknown" | "rejected" | "verified";
  message?: string;
  listingId?: string;
};
export type MarketCalls = {
  account: [Record<string, never>, { steamId: string }];
  inventory: [
    { steamId: string; appId: number; contextId: string; start: string },
    InventoryResponse,
  ];
  history: [{ page: number }, Page];
  listings: [{ page: number }, Page];
  market_key: [
    { appId: number; marketHashName: string },
    { steamId: string; marketKey: string },
  ];
  book: [
    { appId: number; marketHashName: string },
    {
      currencyId: number;
      marketKey: string;
      asks: number[][];
      bids: number[][];
      currency: string;
      historyText?: string;
    },
  ];
  prices: [
    { appId: number; marketHashName: string },
    { success: boolean; prices: [string, number, string][]; currency?: string },
  ];
  preview: [
    Target,
    {
      sellerReceivesCents: number;
      buyerPaysCents: number;
      source?: string;
      steamFeeCents?: number;
      publisherFeeCents?: number;
    },
  ];
  execute: [Quote, Outcome];
};
export interface MarketTransport {
  readonly connected: boolean;
  call<K extends keyof MarketCalls>(
    method: K,
    params: MarketCalls[K][0],
  ): Promise<MarketCalls[K][1]>;
}
export type InventoryResponse = {
  success?: boolean | number;
  assets?: Array<Record<string, string>>;
  descriptions?: Array<Record<string, unknown>>;
  more_items?: boolean | number;
  last_assetid?: string;
  total_inventory_count?: number;
};

// Legacy extension types retained for old fixtures only.
export type Browser = MarketTransport;
export type BrowserCalls = MarketCalls;
