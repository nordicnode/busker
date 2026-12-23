// Prompt-cache discipline helpers (docs/CACHING.md).
//
// Provider prefix caches only reuse a request that starts with the
// exact same tokens as a stored prefix, so caching is won or lost in
// prompt construction: a byte-stable head and append-only history.
// These helpers make that measurable without ever handling prompt
// content server-side: hit-rate arithmetic, deterministic
// serialisation for frozen tool definitions, and first-divergence
// detection over locally computed segment fingerprints.

export interface CacheUsage {
  hitTokens: number;
  missTokens: number;
}

/** Hit rate in [0, 1]; null when there were no input tokens to judge. */
export function cacheHitRate(usage: CacheUsage): number | null {
  const total = usage.hitTokens + usage.missTokens;
  if (total <= 0) return null;
  return usage.hitTokens / total;
}

export interface CacheGateResult {
  pass: boolean;
  cumulativeRate: number | null;
  steadyStateRate: number | null;
  reasons: string[];
}

// B-018 gates (docs/CACHING.md): cumulative >= 90% including the cold
// first turn, turns 5-20 >= 95%. `turns` is per-turn usage in order.
export function evaluateCacheGate(turns: CacheUsage[]): CacheGateResult {
  const reasons: string[] = [];
  const sum = (list: CacheUsage[]): CacheUsage => ({
    hitTokens: list.reduce((n, t) => n + t.hitTokens, 0),
    missTokens: list.reduce((n, t) => n + t.missTokens, 0),
  });
  const cumulativeRate = cacheHitRate(sum(turns));
  const steadyStateRate = cacheHitRate(sum(turns.slice(4)));
  if (turns.length < 20) {
    reasons.push(`scripted session too short: ${turns.length} turns, need 20`);
  }
  if (cumulativeRate === null || cumulativeRate < 0.9) {
    reasons.push("cumulative hit rate below 90%");
  }
  if (steadyStateRate === null || steadyStateRate < 0.95) {
    reasons.push("turns 5-20 hit rate below 95%");
  }
  return { pass: reasons.length === 0, cumulativeRate, steadyStateRate, reasons };
}

/**
 * Deterministic JSON: object keys sorted recursively, array order
 * preserved (tool order is a deliberate, frozen choice). Two equal
 * tool definitions must serialise byte-identically every turn or the
 * prefix diverges.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(",")}}`;
}

/**
 * FNV-1a 64-bit fingerprint of one prompt segment, hex encoded.
 * Computed locally by the CLI for divergence detection; fingerprints
 * of user content are never sent to the server (docs/CACHING.md).
 */
export function segmentFingerprint(segment: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < segment.length; i++) {
    hash ^= BigInt(segment.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

/**
 * First index where `next` stops extending `previous` as a prefix,
 * or -1 when `next` is a pure append (the only cache-safe shape).
 * A divergence at index i means every token from segment i onward
 * misses the provider cache.
 */
export function firstDivergence(previous: string[], next: string[]): number {
  const shared = Math.min(previous.length, next.length);
  for (let i = 0; i < shared; i++) {
    if (previous[i] !== next[i]) return i;
  }
  return next.length >= previous.length ? -1 : next.length;
}
