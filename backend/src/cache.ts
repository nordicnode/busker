// Prompt-cache discipline helpers (docs/CACHING.md).
// PASS 312 selective hardening (nordicnode0012@gmail.com Space59
// vs bcb9c95, repo-native): canonicalJson keeps -0 distinct
// from 0 instead of colliding byte-identically.
// PASS 309 selective core hardening (Space 57 tar 9da0f42f vs
// 829ad4e, repo-native): usage single-read snapshotted (a
// flipping getter returned hit rate 9), per-turn/gate bounds.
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

// Per-turn token bound agreeing with session.ts/provider.ts: a
// turn beyond any request this backend admits is garbled, and
// bounding it keeps gate sums exact safe integers.
const MAX_TURN_TOKENS = 10_000_000;
// The B-018 gate is a scripted 20-turn session; an unbounded
// turns list is garbled/abusive input, never a bigger sample.
const MAX_GATE_TURNS = 10_000;

/** Single-read snapshot: a flipping getter cannot validate one
 * figure and rate another (hit rate must stay within [0, 1]). */
function snapshotUsage(usage: CacheUsage): CacheUsage | null {
  try {
    if (usage === null || typeof usage !== "object") return null;
    const hitTokens: unknown = usage.hitTokens;
    const missTokens: unknown = usage.missTokens;
    if (
      !Number.isSafeInteger(hitTokens) ||
      !Number.isSafeInteger(missTokens) ||
      (hitTokens as number) < 0 ||
      (missTokens as number) < 0 ||
      (hitTokens as number) > MAX_TURN_TOKENS ||
      (missTokens as number) > MAX_TURN_TOKENS
    ) {
      return null;
    }
    return {
      hitTokens: hitTokens as number,
      missTokens: missTokens as number,
    };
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
  const snapped = Array.isArray(turns) && turns.length <= MAX_GATE_TURNS
    ? turns.map((t) => snapshotUsage(t))
    : null;
  if (!snapped || snapped.some((t) => t === null)) {
    return {
      pass: false,
      cumulativeRate: null,
      steadyStateRate: null,
      reasons: ["invalid cache usage: token counts must be non-negative integers"],
    };
  }
  const rateOf = (list: CacheUsage[]): number | null => {
    const s = sum(list);
    const total = s.hitTokens + s.missTokens;
    return total > 0 ? s.hitTokens / total : null;
  };
  // Scripted window is 20 turns: cumulative over turns 1-20 (cold
  // turn included), steady state turns 5-20. Later turns must
  // neither rescue the steady window nor dilute the cold turn out
  // of the cumulative rate.
  const cumulativeRate = rateOf((snapped as CacheUsage[]).slice(0, 20));
  const steadyStateRate = rateOf((snapped as CacheUsage[]).slice(4, 20));
  if ((snapped as CacheUsage[]).length < 20) {
    reasons.push(`scripted session too short: ${(snapped as CacheUsage[]).length} turns, need 20`);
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
      // JSON.stringify(-0) is "0": distinct tool definitions
      // would collide byte-identically. Keep the sign.
      if (Object.is(v, -0)) return "-0";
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
