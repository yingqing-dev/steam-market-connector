export type FeeBreakdown = {
  buyerPaysCents: number;
  steamFeeCents: number;
  publisherFeeCents: number;
  sellerReceivesCents: number;
};
export type WalletRules = {
  minimum?: number;
  increment?: number;
  steamCap?: number;
  publisherCap?: number;
};
export function calculateFees(
  buyerPaysCents: number,
  steamRate = 0.05,
  publisherRate = 0.1,
  rules: WalletRules = {},
): FeeBreakdown {
  const { minimum = 1, increment = 1, steamCap = 0, publisherCap = 0 } = rules;
  if (
    ![steamCap, publisherCap].every((v) => Number.isSafeInteger(v) && v >= 0) ||
    ![buyerPaysCents, minimum, increment].every(
      (x) => Number.isSafeInteger(x) && x > 0,
    ) ||
    [steamRate, publisherRate].some(
      (rate) => !Number.isFinite(rate) || rate < 0 || rate > 1,
    )
  )
    throw new Error("Invalid price, wallet rules or rate");
  // Steam economy_common.js: normalize each component separately.
  const valid = (value: number) =>
    value <= minimum
      ? minimum
      : Math.max(1, Math.round(value / increment)) * increment;
  const fee = (net: number, rate: number, cap: number) =>
    rate > 1e-5 ? Math.min(valid(Math.floor(net * rate)), cap || Infinity) : 0;
  const total = (net: number) =>
    net + fee(net, steamRate, steamCap) + fee(net, publisherRate, publisherCap);
  if (total(minimum) > buyerPaysCents)
    throw new Error("Price below minimum listing amount");
  let low = 0,
    high = Math.floor(buyerPaysCents / increment);
  while (low < high) {
    const mid = low + Math.ceil((high - low) / 2);
    if (total(valid(mid * increment)) <= buyerPaysCents) low = mid;
    else high = mid - 1;
  }
  const sellerReceivesCents = valid(low * increment);
  // A gap between achievable totals is not an extra Steam fee.
  return {
    buyerPaysCents,
    steamFeeCents: fee(sellerReceivesCents, steamRate, steamCap),
    publisherFeeCents: fee(sellerReceivesCents, publisherRate, publisherCap),
    sellerReceivesCents,
  };
}
export function estimate(
  price: number,
  steamRate?: number,
  publisherRate?: number,
  rules?: WalletRules,
) {
  const f = calculateFees(price, steamRate, publisherRate, rules);
  const effectiveBuyerPaysCents =
    f.steamFeeCents + f.publisherFeeCents + f.sellerReceivesCents;
  return {
    ...f,
    effectiveBuyerPaysCents,
    exact: effectiveBuyerPaysCents === price,
    estimateOnly: true,
  };
}
