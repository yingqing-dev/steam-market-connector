import type { MarketCalls } from "../steam/types";

type Point = { time: string; median: number; volume: number };
type Book = MarketCalls["book"][1];
const hour = 3600000;
const round = (n: number) => Math.round(n * 10000) / 10000;
function change(a: number | null, b: number | null) {
  return a !== null && b !== null && a > 0 ? round((b / a - 1) * 100) : null;
}

// Steam returns "Dec 28 2026 16: +0". Use UTC buckets, never the host timezone.
export function summarize(points: Point[], now = Date.now()) {
  const end = Math.floor(now / hour) * hour;
  const unique = new Map<number, Point>();
  let rejected = 0;
  for (const p of points) {
    const t = Date.parse(p.time.replace(/ (\d{2}): \+0$/, " $1:00:00 GMT"));
    if (
      !Number.isFinite(t) ||
      t % hour ||
      !Number.isFinite(p.median) ||
      p.median < 0 ||
      !Number.isSafeInteger(p.volume) ||
      p.volume < 0
    ) {
      rejected++;
      continue;
    }
    if (t >= end - 1440 * hour && t <= end) unique.set(t, p);
  }
  const rows = [...unique].sort(([a], [b]) => a - b);
  function period(until: number, hours: number) {
    const start = until - hours * hour;
    let covered = 0,
      volume = 0,
      weighted = 0,
      first: number | null = null,
      last: number | null = null,
      low = Infinity,
      high = -Infinity;
    for (const [t, p] of rows) {
      // Older Steam samples are daily. Do not apportion a daily total to partial days.
      const width = t < end - 720 * hour ? 24 : 1;
      if (t < start || t + width * hour > until) continue;
      covered += width;
      volume += p.volume;
      weighted += p.volume * p.median;
      if (p.volume) {
        first ??= p.median;
        last = p.median;
        low = Math.min(low, p.median);
        high = Math.max(high, p.median);
      }
    }
    return {
      start: new Date(start).toISOString(),
      end: new Date(until).toISOString(),
      coveredHours: covered,
      coveragePct: round((100 * covered) / hours),
      volume: covered ? volume : null,
      averagePerObservedHour: covered ? round(volume / covered) : null,
      latestMedian: last,
      lowMedian: last === null ? null : low,
      highMedian: last === null ? null : high,
      changePct: change(first, last),
      rangePct: last === null ? null : change(low, high),
      weightedMedianEstimate: volume ? round(weighted / volume) : null,
    };
  }
  const windows = [1, 6, 24, 168, 720].map((hours) => {
    const current = period(end, hours),
      previous = period(end - hours * hour, hours);
    return {
      hours,
      ...current,
      previousVolume: previous.volume,
      previousCoveragePct: previous.coveragePct,
      volumeChangePct:
        current.coveredHours === hours && previous.coveredHours === hours
          ? change(previous.volume, current.volume)
          : null,
    };
  });
  return { windows, partialHour: unique.get(end) ?? null, rejected };
}

export function depth(book: Book) {
  const ask = book.asks.reduce((n, [p]) => Math.min(n, p), Infinity);
  const bid = book.bids.reduce((n, [p]) => Math.max(n, p), 0);
  const both = Number.isFinite(ask) && bid > 0;
  return {
    currencyId: book.currencyId,
    currency: book.currency,
    lowestAskCents: Number.isFinite(ask) ? ask : null,
    highestBidCents: bid || null,
    spreadCents: both ? ask - bid : null,
    spreadPct: both ? round((100 * (ask - bid)) / ask) : null,
    askDepth: [1, 3, 5, 10].map((pct) => ({
      pct,
      quantity: book.asks.reduce(
        (n, [p, q]) => n + (p * 100 <= ask * (100 + pct) ? q : 0),
        0,
      ),
    })),
  };
}
export function position(
  book: Book,
  targetPriceCents: number,
  daily: number | null,
) {
  let below = 0,
    same = 0,
    ask = Infinity;
  for (const [p, q] of book.asks) {
    ask = Math.min(ask, p);
    if (p < targetPriceCents) below += q;
    if (p === targetPriceCents) same += q;
  }
  return {
    targetPriceCents,
    premiumPct: change(Number.isFinite(ask) ? ask : null, targetPriceCents),
    below,
    same,
    belowTo24hPct: daily ? round((100 * below) / daily) : null,
  };
}
