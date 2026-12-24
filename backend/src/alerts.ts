// Money/cache alerts, pure adapters + observers (selective TS port
// of backend Space delta alerts.mjs 70d98a8b, PASS 245 bundle, 50
// files; no read/download actions, port of inspected rules, not
// verbatim). Provider-cap sources are per-provider
// (provider_deepseek/provider_fireworks, migration 0011): the old
// shared "provider" source let observing one provider resolve
// another's standing critical and open the paid gate. Legacy
// "provider" rows are NOT resolved by the new observer. Cache
// observer: per-session healthy/ineligible never resolves another
// session's alert; only that route's cross-session aggregate
// proof resolves it (scope = pinned route; legacy scope "cache"
// rows are not resolved by route-scoped observes). No external
// delivery/sink is configured; no provider-cap caller/source yet.
// null = malformed, do-not-reconcile (never resolves live alerts);
// [] = healthy/ineligible (resolves). Payloads are allowlisted
// money/token/bps metadata only; content fields refuse the whole
// observe. Thresholds are boundary-inclusive integer comparisons.

// PASS 331 selective hardening (nordicnode0012@gmail.com
// Space59 PASS 331 tar 8be214ea vs 0edd2d7, alerts 8e064815,
// repo-native): alert observe is bounded in time. The
// verdict observers take a lower-only observeTimeoutMs
// config and the D1 store takes the same bound at wiring; a
// hung observe previously hung its caller (post-admission,
// after money moved) forever. Timeout is the existing
// do-not-reconcile 503 verdict / a thrown
// alert_observe_timed_out the caller already contains; a
// late landing is ignored by the caller and a late
// rejection is swallowed. Junk config never observes.

/** Hard ceiling for one alert observe; config may only
 * lower it. */
export const ALERT_OBSERVE_TIMEOUT_MS = 2_000;
const ALERT_OBSERVE_TIMED_OUT =
  Symbol("busker.alerts.observe_timed_out");

/** Lower-only observe override: 1..ALERT_OBSERVE_TIMEOUT_MS,
 * else alert_bad_observe_timeout. */
export function resolveAlertObserveTimeoutMs(value: unknown): number {
  if (value === undefined) return ALERT_OBSERVE_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1 ||
    (value as number) > ALERT_OBSERVE_TIMEOUT_MS
  ) {
    throw new Error("alert_bad_observe_timeout");
  }
  return value as number;
}

/** Race one observe against its bound; timeout throws
 * alert_observe_timed_out, late rejection swallowed. */
