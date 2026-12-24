// Usage ledger events (selective TS port of backend Space delta
// ledger.mjs, PASS 227 bundle; no download actions, port of
// inspected rules). Audit-only: Durable Objects are the sole
// admission authority. Integer micro-USD pinned amounts
// (reserve=ceiling, settle=actual-ceiling, release/expire=-ceiling,
// adjust bounded by the $10 hard cap consumer-side). Strict key
// allowlists reject content fields producer- and consumer-side;
// validated bytes are the stored bytes (JSON snapshot read-once).
// Zero-cost BYOK/promo excluded from Busker paid sums; untagged
// counted paid. Idempotent, order-independent reconciliation.
//
// PASS 355 selective hardening (nordicnode0012@gmail.com Space59
// vs main 23ef369, crosscheck ce1c55ce body bounded,
// revenue-pool 5ab18039 body bounded; repo-native, not
// verbatim): validateLedgerEvent previously JSON.stringify'd
// the whole event body before any key/size check, so a poison
// row with a multi-megabyte extra field was copied whole on
// every reconciliation crosscheck. Now the key count/allowlist
// is checked first, fields are snapshotted once by name, and
// string lengths are refused before any regex/Date.parse work.
// reconcileLedger also caps the event array it will walk.
//
// PASS 341 selective hardening (nordicnode0012@gmail.com Space59
// delta 59 tar f195b0bc vs 3c04164, ledger 5553238e D1 bounded;
// repo-native, not verbatim — Space has no read/download actions):
// the ledger_events insert races LEDGER_DB_TIMEOUT_MS (lower-only
// override). A hung D1 previously hung insertEvent forever and the
// writer's retry never even started; now a timeout reports failure
// (the audit disagreement stays visible as a reconciliation delta,
// never a fabricated match), is not retried against a hung binding,
// and a late landing is idempotent (INSERT OR IGNORE) with any late
// rejection swallowed.

export const LEDGER_HARD_CAP_MICROS = 10_000_000;

// Settle cost provenance (zero-loss settle policy, routes.ts): a
// settle event carries reason "cost_source:<source>". Worst-case
// sources (reserved_unknown, provider_over_cap) must settle exactly
// the ceiling (the full reservation) and are summed separately so
// Open Books can label them as estimates, never hide them.
export const COST_SOURCE_REASON_PREFIX = "cost_source:";
export const SETTLE_COST_SOURCES = [
  "provider_reported", "reserved_unknown", "provider_over_cap", "not_dispatched",
] as const;
export type SettleCostSource = (typeof SETTLE_COST_SOURCES)[number];
const ESTIMATED_SETTLE_SOURCES: ReadonlySet<string> = new Set([
  "reserved_unknown", "provider_over_cap",
]);

export function costSourceReason(source: SettleCostSource): string {
  return COST_SOURCE_REASON_PREFIX + source;
}

/** Parsed cost source of a settle reason: undefined = no cost_source
 * tag (legacy/other reason), null = a cost_source tag that is junk. */
export function settleCostSource(
  reason: string | null,
): SettleCostSource | null | undefined {
  if (reason === null || !reason.startsWith(COST_SOURCE_REASON_PREFIX)) {
    return undefined;
  }
  const v = reason.slice(COST_SOURCE_REASON_PREFIX.length);
  return (SETTLE_COST_SOURCES as readonly string[]).includes(v)
    ? v as SettleCostSource : null;
}

export type LedgerKind = "reserve" | "settle" | "release" | "expire" | "adjust";
export type LedgerFunding = "paid" | "promo" | "byok";

export interface LedgerEvent {
  event_id: string;
  request_id: string;
  scope: "user" | "global";
  kind: LedgerKind;
  funding: LedgerFunding;
  amount_usd_micros: number;
  ceiling_usd_micros: number;
  actual_usd_micros: number | null;
  day: string;
  provider_request_id: string | null;
  model: string | null;
  reason: string | null;
  ts: string;
}

