// Prepaid topup writer, inert end to end. The writer half that
// was missing: src/prepaid.ts could only read/evaluate the
// provider_prepaid_topups table (migration 0009) and completions
// admission already fails paid closed on an empty table, but an
// operator manual topup had no code path into the table at all.
//
// What exists here:
// - validatePrepaidTopup: strict single-read snapshot. Manual
//   topup/clawback only; auto_recharge, payment/card fields, or
//   any extra key refuses the whole request, never echoed.
// - createD1PrepaidTopupWriter: the real D1 writer, re-checking
//   the evaluator's rules before writing (migration 0009's
//   requirement): a frozen existing record refuses new rows, a
//   candidate that would freeze (net outside $0..$10, clawback
//   below $0, >= $1 cumulative topup without a distinct
//   confirmer) is refused, never clamped. The insert itself is
//   one conditional statement re-checking id uniqueness, no
//   auto-recharge rows, the $0..$10 net bound, and dual control
//   atomically, so a racing writer cannot slip past the
//   pre-read. Exact replay on topup_id is already_recorded with
//   no second write; same id, different terms is a conflict.
// - POST /v1/prepaid/topup: wired in src/index.ts but HARD
//   DISABLED. It authenticates, validates, and returns a
//   preview with recorded:false / stored:false; the writer is
//   never called on any path, so the prepaid table stays empty
//   and paid admission keeps refusing prepaid_empty. Enabling
//   it needs an operator authorisation story (today any
//   authenticated user could ask, so preview is own-writer
//   only), evidence that a topup was funded from revenue/
//   credits already received, plus Mikey's go-ahead; no env/KV
//   flag flips it.
// Zero-loss: nothing here tops up, spends, or contacts a
// provider; recording a topup would only ever bound paid
// dispatch to balance already manually funded.
import {
  evaluatePrepaid,
  PREPAID_DAILY_HARD_CAP_USD_MICROS,
  PREPAID_DUAL_CONTROL_THRESHOLD_USD_MICROS,
  PREPAID_HARD_CAP_USD_MICROS,
  PREPAID_MAX_ROWS,
  type PrepaidRow,
} from "./prepaid.ts";
import { boundedOp, readBoundedText } from "./bounded-body.ts";

/** PASS 359 selective (nordicnode0012@gmail.com operator
 * f48530a3 body/auth bounded, repo-native, not verbatim):
 * kill-switch load, authenticate and the writer awaited
 * unbounded, and the body was buffered whole by
 * request.text() before the size check (junk/absent
 * Content-Length sailed past the declared pre-check).
 * Deps race OPERATOR_RPC_TIMEOUT_MS (lower-only
 * rpcTimeoutMs; junk config fails closed 503 before any
 * dep is called), only explicit paused:false proceeds,
 * and the body streams under the byte cap. Writer stays
 * hard-disabled; timeout never records a topup. */
export const OPERATOR_RPC_TIMEOUT_MS = 2_000;

export function resolveOperatorRpcTimeoutMs(
  value: unknown,
): number | null {
  if (value === undefined) return OPERATOR_RPC_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || (value as number) < 1 ||
      (value as number) > OPERATOR_RPC_TIMEOUT_MS) return null;
  return value as number;
}

export const PREPAID_TOPUP_ROUTE = "/v1/prepaid/topup";
export const PREPAID_TOPUP_MAX_BODY_BYTES = 1024;
/** Hard off. Not env/KV: flipping this is a code change. */
export const PREPAID_TOPUP_WRITER_ENABLED = false;

export interface PrepaidTopup {
  topup_id: string;
  kind: "topup" | "clawback";
  amount_usd_micros: number;
  evidence_ref: string;
  writer_id: string;
  confirmer_id: string | null;
  created_at_ms: number;
}

const ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const REQUIRED = [
  "topup_id", "kind", "amount_usd_micros", "evidence_ref",
  "writer_id", "created_at_ms",
];
const KEYS = [...REQUIRED, "confirmer_id"];
const MAX_BACKDATE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_MS = 5 * 60 * 1000;

/** Strict snapshot; null refuses. created_at_ms may lag the
 * manual topup by at most 7 days (evidence recording) and may
 * not be future-dated beyond clock skew. */
