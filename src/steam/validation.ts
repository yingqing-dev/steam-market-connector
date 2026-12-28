import { hasC0Control } from "../ascii";

export function id(value: unknown, name: string) {
  if (
    typeof value !== "string" ||
    !/^\d{1,20}$/.test(value) ||
    /^0+$/.test(value)
  )
    throw new Error(name + " must be a positive decimal string");
  return value;
}
export function integer(value: unknown, name: string, max = 2147483647) {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > max
  )
    throw new Error("Invalid " + name);
  return value;
}
export function label(value: unknown, name = "marketHashName") {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 512 ||
    hasC0Control(value) ||
    [".", ".."].includes(value)
  )
    throw new Error("Invalid " + name);
  return value.trim();
}
export const errorText = (e: unknown) =>
  e instanceof Error ? e.message : "Steam request failed";
export function filterItems<
  T extends { assetid: string; market_hash_name?: string; name: string },
>(
  items: T[],
  q: { assetId?: unknown; marketHashName?: unknown; search?: unknown },
) {
  const aid = q.assetId == null ? undefined : id(q.assetId, "assetId");
  const hash = q.marketHashName == null ? undefined : label(q.marketHashName);
  const term =
    q.search == null ? undefined : label(q.search, "search").toLowerCase();
  return items.filter(
    (i) =>
      (!aid || i.assetid === aid) &&
      (!hash || i.market_hash_name === hash) &&
      (!term ||
        [i.name, i.market_hash_name].some((s) =>
          s?.toLowerCase().includes(term),
        )),
  );
}

export class RateLimit extends Error {
  constructor(readonly retryAt: number) {
    super(
      "Steam HTTP 429, retry in " +
        Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)) +
        "s",
    );
  }
}
