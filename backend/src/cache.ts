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

// Snapshot once: token counts are non-negative safe integers.
// Anything else (NaN, Infinity, negative, fractional, throwing or
// flipping getters) is garbled provider data: fail closed rather
// than letting NaN comparisons pass a gate or a getter change the
// numbers between validation and summation.
function snapshotUsage(usage: CacheUsage): CacheUsage | null {
  try {
    if (usage === null || typeof usage !== "object") return null;
    const hitTokens = usage.hitTokens;
    const missTokens = usage.missTokens;
    if (
      !Number.isSafeInteger(hitTokens) ||
      !Number.isSafeInteger(missTokens) ||
      hitTokens < 0 ||
      missTokens < 0
    ) {
      return null;
    }
    return { hitTokens, missTokens };
  } catch {
    return null;
  }
}

/** Hit rate in [0, 1]; null when no input tokens or usage is invalid. */
export function cacheHitRate(usage: CacheUsage): number | null {
  const snap = snapshotUsage(usage);
  if (!snap) return null;
  const total = snap.hitTokens + snap.missTokens;
  if (total <= 0) return null;
  return snap.hitTokens / total;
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
  const snaps = Array.isArray(turns) ? turns.map(snapshotUsage) : [];
  if (!Array.isArray(turns) || snaps.some((t) => t === null)) {
    return {
      pass: false,
      cumulativeRate: null,
      steadyStateRate: null,
      reasons: ["invalid cache usage: token counts must be non-negative integers"],
    };
  }
  const valid = snaps as CacheUsage[];
  // Scripted window is 20 turns: cumulative is over turns 1-20
  // (cold turn included) and steady state turns 5-20. Later turns
  // must neither rescue the steady window nor dilute the cold
  // turn out of the cumulative rate.
  const cumulativeRate = cacheHitRate(sum(valid.slice(0, 20)));
  const steadyStateRate = cacheHitRate(sum(valid.slice(4, 20)));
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
  const seen = new Set<object>();
  const encode = (v: unknown): string => {
    if (v === null) return "null";
    if (typeof v === "number") {
      // JSON.stringify maps NaN/Infinity to null, which would make
      // distinct tool definitions collide byte-identically.
      if (!Number.isFinite(v)) throw new TypeError("canonicalJson: non-finite number");
      return JSON.stringify(v);
    }
    if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
    if (typeof v !== "object") {
      throw new TypeError(`canonicalJson: unsupported type ${typeof v}`);
    }
    if (seen.has(v)) throw new TypeError("canonicalJson: circular structure");
    seen.add(v);
    try {
      if (Array.isArray(v)) {
        return `[${v.map((item) => (item === undefined ? "null" : encode(item))).join(",")}]`;
      }
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError("canonicalJson: only plain objects are supported");
      }
      const entries = Object.entries(v as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return `{${entries
        .map(([k, entry]) => `${JSON.stringify(k)}:${encode(entry)}`)
        .join(",")}}`;
    } finally {
      seen.delete(v);
    }
  };
  return encode(value);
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
