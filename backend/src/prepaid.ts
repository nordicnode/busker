// Provider prepaid caps (selective TS port of backend Space delta
// 48 files PASS 233 tar 2b731aef vs f77e819; Space publishes no
// read/download actions, so intent ported, not verbatim).
//
// Zero-loss: paid inference may draw only on prepaid balance that
// was manually topped up from revenue/credits already received.
// Auto-recharge is refused by schema (migration 0009 CHECK) and by
// this evaluator: any auto/bad row freezes the prepaid source
// fail-closed (other funding unaffected, frozen counts as $0).
// Cumulative valid manual net may never exceed the $10/month hard
// cap, never clamped; a topup taking net to >= $1 needs a distinct
// confirmer, so splitting evades neither bound. Env caps are
// lower-only: above-hard or malformed caps are invalid, never
// clamped. Prepaid balance never raises the daily pool or caps.
// Provider-side auto-recharge actually being off remains operator
// attestation, not proven here. Nothing here spends or tops up.
// Wired into completions admission (src/routes.ts via
// createPrepaidAdmission + index.ts): paid Free/Guest spendable
// pool shrinks to the prepaid ceiling below, Plus paid is bounded
// per request; an empty/frozen prepaid record admits no paid
// dispatch at all. Net is topups minus clawbacks, not decremented
// by spend, so cross-day cumulative draw still relies on the
// provider-side prepaid balance actually depleting/stopping.

export const PREPAID_HARD_CAP_USD_MICROS = 10_000_000; // $10/month
export const PREPAID_DAILY_HARD_CAP_USD_MICROS = 1_000_000; // $1/day
export const PREPAID_DUAL_CONTROL_THRESHOLD_USD_MICROS = 1_000_000;

export interface PrepaidCaps {
  dailyCapUsdMicros: number;
  monthlyCapUsdMicros: number;
  valid: boolean;
}

function parseCap(raw: string | undefined, hard: number): number | null {
  if (raw === undefined || raw === "") return hard;
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value > hard) return null;
  return value;
}

/** Lower-only env caps. Malformed/above-hard => valid:false. */
export function parsePrepaidCaps(env: {
  PREPAID_DAILY_CAP_USD_MICROS?: string;
  PREPAID_MONTHLY_CAP_USD_MICROS?: string;
}): PrepaidCaps {
  const daily = parseCap(
    env.PREPAID_DAILY_CAP_USD_MICROS,
    PREPAID_DAILY_HARD_CAP_USD_MICROS,
  );
  const monthly = parseCap(
    env.PREPAID_MONTHLY_CAP_USD_MICROS,
    PREPAID_HARD_CAP_USD_MICROS,
  );
  return {
    dailyCapUsdMicros: daily ?? 0,
    monthlyCapUsdMicros: monthly ?? 0,
    valid: daily !== null && monthly !== null,
  };
}

export interface PrepaidRow {
  kind: "topup" | "clawback";
  amountUsdMicros: number;
  autoRecharge: boolean;
  evidenceRef: string;
  writerId: string;
  confirmerId?: string | null;
}

export interface PrepaidStatus {
  /** Valid manual net only; frozen sources report usable 0. */
  netUsdMicros: number;
  usableUsdMicros: number;
  frozen: boolean;
  autoRechargeRows: number;
  badRows: number;
  capUsdMicros: number;
}

const ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

function isValidRow(row: PrepaidRow): boolean {
  return (
    (row.kind === "topup" || row.kind === "clawback") &&
    Number.isInteger(row.amountUsdMicros) &&
    row.amountUsdMicros >= 1 &&
    row.amountUsdMicros <= PREPAID_HARD_CAP_USD_MICROS &&
    typeof row.evidenceRef === "string" &&
    ID_RE.test(row.evidenceRef) &&
    typeof row.writerId === "string" &&
    ID_RE.test(row.writerId) &&
    (row.confirmerId == null || ID_RE.test(row.confirmerId))
  );
}

/**
 * Evaluate prepaid rows in write order. Any auto-recharge or bad
 * row, a net outside $0..$10, or a >=$1 topup without a distinct
 * confirmer freezes the source: usable $0, fail closed.
 */
