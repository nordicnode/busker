// Provider-cap caller/source: the missing half of the provider-cap
// alert observer (src/alerts.ts observeProviderCapAlerts). Until
// now nothing called it and no per-provider spent/cap source
// existed, so provider_cap_threshold_80/95/exceeded could never
// fire in production and a provider approaching its prepaid
// ceiling was invisible until a provider_over_cap settle.
//
// Source of truth, all server-side, aggregates only:
// - provider: the one configured real provider id
//   (BUSKER_PROVIDER_ID). Only deepseek/fireworks have alert
//   sources (migration 0011); any other id observes nothing and
//   standing alerts stay untouched (never misrouted).
// - cap: min(lower-only monthly env cap, usable prepaid net).
//   Prepaid rows carry no provider column because exactly one
//   real provider is configured at a time; the prepaid balance
//   is that provider's ceiling. Frozen/invalid caps = cap $0,
//   which the observer raises as provider_cap_exceeded critical
//   (paid is already refused by prepaid admission then; the
//   alert makes the resting state visible, ackable, and
//   sink-deliverable instead of silent).
// - spent: month-to-date settled cost from usage_ledger
//   (cost > 0 rows only; promo $0 rows never count). Model
//   strings are bare provider model names, so attribution is
//   "the configured provider" — switching provider mid-month
//   overstates the new provider's spent, which fails closed
//   (warns early), never under.
// - reserved: today's live budget holds, passed by routes from
//   the same budget status pool alerts already read.
//
// Fail closed: a broken/hung/junk D1 read observes nothing
// (do-not-reconcile, standing alerts untouched) and returns a
// 503 verdict; the caller contains it like pool alerts. Nothing
// here spends, tops up, or calls a provider.

import {
  observeProviderCapAlerts,
  type AlertPort,
  type ObserveVerdict,
} from "./alerts.ts";
import {
  evaluatePrepaid,
  type PrepaidCaps,
  type PrepaidStore,
} from "./prepaid.ts";

export const PROVIDER_CAP_PROVIDERS = ["deepseek", "fireworks"] as const;
export type ProviderCapProvider = (typeof PROVIDER_CAP_PROVIDERS)[number];

/** Hard ceiling for the month-spent aggregate read; lower-only. */
export const PROVIDER_CAP_OP_TIMEOUT_MS = 2_000;
const TIMED_OUT = Symbol("busker.provider_cap.op_timed_out");

export function resolveProviderCapOpTimeoutMs(value: unknown): number {
  if (value === undefined) return PROVIDER_CAP_OP_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1 ||
    (value as number) > PROVIDER_CAP_OP_TIMEOUT_MS
  ) {
    throw new Error("provider_cap_bad_op_timeout");
  }
  return value as number;
}

export interface ProviderCapSnapshot {
  provider: ProviderCapProvider;
  cap_micro_usd: number;
  spent_micro_usd: number;
  reserved_micro_usd: number;
  day: string;
  month: string;
}

function isCount(v: unknown): v is number {
  return Number.isSafeInteger(v) && (v as number) >= 0;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Pure snapshot builder; null = do not observe (unsupported
 * provider, junk figures, unreal day). Caps are re-validated,
 * never trusted via `valid` alone; frozen prepaid or invalid
 * caps collapse the cap to $0 rather than clamping upward. */
export function buildProviderCapSnapshot(input: {
  providerId: unknown;
  caps: PrepaidCaps;
  prepaidRows: unknown;
  monthSpentUsdMicros: unknown;
  reservedUsdMicros: unknown;
  day: unknown;
}): ProviderCapSnapshot | null {
  try {
    const provider = input.providerId;
    if (
      provider !== "deepseek" && provider !== "fireworks"
    ) return null;
    const day = input.day;
    if (typeof day !== "string" || !DAY.test(day)) return null;
    const parsed = new Date(`${day}T00:00:00Z`);
    if (
      Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== day
    ) return null;
    if (!isCount(input.monthSpentUsdMicros)) return null;
    if (!isCount(input.reservedUsdMicros)) return null;
    const caps = input.caps;
    const capsValid = caps?.valid === true &&
      isCount(caps.monthlyCapUsdMicros) &&
      caps.monthlyCapUsdMicros <= 10_000_000;
    const status = evaluatePrepaid(
      input.prepaidRows as Parameters<typeof evaluatePrepaid>[0],
    );
    const cap = capsValid && !status.frozen
      ? Math.min(caps.monthlyCapUsdMicros, status.usableUsdMicros)
      : 0;
    return {
      provider,
      cap_micro_usd: cap,
      spent_micro_usd: input.monthSpentUsdMicros,
      reserved_micro_usd: input.reservedUsdMicros,
      day,
      month: day.slice(0, 7),
    };
  } catch {
    return null;
  }
}

interface MonthSpentDb {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      first<T>(): Promise<T | null>;
    };
  };
}

