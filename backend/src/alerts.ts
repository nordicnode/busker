// Money/cache alerts, pure adapters (selective TS port of backend
// Space delta alerts.mjs, PASS 227 bundle; no download actions,
// port of inspected rules). Adapters are pure; observe/gate wiring is
// createD1AlertStore below (migration 0010) via routes/index.
// No external delivery/sink is configured.
// null = malformed, do-not-reconcile (never resolves live alerts);
// [] = healthy/ineligible (resolves). Payloads are allowlisted
// money/token/bps metadata only; content fields refuse the whole
// observe. Thresholds are boundary-inclusive integer comparisons.

export const CACHE_ALERT_FLOOR_BPS = 8500;
export const CACHE_ALERT_MIN_TURNS = 5;
export const HARD_CAP_MONTH_MICROS = 10_000_000;

export interface Alert {
  kind: string;
  severity: "warning" | "critical";
  source: "pool_status" | "cache" | "provider";
  scope: string;
  payload: Record<string, number | string>;
}

function snapshot(input: unknown): Record<string, unknown> | null {
  try {
    const v = JSON.parse(JSON.stringify(input)) as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function intField(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}

const CONTENT_KEYS = new Set([
  "prompt", "code", "output", "messages", "content", "repository", "path",
]);

function hasContentKey(obj: Record<string, unknown>): boolean {
  return Object.keys(obj).some((k) => CONTENT_KEYS.has(k));
}

/** Pool utilisation of the funded day ceiling min(pool, daily cap);
 * a raw snapshot above cap never raises the ceiling. $0 ceiling or
 * overdrawn = pool_exhausted warning (resting state, not critical). */
export function alertsFromPoolStatus(status: unknown): Alert[] | null {
  const s = snapshot(status);
  if (!s || hasContentKey(s)) return null;
  const pool = intField(s.daily_pool_micro_usd);
  const cap = intField(s.daily_cap_micro_usd);
  const settled = intField(s.settled_micro_usd);
  const reserved = intField(s.reserved_micro_usd ?? 0);
  if (pool === null || cap === null || settled === null || reserved === null) {
    return null;
  }
  const ceiling = Math.min(pool, cap);
  const used = settled + reserved;
  if (ceiling === 0 || used > ceiling) {
    return [{
      kind: "pool_exhausted", severity: "warning", source: "pool_status",
      scope: "pool",
      payload: { cap_micro_usd: 0, used_micro_usd: used, ceiling_micro_usd: ceiling },
    }];
  }
  // Boundary-inclusive: used/ceiling >= 95% / >= 80%, integer-exact.
  const pct = (n: number) => used * 100 >= ceiling * n;
  if (pct(95)) {
    return [{
      kind: "pool_threshold_95", severity: "warning", source: "pool_status",
      scope: "pool",
      payload: { used_micro_usd: used, ceiling_micro_usd: ceiling },
    }];
  }
  if (pct(80)) {
    return [{
      kind: "pool_threshold_80", severity: "warning", source: "pool_status",
      scope: "pool",
      payload: { used_micro_usd: used, ceiling_micro_usd: ceiling },
    }];
  }
  return [];
}

/** Cache hit rate below 85% warns (exact 85% silent, one token below
 * warns; BigInt-exact). Eligible only from 5 turns INTERIM. */
export function alertsFromCacheStats(stats: unknown): Alert[] | null {
  const s = snapshot(stats);
  if (!s || hasContentKey(s)) return null;
  const turns = intField(s.turns);
  const input = intField(s.input_tokens);
  const cached = intField(s.cached_tokens);
  const wInput = intField(s.window_input_tokens ?? 0);
  const wCached = intField(s.window_cached_tokens ?? 0);
  if (turns === null || input === null || cached === null ||
      wInput === null || wCached === null) return null;
  if (cached > input || wCached > wInput || wInput > input || wCached > cached) {
    return null;
  }
  if (turns < CACHE_ALERT_MIN_TURNS || input === 0) return [];
  const below = (c: number, i: number) =>
    i > 0 && BigInt(c) * 10_000n < BigInt(i) * BigInt(CACHE_ALERT_FLOOR_BPS);
  const cum = below(cached, input);
  const win = below(wCached, wInput);
  if (!cum && !win) return [];
  const bps = (c: number, i: number) =>
    i === 0 ? 10_000 : Math.min(10_000, Math.floor((c * 10_000) / i));
  return [{
    kind: "cache_hit_rate_low", severity: "warning", source: "cache",
    scope: "cache",
    payload: {
      code: cum && win ? "both" : cum ? "cumulative" : "window",
      input_tokens: input, cached_tokens: cached,
      hit_rate_bps: bps(cached, input),
      window_hit_rate_bps: bps(wCached, wInput),
    },
  }];
}

const PROVIDERS = new Set(["deepseek", "fireworks"]);

/** Provider prepaid cap: over cap critical, >=95/>=80 warn. A cap
 * above the $10 monthly hard ceiling or unknown provider = null,
 * never clamped. Scopes are per-provider independent. */
export function alertsFromProviderCap(input: unknown): Alert[] | null {
  const s = snapshot(input);
  if (!s || hasContentKey(s)) return null;
  if (typeof s.provider !== "string" || !PROVIDERS.has(s.provider)) return null;
  const cap = intField(s.cap_micro_usd);
  const spent = intField(s.spent_micro_usd);
  const reserved = intField(s.reserved_micro_usd ?? 0);
  if (cap === null || spent === null || reserved === null) return null;
  if (cap > HARD_CAP_MONTH_MICROS) return null;
  const used = spent + reserved;
  const base = { source: "provider" as const, scope: s.provider };
  const payload = { used_micro_usd: used, cap_micro_usd: cap };
  if (cap === 0 || used > cap) {
    return [{ ...base, kind: "provider_cap_exceeded", severity: "critical", payload }];
  }
  if (used * 100 >= cap * 95) {
    return [{ ...base, kind: "provider_cap_threshold_95", severity: "warning", payload }];
  }
  if (used * 100 >= cap * 80) {
    return [{ ...base, kind: "provider_cap_threshold_80", severity: "warning", payload }];
  }
  return [];
}

/** Dedupe source+kind+scope; [] from a source resolves its alerts;
 * null reconciles nothing. Critical alerts block the paid gate
 * until acked (hal|mikey + reason, audited); warnings never block.
 * BYOK never consults this. Sink injected only. */
export class AlertStore {
  private active = new Map<string, Alert>();
  private acks: { key: string; by: string; reason: string }[] = [];

  private sink?: (alert: Alert) => void;

  constructor(sink?: (alert: Alert) => void) {
    this.sink = sink;
  }

  observe(source: Alert["source"], alerts: Alert[] | null): void {
    if (alerts === null) return;
    const seen = new Set<string>();
    for (const alert of alerts) {
      const key = `${alert.source}:${alert.kind}:${alert.scope}`;
      seen.add(key);
      if (!this.active.has(key)) {
        this.active.set(key, alert);
        this.sink?.(alert);
      }
    }
    for (const [key, alert] of this.active) {
      if (alert.source === source && !seen.has(key)) this.active.delete(key);
    }
  }

  /** True while an unacked critical alert is active. */
  paidGateBlocked(): boolean {
    for (const [key, alert] of this.active) {
      if (alert.severity === "critical" &&
          !this.acks.some((a) => a.key === key)) return true;
    }
    return false;
  }

  ack(key: string, by: string, reason: string): boolean {
    if (by !== "hal" && by !== "mikey") return false;
    if (!reason || reason.length > 200) return false;
    if (!this.active.has(key)) return false;
    this.acks.push({ key, by, reason });
    return true;
  }

  list(): Alert[] {
    return [...this.active.values()];
  }
}

/** Port the completions route depends on (observe + critical gate). */
export interface AlertPort {
  observe(source: Alert["source"], alerts: Alert[] | null): Promise<void>;
  paidGateBlocked(): Promise<boolean>;
}

interface AlertDb {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      run(): Promise<unknown>;
      all<T>(): Promise<{ results?: T[] }>;
      first<T>(): Promise<T | null>;
    };
  };
}

