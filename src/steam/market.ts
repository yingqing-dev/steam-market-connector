import type { Row, Page, Target, Outcome } from "./types";
import { integer, id, label } from "./validation";
import { calculateFees } from "./fees";

export function obj(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Missing Steam response fields");
  return value as Record<string, unknown>;
}
function amount(value: unknown) {
  if (
    (typeof value === "string" && !/^\d+$/.test(value)) ||
    (typeof value !== "string" && typeof value !== "number") ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < 0
  )
    throw Error("Invalid Steam amount");
  return Number(value);
}
function currencyName(n: number) {
  return n === 23 ? "CNY" : n === 8 ? "JPY" : n === 1 ? "USD" : "Steam-" + n;
}
export function parseBook(
  payload: unknown,
  appId: number,
  marketHashName: string,
) {
  const envelope = obj(payload);
  if (envelope.success !== true) throw Error("Steam order book unavailable");
  const data = obj(envelope.data),
    currencyId = integer(data.eCurrency, "order book currency");
  function side(raw: unknown) {
    if (!Array.isArray(raw) || raw.length % 2 !== 0)
      throw Error("Invalid Steam order levels");
    const levels: number[][] = [];
    for (let i = 0; i < raw.length; i += 2)
      levels.push([
        integer(raw[i], "order price"),
        integer(raw[i + 1], "volume"),
      ]);
    return levels;
  }
  return {
    marketKey: appId + "/" + marketHashName,
    currencyId,
    currency: currencyName(currencyId),
    asks: side(data.rgCompactSellOrders),
    bids: side(data.rgCompactBuyOrders),
  };
}
export function parseListing(item: unknown): Row {
  const row = obj(item),
    listing = obj(row.listing),
    description = obj(row.description);
  const listingId = id(listing.listingid, "listingId");
  const original = integer(
    amount(listing.original_price_per_unit),
    "listing price",
  );
  const price =
    original +
    amount(listing.steam_fee_per_unit) +
    amount(listing.publisher_fee_per_unit);
  const currencyId = amount(listing.currencyid);
  const name = label(
    description.market_name ?? description.name,
    "listing name",
  );
  const appId = integer(amount(description.appid), "listing app");
  const hash = label(description.market_hash_name);
  const quantity = integer(
    amount(obj(listing.asset ?? row.asset).amount),
    "listing quantity",
  );
  return {
    listingId,
    name,
    marketKey: appId + "/" + hash,
    quantity,
    currencyId,
    currency: currencyName(currencyId >= 2000 ? currencyId - 2000 : currencyId),
    buyerPaysCents: price,
    sellerReceivesCents: original,
    event: "active",
    raw: name + " " + listingId,
  };
}
export function parsePage(
  data: unknown,
  steamId: string,
  page: number,
  parse: (item: unknown) => Row,
): Page {
  const d = obj(data);
  if (d.eResult !== 1 || !Array.isArray(d.rgItems))
    throw Error("Steam market page unavailable");
  const total = amount(d.cTotal);
  const rows = d.rgItems.map(parse);
  if (!rows.length && total > (page - 1) * 50)
    throw Error("Steam returned incomplete results");
  return { steamId, page, rows, hasNext: page * 50 < total };
}
export function onlineQuote(
  q: Target,
  billing: unknown,
  feeStructure: unknown,
) {
  const user = obj(billing),
    wallet = obj(user.wallet_info);
  if (
    user.success !== true ||
    amount(wallet.wallet_currency) !== 23 ||
    q.currency !== "CNY"
  )
    throw Error("CNY wallet unverified");
  const fees = obj(feeStructure);
  function component(key: string) {
    const fee = obj(fees[key]);
    if (amount(fee.ecurrency) !== 23 || typeof fee.fee_rate !== "number")
      throw Error("Unverified Steam fee rule");
    return { rate: fee.fee_rate, cap: amount(fee.fee_cap) };
  }
  const steam = component("steam_fee"),
    publisher = component("publisher_fee");
  const f = calculateFees(q.buyerPaysCents, steam.rate, publisher.rate, {
    minimum: amount(wallet.wallet_market_minimum),
    increment: amount(wallet.wallet_currency_increment),
    steamCap: steam.cap,
    publisherCap: publisher.cap,
  });
  if (
    f.sellerReceivesCents + f.steamFeeCents + f.publisherFeeCents !==
    q.buyerPaysCents
  )
    throw Error(
      "Steam cannot represent that exact total; choose a different price",
    );
  return { ...f, source: "steam_fee_structure" as const };
}
export function resultOf(action: Target["action"], data: unknown): Outcome {
  if (action === "cancel")
    return {
      status:
        data === 1
          ? "accepted"
          : typeof data === "number"
            ? "rejected"
            : "unknown",
    };
  const d = obj(data);
  if (action === "update") {
    if (
      typeof d.eResult !== "number" ||
      (d.eResult === 1 && typeof d.eUpdateResult !== "number")
    )
      return { status: "unknown" };
    if (d.eResult !== 1 || d.eUpdateResult !== 1) return { status: "rejected" };
  } else if (d.success !== true && d.success !== 1)
    return {
      status: d.success === false || d.success === 0 ? "rejected" : "unknown",
    };
  const guard =
    d.bRequiresConfirmation ||
    d.requires_confirmation ||
    d.needs_mobile_confirmation ||
    d.needs_email_confirmation;
  return {
    status: guard ? "awaiting_guard" : "accepted",
    listingId:
      typeof d.listingid === "string"
        ? id(d.listingid, "listingId")
        : undefined,
  };
}

export function parseHistory(item: unknown): Row {
  const r = obj(item),
    event = obj(r.event ?? r.history_event ?? r);
  const desc = obj(r.description ?? event.description);
  const name = label(desc.market_name ?? desc.name, "name");
  const kind = String(
    event.event_type ?? event.eventtype ?? event.type ?? "",
  ).toLowerCase();
  const types: Record<string, string> = {
    "1": "listed",
    "2": "cancelled",
    "3": "sold",
    "4": "bought",
    sold: "sold",
    purchased: "bought",
    bought: "bought",
    listed: "listed",
    cancelled: "cancelled",
  };
  const type = Object.hasOwn(types, kind) ? types[kind] : "unknown";
  const purchase =
    r.purchase && typeof r.purchase === "object"
      ? (r.purchase as Record<string, unknown>)
      : undefined;
  const listing =
    r.listing && typeof r.listing === "object"
      ? (r.listing as Record<string, unknown>)
      : undefined;
  const rawPrice =
    event.price ??
    r.price ??
    event.amount_received ??
    purchase?.received_amount;
  const currency =
    event.currencyid ??
    r.currencyid ??
    event.currency ??
    purchase?.received_currencyid;
  const currencyId = currency == null ? undefined : amount(currency) % 2000;
  const date = event.time_event ?? event.time_created ?? event.time;
  const dateMs = date === undefined ? undefined : amount(date);
  const listingId = event.listingid ?? r.listingid ?? listing?.listingid;
  return {
    name,
    marketKey:
      integer(amount(desc.appid), "appId") + "/" + label(desc.market_hash_name),
    event: type,
    date:
      dateMs === undefined
        ? undefined
        : new Date(dateMs >= 1e12 ? dateMs : dateMs * 1000).toISOString(),
    listingId:
      typeof listingId === "string" ? id(listingId, "listingId") : undefined,
    amountCents: rawPrice == null ? undefined : amount(rawPrice),
    currency: currencyId ? currencyName(currencyId) : undefined,
    raw: [type, name, date, rawPrice].join(" "),
  };
}