/** Month-to-date settled paid spend from usage_ledger. Strict:
 * junk aggregate (negative/fractional/unsafe/missing row) throws
 * so the caller observes nothing instead of a fabricated $0
 * that would resolve a standing critical. Bounded in time;
 * a late landing is ignored, a late rejection swallowed. */
export async function readMonthSpentUsdMicros(
  db: MonthSpentDb,
  day: string,
  opTimeoutMs: number = PROVIDER_CAP_OP_TIMEOUT_MS,
): Promise<number> {
  if (!DAY.test(day)) throw new Error("provider_cap_bad_day");
  const monthStart = `${day.slice(0, 7)}-01T00:00:00Z`;
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  const next = m === 12
    ? `${y + 1}-01-01T00:00:00Z`
    : `${y}-${String(m + 1).padStart(2, "0")}-01T00:00:00Z`;
  const read = Promise.resolve(db
    .prepare(
      `SELECT COALESCE(SUM(cost_usd_micros), 0) AS spent,
              COUNT(*) AS rows
         FROM usage_ledger
        WHERE ts >= ? AND ts < ? AND cost_usd_micros > 0`,
    )
    .bind(monthStart, next)
    .first<{ spent: unknown; rows: unknown }>());
  read.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raced = await Promise.race([
      read,
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), opTimeoutMs);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    if (raced === TIMED_OUT) throw new Error("provider_cap_op_timed_out");
    if (!raced || !isCount(raced.spent) || !isCount(raced.rows)) {
      throw new Error("provider_cap_spent_unreadable");
    }
    return raced.spent;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Routes-facing port (RouteDeps.providerCap). observe() never
 * throws; every failure is a 503 verdict and reconciles
 * nothing. */
export interface ProviderCapPort {
  observe(input: {
    day: string;
    reservedUsdMicros: number;
  }): Promise<ObserveVerdict>;
}

export function createProviderCapObserver(deps: {
  alerts: AlertPort;
  db: MonthSpentDb;
  prepaidStore: PrepaidStore;
  caps: PrepaidCaps;
  providerId: string;
  opTimeoutMs?: number;
}): ProviderCapPort {
  const opTimeoutMs = resolveProviderCapOpTimeoutMs(deps.opTimeoutMs);
  // Snapshot caps/provider once: flipping getters cannot widen
  // the cap or reroute the source between construction and use.
  const caps: PrepaidCaps = {
    dailyCapUsdMicros: deps.caps?.dailyCapUsdMicros as number,
    monthlyCapUsdMicros: deps.caps?.monthlyCapUsdMicros as number,
    valid: deps.caps?.valid === true,
  };
  const providerId = deps.providerId;
  const fail: ObserveVerdict = {
    ok: false, observed: false, status: 503,
    error: "money_alert_unavailable",
  };
  return {
    async observe(input) {
      try {
        const day = input?.day;
        const reserved = input?.reservedUsdMicros;
        if (typeof day !== "string" || !isCount(reserved)) return fail;
        const [rows, spent] = await Promise.all([
          deps.prepaidStore.listRows(),
          readMonthSpentUsdMicros(deps.db, day, opTimeoutMs),
        ]);
        const snapshot = buildProviderCapSnapshot({
          providerId,
          caps,
          prepaidRows: rows,
          monthSpentUsdMicros: spent,
          reservedUsdMicros: reserved,
          day,
        });
        if (!snapshot) return fail;
        return await observeProviderCapAlerts({
          alerts: deps.alerts,
          input: snapshot,
        });
      } catch {
        return fail;
      }
    },
  };
}

/** /v1/config terms: wired only with a configured real provider
 * whose id has an alert source; the cap source and thresholds
 * are named, figures stay server-side. */
export function providerCapConfigView(env: {
  BUSKER_REAL_PROVIDER?: string;
  BUSKER_PROVIDER_ID?: string;
}, providerConfigured: boolean) {
  const providerId = env?.BUSKER_PROVIDER_ID;
  const supported = providerId === "deepseek" ||
    providerId === "fireworks";
  const wired = providerConfigured &&
    env?.BUSKER_REAL_PROVIDER === "1" && supported;
  return {
    wired,
    provider: wired ? providerId : null,
    source: wired ? `provider_${providerId}` : null,
    cap_source: "min(monthly_cap, usable_prepaid_net)",
    spent_source: "usage_ledger month-to-date settled cost>0",
    thresholds_bps: [8000, 9500],
    exceeded_blocks_paid_until_acked: true,
    unsupported_provider_observes_nothing: true,
  };
}