export function evaluatePrepaid(rows: readonly PrepaidRow[]): PrepaidStatus {
  let net = 0;
  let auto = 0;
  let bad = 0;
  let frozen = false;
  if (!Array.isArray(rows)) {
    return {
      netUsdMicros: 0,
      usableUsdMicros: 0,
      frozen: true,
      autoRechargeRows: 0,
      badRows: 1,
      capUsdMicros: PREPAID_HARD_CAP_USD_MICROS,
    };
  }
  for (const row of rows) {
    if (typeof row !== "object" || row === null) {
      bad += 1;
      frozen = true;
      continue;
    }
    if (row.autoRecharge !== false) {
      auto += 1;
      frozen = true;
      continue;
    }
    if (!isValidRow(row)) {
      bad += 1;
      frozen = true;
      continue;
    }
    if (row.kind === "topup") {
      const next = net + row.amountUsdMicros;
      if (
        next >= PREPAID_DUAL_CONTROL_THRESHOLD_USD_MICROS &&
        (!row.confirmerId || row.confirmerId === row.writerId)
      ) {
        bad += 1;
        frozen = true;
        continue;
      }
      net = next;
    } else {
      net -= row.amountUsdMicros;
    }
    if (net < 0 || net > PREPAID_HARD_CAP_USD_MICROS) frozen = true;
  }
  return {
    netUsdMicros: net,
    usableUsdMicros: frozen ? 0 : Math.max(0, net),
    frozen,
    autoRechargeRows: auto,
    badRows: bad,
    capUsdMicros: PREPAID_HARD_CAP_USD_MICROS,
  };
}

export type PrepaidDecision =
  | { allowed: true; maxUsdMicros: number }
  | {
      allowed: false;
      reason:
        | "prepaid_frozen"
        | "prepaid_caps_invalid"
        | "pool_empty"
        | "prepaid_empty";
      maxUsdMicros: 0;
    };

/**
 * Admission bound for one paid request: min(requested, today's
 * pool, daily cap, usable prepaid net). Prepaid never raises the
 * pool; pool $0 or frozen prepaid admits nothing.
 */
export function authorizePrepaid(input: {
  rows: readonly PrepaidRow[];
  caps: PrepaidCaps;
  poolUsdMicros: number;
  requestedUsdMicros: number;
}): PrepaidDecision {
  // Caps are re-validated, not trusted via `valid` alone: a junk
  // cap figure (NaN/fractional/above-hard) with valid:true used
  // to flow into Math.min and could admit with a NaN ceiling.
  const caps = input.caps;
  if (
    !caps ||
    caps.valid !== true ||
    !Number.isSafeInteger(caps.dailyCapUsdMicros) ||
    caps.dailyCapUsdMicros < 0 ||
    caps.dailyCapUsdMicros > PREPAID_DAILY_HARD_CAP_USD_MICROS ||
    !Number.isSafeInteger(caps.monthlyCapUsdMicros) ||
    caps.monthlyCapUsdMicros < 0 ||
    caps.monthlyCapUsdMicros > PREPAID_HARD_CAP_USD_MICROS
  ) {
    return { allowed: false, reason: "prepaid_caps_invalid", maxUsdMicros: 0 };
  }
  const status = evaluatePrepaid(input.rows);
  if (status.frozen) {
    return { allowed: false, reason: "prepaid_frozen", maxUsdMicros: 0 };
  }
  if (
    !Number.isSafeInteger(input.poolUsdMicros) ||
    input.poolUsdMicros <= 0 ||
    !Number.isSafeInteger(input.requestedUsdMicros) ||
    input.requestedUsdMicros <= 0
  ) {
    return { allowed: false, reason: "pool_empty", maxUsdMicros: 0 };
  }
  const max = Math.min(
    input.requestedUsdMicros,
    input.poolUsdMicros,
    input.caps.dailyCapUsdMicros,
    input.caps.monthlyCapUsdMicros,
    status.usableUsdMicros,
  );
  if (max <= 0) {
    return { allowed: false, reason: "prepaid_empty", maxUsdMicros: 0 };
  }
  return { allowed: true, maxUsdMicros: max };
}

export interface PrepaidStore {
  listRows(): Promise<PrepaidRow[]>;
}

/** Hard ceiling for one prepaid funding read; lower-only. */
export const PREPAID_OP_TIMEOUT_MS = 2_000;
/** Funding rows counted at most; one more row throws, never a
 * partial list (a hidden auto-recharge row would unfreeze). */