/**
 * D1-backed alert state (migration 0010): dedupe by
 * source:kind:scope, [] resolves that source's active alerts, null
 * reconciles nothing, unacked unresolved critical blocks the paid
 * gate. Broken store throws; the caller fails paid closed. Sink /
 * external delivery is still not configured here.
 */
export function createD1AlertStore(
  db: AlertDb,
  nowMs: () => number = () => Date.now(),
): AlertPort & {
  ack(key: string, by: string, reason: string): Promise<boolean>;
} {
  return {
    async observe(source, alerts) {
      if (alerts === null) return;
      const now = nowMs();
      const seen = new Set<string>();
      for (const alert of alerts) {
        if (alert.source !== source) continue;
        const key = `${alert.source}:${alert.kind}:${alert.scope}`;
        seen.add(key);
        await db
          .prepare(
            `INSERT INTO alert_state
               (alert_key, source, kind, scope, severity, payload_json,
                first_seen_ms, last_seen_ms, resolved_at_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
             ON CONFLICT(alert_key) DO UPDATE SET
               severity = excluded.severity,
               payload_json = excluded.payload_json,
               last_seen_ms = excluded.last_seen_ms,
               resolved_at_ms = NULL`,
          )
          .bind(
            key,
            alert.source,
            alert.kind,
            alert.scope,
            alert.severity,
            JSON.stringify(alert.payload),
            now,
            now,
          )
          .run();
      }
      const active = await db
        .prepare(
          `SELECT alert_key FROM alert_state
            WHERE source = ? AND resolved_at_ms IS NULL`,
        )
        .bind(source)
        .all<{ alert_key: string }>();
      for (const row of active.results ?? []) {
        if (!seen.has(row.alert_key)) {
          await db
            .prepare(
              `UPDATE alert_state SET resolved_at_ms = ?
                WHERE alert_key = ? AND resolved_at_ms IS NULL`,
            )
            .bind(now, row.alert_key)
            .run();
        }
      }
    },
    async paidGateBlocked() {
      const row = await db
        .prepare(
          `SELECT alert_key FROM alert_state
            WHERE severity = 'critical' AND resolved_at_ms IS NULL
              AND ack_by IS NULL LIMIT 1`,
        )
        .bind()
        .first<{ alert_key: string }>();
      return row !== null && row !== undefined;
    },
    async ack(key, by, reason) {
      if (by !== "hal" && by !== "mikey") return false;
      if (!reason || reason.length > 200) return false;
      const row = await db
        .prepare(
          `SELECT alert_key FROM alert_state
            WHERE alert_key = ? AND resolved_at_ms IS NULL`,
        )
        .bind(key)
        .first<{ alert_key: string }>();
      if (!row) return false;
      await db
        .prepare(
          `UPDATE alert_state
              SET ack_by = ?, ack_reason = ?, ack_at_ms = ?
            WHERE alert_key = ?`,
        )
        .bind(by, reason, nowMs(), key)
        .run();
      return true;
    },
  };
}