export function validatePrepaidTopup(
  input: unknown,
  nowMs: number,
): PrepaidTopup | null {
  try {
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) return null;
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      return null;
    }
    const r = input as Record<string, unknown>;
    const keys = Object.keys(r);
    if (keys.some((k) => !KEYS.includes(k))
        || REQUIRED.some((k) => !keys.includes(k))) {
      return null;
    }
    const topupId = r.topup_id;
    const kind = r.kind;
    const amount = r.amount_usd_micros;
    const evidenceRef = r.evidence_ref;
    const writerId = r.writer_id;
    const confirmerId = r.confirmer_id ?? null;
    const createdAtMs = r.created_at_ms;
    if (typeof topupId !== "string" || !ID_RE.test(topupId)) return null;
    if (kind !== "topup" && kind !== "clawback") return null;
    if (!Number.isSafeInteger(amount)
        || (amount as number) < 1
        || (amount as number) > PREPAID_HARD_CAP_USD_MICROS) return null;
    if (typeof evidenceRef !== "string" || !ID_RE.test(evidenceRef)) {
      return null;
    }
    if (typeof writerId !== "string" || !ID_RE.test(writerId)) return null;
    if (confirmerId !== null
        && (typeof confirmerId !== "string"
          || !ID_RE.test(confirmerId)
          || confirmerId === writerId)) return null;
    if (!Number.isSafeInteger(createdAtMs)) return null;
    const created = createdAtMs as number;
    if (created < nowMs - MAX_BACKDATE_MS
        || created > nowMs + MAX_FUTURE_MS) return null;
    return {
      topup_id: topupId,
      kind,
      amount_usd_micros: amount as number,
      evidence_ref: evidenceRef,
      writer_id: writerId,
      confirmer_id: confirmerId as string | null,
      created_at_ms: created,
    };
  } catch {
    return null;
  }
}

export type PrepaidTopupOutcome =
  | "recorded" | "already_recorded" | "conflict" | "invalid"
  | "refused" | "frozen" | "unavailable";

export interface PrepaidTopupWriter {
  record(input: unknown, nowMs: number): Promise<{
    outcome: PrepaidTopupOutcome;
    recorded: boolean;
    spend_authority: false;
  }>;
}

interface TopupDbRow {
  topup_id: string;
  kind: string;
  amount_usd_micros: number;
  auto_recharge: number;
  evidence_ref: string;
  writer_id: string;
  confirmer_id: string | null;
  created_at_ms: number;
}

interface TopupDb {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      first<T>(): Promise<T | null>;
      all<T>(): Promise<{ results: T[] }>;
      run(): Promise<{ meta?: { changes?: number } }>;
    };
  };
}

const SELECT_SQL =
  "SELECT topup_id, kind, amount_usd_micros, auto_recharge," +
  " evidence_ref, writer_id, confirmer_id, created_at_ms" +
  " FROM provider_prepaid_topups ORDER BY created_at_ms, topup_id" +
  " LIMIT ?";
const NET_SQL =
  "(SELECT COALESCE(SUM(CASE WHEN kind = 'topup'" +
  " THEN amount_usd_micros ELSE -amount_usd_micros END), 0)" +
  " FROM provider_prepaid_topups)";
// One conditional statement: the cap/dual-control/id re-checks
// and the insert are atomic, so concurrent writers serialise on
// the table instead of both passing a stale pre-read.
const INSERT_SQL =
  "INSERT INTO provider_prepaid_topups" +
  " (topup_id, kind, amount_usd_micros, auto_recharge," +
  " evidence_ref, writer_id, confirmer_id, created_at_ms)" +
  " SELECT ?, ?, ?, 0, ?, ?, ?, ?" +
  " WHERE NOT EXISTS (SELECT 1 FROM provider_prepaid_topups" +
  " WHERE topup_id = ?)" +
  " AND NOT EXISTS (SELECT 1 FROM provider_prepaid_topups" +
  " WHERE auto_recharge <> 0)" +
  ` AND ${NET_SQL} + ? BETWEEN 0 AND ${PREPAID_HARD_CAP_USD_MICROS}` +
  ` AND (? = 'clawback' OR ${NET_SQL} + ? <` +
  ` ${PREPAID_DUAL_CONTROL_THRESHOLD_USD_MICROS}` +
  " OR (? IS NOT NULL AND ? <> ?))";

function sameTopup(row: TopupDbRow, topup: PrepaidTopup): boolean {
  return row.kind === topup.kind
    && row.amount_usd_micros === topup.amount_usd_micros
    && row.auto_recharge === 0
    && row.evidence_ref === topup.evidence_ref
    && row.writer_id === topup.writer_id
    && row.confirmer_id === topup.confirmer_id
    && row.created_at_ms === topup.created_at_ms;
}