async function boundedObserve<T>(
  op: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const tracked = Promise.resolve(op);
  tracked.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raced = await Promise.race([
      tracked,
      new Promise<typeof ALERT_OBSERVE_TIMED_OUT>((resolve) => {
        timer = setTimeout(
          () => resolve(ALERT_OBSERVE_TIMED_OUT),
          timeoutMs,
        );
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    if (raced === ALERT_OBSERVE_TIMED_OUT) {
      throw new Error("alert_observe_timed_out");
    }
    return raced;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export const CACHE_ALERT_FLOOR_BPS = 8500;
export const CACHE_ALERT_MIN_TURNS = 5;
export const HARD_CAP_MONTH_MICROS = 10_000_000;

export interface Alert {
  kind: string;
  severity: "warning" | "critical";
  source: "pool_status" | "cache" | "provider" | "provider_deepseek" | "provider_fireworks";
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
const SANE_ROUTE = /^[A-Za-z0-9][A-Za-z0-9._\-/:]*$/;
function saneRoute(v: unknown): v is string {
  return typeof v === "string" && v.length >= 1 && v.length <= 128 &&
    SANE_ROUTE.test(v) && !v.includes("//") && !v.endsWith("/") &&
    !v.endsWith(":");
}

export function alertsFromCacheStats(
  stats: unknown,
  route?: unknown,
): Alert[] | null {
  if (route !== undefined && !saneRoute(route)) return null;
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
  if (input < turns) return null;
  if (s.hit_rate_bps !== undefined) {
    const bps = intField(s.hit_rate_bps);
    const expected = input === 0 ? 10_000 : Math.floor((cached * 10_000) / input);
    if (bps === null || bps !== expected) return null;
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
    scope: route === undefined ? "cache" : route,
    payload: {
      code: cum && win ? "both" : cum ? "cumulative" : "window",
      ...(route === undefined ? {} : { route }),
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
const PROVIDER_CAP_KEYS = new Set([
  "provider", "cap_micro_usd", "spent_micro_usd", "reserved_micro_usd",
  "day", "month",
]);

export type ProviderCapSource = "provider_deepseek" | "provider_fireworks";

/** Parse one provider-cap snapshot once: provider + desired alerts
 * come from the same snapshot, so a flipping provider getter cannot
 * misroute the observe to another provider's source. */
export function parseProviderCap(input: unknown): {
  provider: string;
  source: ProviderCapSource;
  desired: Alert[];
} | null {
  const s = snapshot(input);
  if (!s || hasContentKey(s)) return null;
  if (Object.keys(s).some((k) => !PROVIDER_CAP_KEYS.has(k))) return null;
  if (typeof s.provider !== "string" || !PROVIDERS.has(s.provider)) return null;
  if (s.day !== undefined &&
      (typeof s.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s.day))) return null;
  if (s.month !== undefined &&
      (typeof s.month !== "string" || !/^\d{4}-\d{2}$/.test(s.month))) return null;
  if (typeof s.day === "string" && typeof s.month === "string" &&
      !s.day.startsWith(s.month)) return null;
  const desired = alertsFromProviderCapSnapshot(s);
  if (desired === null) return null;
  return {
    provider: s.provider,
    source: `provider_${s.provider}` as ProviderCapSource,
    desired,
  };
}

export function alertsFromProviderCap(input: unknown): Alert[] | null {
  return parseProviderCap(input)?.desired ?? null;
}

function alertsFromProviderCapSnapshot(s: Record<string, unknown>): Alert[] | null {
  const cap = intField(s.cap_micro_usd);
  const spent = intField(s.spent_micro_usd);
  const reserved = intField(s.reserved_micro_usd ?? 0);
  if (cap === null || spent === null || reserved === null) return null;
  if (cap > HARD_CAP_MONTH_MICROS) return null;
  const used = spent + reserved;
  const base = {
    source: `provider_${s.provider as string}` as ProviderCapSource,
    scope: s.provider as string,
  };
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

export interface ObserveVerdict {
  ok: boolean;
  observed: boolean;
  status: 200 | 503;
  error?: string;
  source?: Alert["source"];
  alerts?: Alert[];
}

function readExactArgs(args: unknown, keys: string[]): Record<string, unknown> | null {
  try {
    if (typeof args !== "object" || args === null || Array.isArray(args)) return null;
    const out: Record<string, unknown> = {};
    for (const k of keys) out[k] = (args as Record<string, unknown>)[k];
    if (Object.keys(args).some((k) => !keys.includes(k))) return null;
    return out;
  } catch {
    return null;
  }
}

/** Provider-cap observer: verdict-only, never throws. Malformed /
 * missing / throwing / refused = 503 money_alert_unavailable,
 * do-not-reconcile, standing alerts untouched. No caller yet: no
 * per-provider spent/cap source exists on main. */
export async function observeProviderCapAlerts(args: unknown): Promise<ObserveVerdict> {
  const fail: ObserveVerdict = {
    ok: false, observed: false, status: 503, error: "money_alert_unavailable",
  };
  const a = readExactArgs(args, ["alerts", "input", "observeTimeoutMs"]);
  if (!a) return fail;
  let observeTimeoutMs: number;
  try {
    observeTimeoutMs = resolveAlertObserveTimeoutMs(a.observeTimeoutMs);
  } catch {
    return fail;
  }
  const parsed = parseProviderCap(a.input);
  if (!parsed) return fail;
  const alerts = a.alerts as AlertPort | null;
  if (!alerts || typeof alerts.observe !== "function") return fail;
  try {
    await boundedObserve(
      Promise.resolve(
        alerts.observe.call(alerts, parsed.source, parsed.desired),
      ),
      observeTimeoutMs,
    );
  } catch {
    return fail;
  }
  return {
    ok: true, observed: true, status: 200,
    source: parsed.source, alerts: parsed.desired,
  };
}

/** Cache observer: verdict-only, never throws. Per-session low
 * raises/dedupes under source cache scoped to its pinned route;
 * empty desired no-ops unless aggregate === true (only that
 * route's cross-session aggregate proof resolves its alert;
 * resolving is scope-exact, so a healthy route never clears a
 * low route). Malformed = 503 do-not-reconcile. Warning never
 * blocks the paid gate. */
export async function observeCacheAlerts(args: unknown): Promise<ObserveVerdict> {
  const fail: ObserveVerdict = {
    ok: false, observed: false, status: 503, error: "cache_alert_unavailable",
  };
  const a = readExactArgs(
    args,
    ["alerts", "stats", "aggregate", "observeTimeoutMs", "route"],
  );
  if (!a) return fail;
  let observeTimeoutMs: number;
  try {
    observeTimeoutMs = resolveAlertObserveTimeoutMs(a.observeTimeoutMs);
  } catch {
    return fail;
  }
  const desired = alertsFromCacheStats(a.stats, a.route);
  if (desired === null) return fail;
  if (desired.length === 0 && a.aggregate !== true) {
    return { ok: true, observed: false, status: 200, source: "cache", alerts: [] };
  }
  const alerts = a.alerts as AlertPort | null;
  if (!alerts || typeof alerts.observe !== "function") return fail;
  try {
    await boundedObserve(
      Promise.resolve(
        alerts.observe.call(
          alerts, "cache", desired,
          a.route === undefined ? undefined : (a.route as string),
        ),
      ),
      observeTimeoutMs,
    );
  } catch {
    return fail;
  }
  return { ok: true, observed: true, status: 200, source: "cache", alerts: desired };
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

  observe(
    source: Alert["source"],
    alerts: Alert[] | null,
    scope?: string,
  ): void {
    if (alerts === null) return;
    const seen = new Set<string>();
    for (const alert of alerts) {
      if (alert.source !== source) continue;
      if (scope !== undefined && alert.scope !== scope) continue;
      const key = `${alert.source}:${alert.kind}:${alert.scope}`;
      seen.add(key);
      if (!this.active.has(key)) {
        this.active.set(key, alert);
        this.sink?.(alert);
      }
    }
    for (const [key, alert] of this.active) {
      // Scope-exact reconcile: a route-scoped cache observe
      // resolves only that route's alerts, never another
      // route's standing low-rate warning.
      if (alert.source === source && !seen.has(key) &&
          (scope === undefined || alert.scope === scope)) {
        this.active.delete(key);
      }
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
    if (!reason || reason.length > 200 || [...reason].some((c) => { const n = c.charCodeAt(0); return n < 32 || n === 127; })) return false;
    if (!this.active.has(key)) return false;
    this.acks.push({ key, by, reason });
    return true;
  }

  list(): Alert[] {
    return [...this.active.values()];
  }

  /** Additive one-shot raise (over-cap guard): inserts the alert if
   * its key is not already active, never resolves anything else in
   * its source. True only when newly raised (sink fires once). */
  raise(alert: Alert): boolean {
    const key = `${alert.source}:${alert.kind}:${alert.scope}`;
    if (this.active.has(key)) return false;
    this.active.set(key, alert);
    this.sink?.(alert);
    return true;
  }
}

/** Port the completions route depends on (observe + critical gate).
 * `raise` is the additive, idempotent-per-key insert the over-cap
 * guard uses (src/over-cap-guard.ts); a port without it cannot
 * record an over-cap alert and the guard fails closed. */
export interface AlertPort {
  observe(
    source: Alert["source"],
    alerts: Alert[] | null,
    scope?: string,
  ): Promise<void>;
  paidGateBlocked(): Promise<boolean>;
  raise?(alert: Alert): Promise<boolean>;
}

/** Webhook delivery for alerts (ALERT_WEBHOOK_URL, CONTRIBUTING.md:
 * a secret, unset by default). Only an https URL is accepted; any
 * other value means no delivery (null). The body is the allowlisted
 * alert only (kind/severity/source/scope/payload: money figures and
 * ids, never user content). Delivery is best-effort: the durable
 * record is the D1 alert row, so a failed POST throws to the caller
 * and never un-pauses anything. */
export function createWebhookAlertSink(
  url: unknown,
  fetchFn: typeof fetch = fetch,
): ((alert: Alert) => Promise<void>) | null {
  if (typeof url !== "string" || url.length === 0 || url.length > 2048) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return null;
  }
  const target = parsed.toString();
  return async (alert: Alert) => {
    const body = JSON.stringify({
      service: "busker",
      kind: alert.kind,
      severity: alert.severity,
      source: alert.source,
      scope: alert.scope,
      payload: alert.payload,
    });
    const res = await fetchFn(target, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`alert webhook ${res.status}`);
  };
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
async function observeD1(
  db: AlertDb,
  nowMs: () => number,
  source: Alert["source"],
  alerts: Alert[],
  scope?: string,
): Promise<void> {
  const now = nowMs();
  const seen = new Set<string>();
  for (const alert of alerts) {
    if (alert.source !== source) continue;
    if (scope !== undefined && alert.scope !== scope) continue;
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
  // Scope-exact reconcile (cache routes): only that scope's
  // rows are candidates for resolution.
  const active = scope === undefined
    ? await db
      .prepare(
        `SELECT alert_key FROM alert_state
          WHERE source = ? AND resolved_at_ms IS NULL`,
      )
      .bind(source)
      .all<{ alert_key: string }>()
    : await db
      .prepare(
        `SELECT alert_key FROM alert_state
          WHERE source = ? AND scope = ? AND resolved_at_ms IS NULL`,
      )
      .bind(source, scope)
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
}

export function createD1AlertStore(
  db: AlertDb,
  nowMs: () => number = () => Date.now(),
  options: { observeTimeoutMs?: number } = {},
): AlertPort & {
  raise(alert: Alert): Promise<boolean>;
  ack(key: string, by: string, reason: string): Promise<boolean>;
} {
  // PASS 331: junk observe config is refused at wiring, never
  // silently unbounded.
  const observeTimeoutMs = resolveAlertObserveTimeoutMs(
    (options as { observeTimeoutMs?: unknown } | null)
      ?.observeTimeoutMs,
  );
  return {
    async observe(source, alerts, scope) {
      if (alerts === null) return;
      await boundedObserve(
        observeD1(db, nowMs, source, alerts, scope),
        observeTimeoutMs,
      );
    },
    async raise(alert) {
      // Additive and idempotent per alert_key: an existing row (even
      // resolved or acked) is left exactly as it is, so a replay of
      // the same request never re-raises or clears an operator ack.
      const key = `${alert.source}:${alert.kind}:${alert.scope}`;
      const now = nowMs();
      const row = await db
        .prepare(
          `INSERT INTO alert_state
             (alert_key, source, kind, scope, severity, payload_json,
              first_seen_ms, last_seen_ms, resolved_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
           ON CONFLICT(alert_key) DO NOTHING
           RETURNING alert_key`,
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
        .first<{ alert_key: string }>();
      return row !== null && row !== undefined;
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
      if (!reason || reason.length > 200 || [...reason].some((c) => { const n = c.charCodeAt(0); return n < 32 || n === 127; })) return false;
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