export const PREPAID_MAX_ROWS = 100_000;

const PREPAID_OP_TIMED_OUT = Symbol("busker.prepaid.op_timed_out");

export function resolvePrepaidOpTimeoutMs(value: unknown): number {
  if (value === undefined) return PREPAID_OP_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1 ||
    (value as number) > PREPAID_OP_TIMEOUT_MS
  ) {
    throw new Error("prepaid_bad_op_timeout");
  }
  return value as number;
}

/** Completions admission port (src/routes.ts RouteDeps.prepaid).
 * One fresh read per admission decision; a broken store throws
 * and the caller fails paid closed, never fabricates a balance. */
export interface PrepaidAdmissionPort {
  authorize(input: {
    poolUsdMicros: number;
    requestedUsdMicros: number;
  }): Promise<PrepaidDecision>;
}

export function createPrepaidAdmission(
  store: PrepaidStore,
  caps: PrepaidCaps,
): PrepaidAdmissionPort {
  // Snapshot caps once: flipping getters cannot widen a cap
  // between construction and admission.
  const snapshot: PrepaidCaps = {
    dailyCapUsdMicros: caps?.dailyCapUsdMicros as number,
    monthlyCapUsdMicros: caps?.monthlyCapUsdMicros as number,
    valid: caps?.valid === true,
  };
  return {
    async authorize(input) {
      const rows = await store.listRows();
      return authorizePrepaid({
        rows,
        caps: snapshot,
        poolUsdMicros: input.poolUsdMicros,
        requestedUsdMicros: input.requestedUsdMicros,
      });
    },
  };
}

/** D1 reader over migration 0009. Broken store throws (fail closed
 * at the caller); never fabricates a balance.
 * PASS 333 selective hardening (nordicnode0012@gmail.com Space59
 * PASS 333 vs 547065e, funding abd9f1ea; repo-native, not
 * verbatim): the funding read is bounded in time and rows. A
 * hung provider_prepaid_topups query previously hung its caller
 * forever; now it races PREPAID_OP_TIMEOUT_MS (lower-only, junk
 * bound throws prepaid_bad_op_timeout at construction) and a
 * timeout throws prepaid_op_timed_out, so the caller fails
 * closed to $0 usable. A late landing is ignored and a late
 * rejection swallowed. */
export function createD1PrepaidStore(
  db: D1Database,
  options: { opTimeoutMs?: number } = {},
): PrepaidStore {
  const opTimeoutMs = resolvePrepaidOpTimeoutMs(
    (options as { opTimeoutMs?: unknown } | null)?.opTimeoutMs,
  );
  return {
    async listRows() {
      const read = Promise.resolve(db
        .prepare(
          `SELECT kind, amount_usd_micros, auto_recharge, evidence_ref,
                  writer_id, confirmer_id
             FROM provider_prepaid_topups ORDER BY created_at_ms, topup_id
             LIMIT ?`,
        )
        .bind(PREPAID_MAX_ROWS + 1)
        .all<{
          kind: string;
          amount_usd_micros: number;
          auto_recharge: number;
          evidence_ref: string;
          writer_id: string;
          confirmer_id: string | null;
        }>());
      read.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let result: Awaited<typeof read>;
      try {
        const raced = await Promise.race([
          read,
          new Promise<typeof PREPAID_OP_TIMED_OUT>((resolve) => {
            timer = setTimeout(
              () => resolve(PREPAID_OP_TIMED_OUT),
              opTimeoutMs,
            );
            (timer as { unref?: () => void }).unref?.();
          }),
        ]);
        if (raced === PREPAID_OP_TIMED_OUT) {
          throw new Error("prepaid_op_timed_out");
        }
        result = raced;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      if (
        !Array.isArray(result.results) ||
        result.results.length > PREPAID_MAX_ROWS
      ) {
        throw new Error("prepaid_rows_unbounded");
      }
      return result.results.map((r) => ({
        kind: r.kind as PrepaidRow["kind"],
        amountUsdMicros: r.amount_usd_micros,
        autoRecharge: r.auto_recharge !== 0,
        evidenceRef: r.evidence_ref,
        writerId: r.writer_id,
        confirmerId: r.confirmer_id,
      }));
    },
  };
}