function toPrepaidRow(row: TopupDbRow): PrepaidRow {
  return {
    kind: row.kind as PrepaidRow["kind"],
    amountUsdMicros: row.amount_usd_micros,
    autoRecharge: row.auto_recharge !== 0,
    evidenceRef: row.evidence_ref,
    writerId: row.writer_id,
    confirmerId: row.confirmer_id,
  };
}

export function createD1PrepaidTopupWriter(
  db: TopupDb,
): PrepaidTopupWriter {
  const result = (outcome: PrepaidTopupOutcome) => ({
    outcome,
    recorded: outcome === "recorded" || outcome === "already_recorded",
    spend_authority: false as const,
  });
  async function listRows(): Promise<TopupDbRow[]> {
    const { results } = await db.prepare(SELECT_SQL)
      .bind(PREPAID_MAX_ROWS + 1).all<TopupDbRow>();
    if (!Array.isArray(results) || results.length > PREPAID_MAX_ROWS) {
      throw new Error("prepaid_rows_unbounded");
    }
    return results;
  }
  return {
    async record(input, nowMs) {
      const topup = validatePrepaidTopup(input, nowMs);
      if (!topup) return result("invalid");
      let rows: TopupDbRow[];
      try {
        rows = await listRows();
      } catch {
        return result("unavailable");
      }
      const existing = rows.find((r) => r.topup_id === topup.topup_id);
      if (existing) {
        return result(sameTopup(existing, topup)
          ? "already_recorded" : "conflict");
      }
      const status = evaluatePrepaid(rows.map(toPrepaidRow));
      if (status.frozen) return result("frozen");
      const candidate: PrepaidRow = {
        kind: topup.kind,
        amountUsdMicros: topup.amount_usd_micros,
        autoRecharge: false,
        evidenceRef: topup.evidence_ref,
        writerId: topup.writer_id,
        confirmerId: topup.confirmer_id,
      };
      // Refuse (never clamp) anything the evaluator would
      // freeze: net over the $10 cap, clawback below $0, or a
      // >= $1 cumulative topup without a distinct confirmer.
      // Evaluate in the reader's order (created_at_ms, topup_id)
      // so a backdated candidate is judged where it will sit.
      const ordered = [
        ...rows.map((r) => ({
          at: r.created_at_ms, id: r.topup_id, row: toPrepaidRow(r),
        })),
        { at: topup.created_at_ms, id: topup.topup_id, row: candidate },
      ].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
      if (evaluatePrepaid(ordered.map((o) => o.row)).frozen) {
        return result("refused");
      }
      const delta = topup.kind === "topup"
        ? topup.amount_usd_micros : -topup.amount_usd_micros;
      try {
        const inserted = await db.prepare(INSERT_SQL).bind(
          topup.topup_id, topup.kind, topup.amount_usd_micros,
          topup.evidence_ref, topup.writer_id, topup.confirmer_id,
          topup.created_at_ms,
          topup.topup_id, delta, topup.kind, delta,
          topup.confirmer_id, topup.confirmer_id, topup.writer_id,
        ).run();
        if (inserted.meta?.changes === 1) return result("recorded");
        // A racing writer moved first or the atomic re-check
        // refused: re-read and classify honestly.
        const now = (await listRows())
          .find((r) => r.topup_id === topup.topup_id);
        if (now) {
          return result(sameTopup(now, topup)
            ? "already_recorded" : "conflict");
        }
        return result("refused");
      } catch {
        try {
          const now = (await listRows())
            .find((r) => r.topup_id === topup.topup_id);
          if (now && sameTopup(now, topup)) {
            return result("already_recorded");
          }
          if (now) return result("conflict");
        } catch { /* fall through */ }
        return result("unavailable");
      }
    },
  };
}

export interface PrepaidTopupDeps {
  writer: PrepaidTopupWriter;
  authenticate(request: Request): Promise<{ sub: string } | Response>;
  loadKillSwitch(): Promise<{ paused: boolean }>;
  nowMs(): number;
  /** Lower-only RPC bound; see OPERATOR_RPC_TIMEOUT_MS. */
  rpcTimeoutMs?: unknown;
}

function json(body: Record<string, unknown>, status: number,
  extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...extra,
    },
  });
}