const KEYS = new Set([
  "event_id", "request_id", "scope", "kind", "funding",
  "amount_usd_micros", "ceiling_usd_micros", "actual_usd_micros",
  "day", "provider_request_id", "model", "reason", "ts",
]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
// Real model ids are provider/model (usage-ledger.ts shape); the
// plain ID charset made every real settle unstoreable.
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function isRealDay(day: string): boolean {
  const d = new Date(day + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

/** Validate one event; null refuses the whole event. Forged paid
 * settle actual/ceiling above the $10 hard cap is refused;
 * zero-cost audit events are exempt from the bound. */
export function validateLedgerEvent(input: unknown): LedgerEvent | null {
  let e: Record<string, unknown>;
  try {
    if (typeof input !== "object" || input === null ||
        Array.isArray(input)) return null;
    const raw = input as Record<string, unknown>;
    const keys = Object.keys(raw);
    // Body bound first: never copy/stringify an oversize or
    // off-allowlist body to find out it is junk.
    if (keys.length > KEYS.size) return null;
    if (keys.some((k) => !KEYS.has(k))) return null;
    // Single-read snapshot by name: flipping/throwing getters
    // refuse or ship exactly as first read, never re-read.
    e = {};
    for (const k of keys) e[k] = raw[k];
  } catch {
    return null;
  }
  const id = (v: unknown) =>
    typeof v === "string" && v.length <= 128 && ID.test(v);
  if (!id(e.event_id) || !id(e.request_id)) return null;
  if (e.scope !== "user" && e.scope !== "global") return null;
  if (!["reserve", "settle", "release", "expire", "adjust"].includes(e.kind as string)) return null;
  const funding = (e.funding ?? "paid") as string;
  if (!["paid", "promo", "byok"].includes(funding)) return null;
  const amount = e.amount_usd_micros;
  const ceiling = e.ceiling_usd_micros;
  const actual = e.actual_usd_micros ?? null;
  if (!Number.isInteger(amount) || !Number.isInteger(ceiling) ||
      (ceiling as number) < 0) return null;
  if (actual !== null && (!Number.isInteger(actual) || (actual as number) < 0)) return null;
  if (typeof e.day !== "string" || e.day.length !== 10 ||
      !DAY.test(e.day) || !isRealDay(e.day)) return null;
  if (typeof e.ts !== "string" || e.ts.length > 64 ||
      Number.isNaN(Date.parse(e.ts))) return null;
  const providerRequestId = e.provider_request_id ?? null;
  if (providerRequestId !== null && !id(providerRequestId)) return null;
  const model = e.model ?? null;
  if (
    model !== null &&
    (typeof model !== "string" || model.length > 256 ||
      !MODEL.test(model) ||
      model.includes("//") || model.endsWith("/") || model.endsWith(":"))
  ) return null;
  const reason = e.reason ?? null;
  if (reason !== null &&
      (typeof reason !== "string" || reason.length > 200 ||
       [...reason].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))) return null;

  const amt = amount as number;
  const ceil = ceiling as number;
  const act = actual as number | null;
  // Pinned amounts per kind.
  if (e.kind === "reserve" && amt !== ceil) return null;
  if (e.kind === "settle" && (act === null || amt !== act - ceil)) return null;
  if ((e.kind === "release" || e.kind === "expire") && amt !== -ceil) return null;
  // A cost_source tag must be known, and a worst-case settle must be
  // exactly the full ceiling: an "estimated" settle below the
  // reservation would be the old fail-open $0 under a new label.
  const source = settleCostSource(reason as string | null);
  if (source === null) return null;
  if (source !== undefined) {
    if (e.kind !== "settle") return null;
    if (ESTIMATED_SETTLE_SOURCES.has(source) && act !== ceil) return null;
    if (source === "not_dispatched" && act !== 0) return null;
  }
  if (funding === "paid") {
    if (ceil > LEDGER_HARD_CAP_MICROS) return null;
    if (act !== null && act > LEDGER_HARD_CAP_MICROS) return null;
    if (e.kind === "adjust" && Math.abs(amt) > LEDGER_HARD_CAP_MICROS) return null;
  }
  return {
    event_id: e.event_id as string,
    request_id: e.request_id as string,
    scope: e.scope,
    kind: e.kind as LedgerKind,
    funding: funding as LedgerFunding,
    amount_usd_micros: amt,
    ceiling_usd_micros: ceil,
    actual_usd_micros: act,
    day: e.day,
    provider_request_id: (e.provider_request_id ?? null) as string | null,
    model: (e.model ?? null) as string | null,
    reason: reason as string | null,
    ts: e.ts,
  };
}

/** Hard ceiling for one ledger_events D1 op; callers may only
 * lower it. */
export const LEDGER_DB_TIMEOUT_MS = 2_000;
const LEDGER_TIMED_OUT = Symbol("busker.ledger.db_timed_out");

/** Lower-only override: 1..LEDGER_DB_TIMEOUT_MS, else the option
 * is not accepted (a slower bound could wedge the audit writer
 * past every other guard). */
export function resolveLedgerDbTimeoutMs(value: unknown): number {
  if (value === undefined) return LEDGER_DB_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1 ||
    (value as number) > LEDGER_DB_TIMEOUT_MS
  ) {
    throw new Error("ledger_bad_db_timeout");
  }
  return value as number;
}

export interface LedgerDbOptions {
  /** Lower-only: safe integer 1..LEDGER_DB_TIMEOUT_MS. */
  opTimeoutMs?: number;
}

async function boundedLedgerOp<T>(
  work: Promise<T>,
  opTimeoutMs: number,
): Promise<T> {
  const op = Promise.resolve(work);
  op.catch(() => undefined); // late rejection never unhandled
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raced = await Promise.race([
      op,
      new Promise<typeof LEDGER_TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(LEDGER_TIMED_OUT), opTimeoutMs);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    if (raced === LEDGER_TIMED_OUT) {
      throw new Error("ledger_op_timed_out");
    }
    return raced;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Insert validates at the store boundary; duplicate event_id is an
 * idempotent no-op (INSERT OR IGNORE), never a double count. The
 * D1 run is bounded (PASS 341): a timeout throws
 * ledger_op_timed_out, a junk bound throws ledger_bad_db_timeout
 * before the database is touched. */
export async function insertEvent(
  db: D1Database,
  input: unknown,
  options?: LedgerDbOptions,
): Promise<boolean> {
  const opTimeoutMs = resolveLedgerDbTimeoutMs(
    (options as LedgerDbOptions | null)?.opTimeoutMs,
  );
  const e = validateLedgerEvent(input);
  if (!e) return false;
  await boundedLedgerOp(
    db
      .prepare(
        "INSERT OR IGNORE INTO ledger_events (event_id, request_id, scope, kind," +
          " funding, amount_usd_micros, ceiling_usd_micros, actual_usd_micros," +
          " day, provider_request_id, model, reason, ts)" +
          " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        e.event_id, e.request_id, e.scope, e.kind, e.funding,
        e.amount_usd_micros, e.ceiling_usd_micros, e.actual_usd_micros,
        e.day, e.provider_request_id, e.model, e.reason, e.ts,
      )
      .run(),
    opTimeoutMs,
  );
  return true;
}

export interface LedgerEventsPort {
  /** True when the event is durably recorded (or already was). */
  record(event: LedgerEvent): Promise<boolean>;
}

/** D1 writer (migration 0008 ledger_events). One retry: the
 * primary-key ignore makes a replayed insert a no-op, so a
 * transient D1 failure gets a second chance without ever
 * double-counting a reserve or settle. Junk is refused before
 * SQL by insertEvent's validation, never clamped into the books. */
export function createD1LedgerEvents(
  db: D1Database,
  options?: LedgerDbOptions,
): LedgerEventsPort {
  // Junk bound is a wiring bug: throw at construction, never run
  // unbounded (PASS 341).
  const opTimeoutMs = resolveLedgerDbTimeoutMs(
    (options as LedgerDbOptions | null)?.opTimeoutMs,
  );
  return {
    async record(event) {
      if (!validateLedgerEvent(event)) return false;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await insertEvent(db, event, { opTimeoutMs });
        } catch (err) {
          // A timeout is not retried: the binding is hung, and a
          // late landing is idempotent, so report failure now
          // (visible reconciliation delta) instead of queueing a
          // second hung op. Other transient failures retry once;
          // the caller never turns an audit-write failure into a
          // second spend.
          if (err instanceof Error &&
              err.message === "ledger_op_timed_out") return false;
        }
      }
      return false;
    },
  };
}

export interface LedgerEventInput {
  requestId: string;
  ceilingUsdMicros: number;
  funding: LedgerFunding;
  day: string;
  model?: string | null;
  ts: string;
}

/** Global-scope reserve event for one admitted request. The
 * deterministic event id makes writer retries/replays idempotent.
 * Null refuses (junk id/day/amount) rather than inventing a row.
 * Global only: ledger_events has no user column, and the readers
 * (cost-ledger reconciliation, Open Books) sum global scope;
 * a user-scope mirror would double-count if ever summed. */
export function buildReserveEvent(input: LedgerEventInput): LedgerEvent | null {
  return validateLedgerEvent({
    event_id: `${input.requestId}:reserve`,
    request_id: input.requestId,
    scope: "global",
    kind: "reserve",
    funding: input.funding,
    amount_usd_micros: input.ceilingUsdMicros,
    ceiling_usd_micros: input.ceilingUsdMicros,
    actual_usd_micros: null,
    day: input.day,
    provider_request_id: null,
    model: input.model ?? null,
    reason: null,
    ts: input.ts,
  });
}

/** Global-scope settle event: amount pinned actual - ceiling,
 * reason carries the cost provenance so estimated settles
 * (reserved_unknown / provider_over_cap) stay labelled. */
export function buildSettleEvent(
  input: LedgerEventInput & {
    actualUsdMicros: number;
    costSource: SettleCostSource;
  },
): LedgerEvent | null {
  return validateLedgerEvent({
    event_id: `${input.requestId}:settle`,
    request_id: input.requestId,
    scope: "global",
    kind: "settle",
    funding: input.funding,
    amount_usd_micros: input.actualUsdMicros - input.ceilingUsdMicros,
    ceiling_usd_micros: input.ceilingUsdMicros,
    actual_usd_micros: input.actualUsdMicros,
    day: input.day,
    provider_request_id: null,
    model: input.model ?? null,
    reason: costSourceReason(input.costSource),
    ts: input.ts,
  });
}

export interface ReconcileResult {
  paidSettledMicros: number;
  /** Part of paidSettledMicros charged as a worst case (cost unknown
   * after dispatch, or provider reported above the reservation). */
  paidEstimatedMicros: number;
  paidEstimatedSettles: number;
  discrepancies: string[];
}

/**
 * Reconcile one day's events (any order, duplicates by event_id
 * ignored): paid settled sum excludes zero-cost BYOK/promo;
 * discrepancies flag second reserve/terminal per request+scope,
 * terminal without reserve, funding mismatch, and per-scope
 * duplicate provider_request_id on settles. Garbage input throws
 * rather than fabricating $0.
 */
/** Hard bound on events one reconciliation will walk; callers
 * LIMIT below this, a direct oversize body refuses whole. */
export const RECONCILE_MAX_EVENTS = 100_000;

export function reconcileLedger(events: unknown[], day: string): ReconcileResult {
  if (typeof day !== "string" || day.length !== 10 ||
      !DAY.test(day) || !isRealDay(day)) throw new Error("invalid_day");
  if (!Array.isArray(events) || events.length > RECONCILE_MAX_EVENTS) {
    throw new Error("invalid_ledger_event");
  }
  const seen = new Set<string>();
  const valid: LedgerEvent[] = [];
  for (const raw of events) {
    const e = validateLedgerEvent(raw);
    if (!e) throw new Error("invalid_ledger_event");
    if (seen.has(e.event_id)) continue;
    seen.add(e.event_id);
    if (e.day === day) valid.push(e);
  }
  const discrepancies: string[] = [];
  let paidSettled = 0;
  let paidEstimated = 0;
  let paidEstimatedSettles = 0;
  const byKey = new Map<string, LedgerEvent[]>();
  for (const e of valid) {
    const key = `${e.request_id}:${e.scope}`;
    byKey.set(key, [...(byKey.get(key) ?? []), e]);
  }
  const providerIds = new Map<string, string>();
  for (const [key, group] of byKey) {
    const reserves = group.filter((e) => e.kind === "reserve");
    const terminals = group.filter((e) =>
      ["settle", "release", "expire"].includes(e.kind));
    if (reserves.length > 1) discrepancies.push(`second_reserve:${key}`);
    if (terminals.length > 1) discrepancies.push(`second_terminal:${key}`);
    if (terminals.length > 0 && reserves.length === 0) {
      discrepancies.push(`terminal_without_reserve:${key}`);
    }
    const reserve = reserves[0];
    for (const t of terminals) {
      if (reserve && t.funding !== reserve.funding) {
        discrepancies.push(`funding_mismatch:${key}`);
      }
      if (t.kind === "settle" && t.funding === "paid") {
        paidSettled += t.actual_usd_micros ?? 0;
        const source = settleCostSource(t.reason);
        if (source && ESTIMATED_SETTLE_SOURCES.has(source)) {
          paidEstimated += t.actual_usd_micros ?? 0;
          paidEstimatedSettles += 1;
        }
      }
      if (t.kind === "settle" && t.provider_request_id) {
        const pkey = `${t.scope}:${t.provider_request_id}`;
        const prior = providerIds.get(pkey);
        if (prior && prior !== t.request_id) {
          discrepancies.push(`dup_provider_id:${pkey}`);
        }
        providerIds.set(pkey, t.request_id);
      }
    }
  }
  return {
    paidSettledMicros: paidSettled,
    paidEstimatedMicros: paidEstimated,
    paidEstimatedSettles,
    discrepancies: discrepancies.sort(),
  };
}