function refused(status: number, error: string,
  extra: Record<string, string> = {}): Response {
  // Never echo client input back.
  return json({
    error, recorded: false, stored: false,
    topup_route: PREPAID_TOPUP_ROUTE,
    writer_enabled: false, topup_authorized: false,
    auto_recharge: false, spend_authority: false,
    payment_available: false,
  }, status, extra);
}

/** POST /v1/prepaid/topup — inert preview only. Validates
 * exactly what the writer would accept, then refuses to write:
 * the writer is not called while the hard switch is off. */
export async function handlePrepaidTopup(
  request: Request,
  deps: PrepaidTopupDeps,
): Promise<Response> {
  if (request.method !== "POST") {
    return refused(405, "method_not_allowed", { allow: "POST" });
  }
  let url: URL;
  try { url = new URL(request.url); } catch {
    return refused(400, "invalid_request");
  }
  if (url.search !== "") return refused(400, "invalid_request");
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json\s*(;.*)?$/i.test(contentType)) {
    return refused(415, "unsupported_media_type");
  }
  const timeoutMs = resolveOperatorRpcTimeoutMs(deps?.rpcTimeoutMs);
  if (timeoutMs === null) return refused(503, "operator_unavailable");
  let paused: boolean;
  try {
    paused = (await boundedOp(
      (async () => deps.loadKillSwitch())(), timeoutMs,
      "operator_rpc_timed_out"))?.paused !== false;
  } catch {
    paused = true;
  }
  if (paused) return refused(503, "kill_switch_paused");
  let auth: { sub: string } | Response;
  try {
    auth = await boundedOp(
      (async () => deps.authenticate(request))(), timeoutMs,
      "operator_rpc_timed_out");
  } catch {
    return refused(503, "operator_unavailable");
  }
  if (auth instanceof Response) return auth;
  if (typeof auth?.sub !== "string" || auth.sub.length === 0 ||
      auth.sub.length > 256) {
    return refused(503, "operator_unavailable");
  }
  if (!request.body) return refused(400, "invalid_request");
  let text: string;
  try {
    text = await readBoundedText(
      request.body, request.headers, PREPAID_TOPUP_MAX_BODY_BYTES,
      timeoutMs, "body_too_large", "invalid_request");
  } catch (err) {
    return err instanceof Error && err.message === "body_too_large"
      ? refused(413, "body_too_large")
      : refused(400, "invalid_request");
  }
  let body: unknown;
  try { body = JSON.parse(text); } catch {
    return refused(400, "invalid_request");
  }
  const topup = validatePrepaidTopup(body, deps.nowMs());
  if (!topup) return refused(400, "invalid_request");
  // No operator authorisation exists yet, so even the preview
  // is own-writer only: nobody records under another identity.
  if (topup.writer_id !== auth.sub) {
    return refused(403, "topup_not_authorized");
  }
  if (!PREPAID_TOPUP_WRITER_ENABLED) {
    return json({
      error: "prepaid_topup_writer_disabled",
      outcome: "preview_only",
      recorded: false, stored: false,
      topup_route: PREPAID_TOPUP_ROUTE,
      writer_enabled: false, topup_authorized: false,
      auto_recharge: false, spend_authority: false,
      payment_available: false,
      preview: {
        kind: topup.kind,
        amount_usd_micros: topup.amount_usd_micros,
      },
    }, 501);
  }
  // Unreachable while the hard switch is off; kept so enabling
  // is a one-line code change reviewed with operator auth.
  let written: Awaited<ReturnType<PrepaidTopupWriter["record"]>>;
  try {
    written = await boundedOp(
      (async () => deps.writer.record(topup, deps.nowMs()))(),
      timeoutMs, "operator_rpc_timed_out");
  } catch {
    return refused(503, "operator_unavailable");
  }
  return json({
    outcome: written.outcome, recorded: written.recorded,
    stored: written.recorded, spend_authority: false,
    payment_available: false,
  }, written.recorded ? 200 : 409);
}

/** Public /v1/config descriptor: terms only, no balances. */
export function prepaidTopupConfigView() {
  return {
    topup_route: PREPAID_TOPUP_ROUTE,
    writer_enabled: false,
    topup_authorized: false,
    auto_recharge: false,
    payment_available: false,
    spend_authority: false,
    daily_cap_usd_micros: PREPAID_DAILY_HARD_CAP_USD_MICROS,
    monthly_cap_usd_micros: PREPAID_HARD_CAP_USD_MICROS,
    dual_control_threshold_usd_micros:
      PREPAID_DUAL_CONTROL_THRESHOLD_USD_MICROS,
  };
}
