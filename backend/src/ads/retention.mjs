// Ads retention / purge plan — DRY-RUN ONLY, no deletions
// (house-only launch).
//
// Adapted from nordicnode009@gmail.com Space130
// backend/src/ads/retention.mjs (9,359 B, sha256 31a451da…):
// migration references use main's numbering (0005/0012/0013/
// 0014). Everything else verbatim, including the four
// ads_abuse_* inventory rows (migration 0014 on main).
//
// The append-only house tables (migrations 0005/0012) abort
// UPDATE and DELETE, so retention was left as "a deliberate
// future migration, not an ad-hoc DELETE". This module is that
// plan, and only the plan:
//
//   - it inventories every ads table by retention class and
//     computes, for a host-supplied nowMs, the cutoff each class
//     would use and (via SELECT COUNT only) how many rows a
//     future purge would touch;
//   - it NEVER deletes, updates, drops, or truncates anything:
//     there is no execute path. executeRetentionPurge() always
//     refuses, because deletions are a Mikey-direct decision
//     and the append-only triggers would abort them anyway;
//   - operational rows (rate-limit stamps) are already pruned
//     continuously by their own modules; this plan only reports
//     their (short) horizons, it does not prune them a second
//     way;
//   - aggregate-before-purge is a precondition, not a step this
//     module performs: daily counters/stats must reconcile
//     against the event log for every day a future purge would
//     remove, and counters are retained far longer than events
//     so Open Books / usage history survives event purge;
//   - a legal hold (host-supplied) blocks even the plan's
//     "eligible" verdict; junk input fails closed to a blocked
//     plan with zero eligible rows, never an invented cutoff.
//
// Retention horizons below are PROVISIONAL defaults for HAL /
// Mikey to confirm — they authorise nothing. Pure apart from
// the optional injected db used for SELECT COUNT dry-runs: no
// network, clock, storage, or env access; host supplies nowMs.

export const RETENTION_REASONS = Object.freeze([
  "retention_dry_run_only",
  "retention_execution_not_authorized",
  "retention_legal_hold",
  "retention_policy_undecided",
  "retention_reconciliation_required",
  "retention_invalid_input",
  "retention_unavailable",
]);

const DAY_MS = 86_400_000;

/** Hard ceiling for one retention dry-run COUNT; callers may
 * only lower it. PASS 368 selective (nordicnode0012@gmail.com
 * Space delta 67 tar 4e32b42e, crosscheck 78cf07fa
 * ads/telemetry bounded, repo-native, not verbatim): a hung
 * D1 previously hung the dry-run forever; now each COUNT
 * races the bound and a timeout fails closed
 * retention_unavailable with no partial counts, a late
 * landing is ignored and a late rejection is swallowed. */
export const RETENTION_DB_TIMEOUT_MS = 2_000;
const RETENTION_TIMED_OUT = Symbol("retention_db_timed_out");

async function boundedRetentionOp(work, dbTimeoutMs) {
  const op = Promise.resolve(work);
  void op.catch(() => {});
  const signal = globalThis.AbortSignal.timeout(dbTimeoutMs);
  const raced = await Promise.race([
    op,
    new Promise((resolve) => {
      if (signal.aborted) resolve(RETENTION_TIMED_OUT);
      else signal.addEventListener("abort",
        () => resolve(RETENTION_TIMED_OUT), { once: true });
    }),
  ]);
  if (raced === RETENTION_TIMED_OUT)
    throw new Error("retention_db_timed_out");
  return raced;
}

// Provisional horizons (days). Operational horizons mirror the
// windows their modules already prune to; event/counter
// horizons are proposals only.
export const DEFAULT_RETENTION_POLICY = Object.freeze({
  operationalDays: 1, // rate-limit / abuse stamps (already pruned)
  impressionEventDays: 90, // house_impression_events (append-only)
  receiptRedemptionDays: 90, // house_receipt_redemptions
  dailyCounterDays: 400, // counters + creative stats (aggregates)
  // house_creatives, house_schema_meta: never purged.
});

// table -> { class, dateColumn|null, policyKey|null }
// dateColumn is the local_date / stamp column a future purge
// would predicate on; null means never purge.
export const RETENTION_TABLES = Object.freeze([
  Object.freeze({ table: "house_impression_events", class: "append_only_event", dateColumn: "local_date", policyKey: "impressionEventDays" }),
  Object.freeze({ table: "house_receipt_redemptions", class: "append_only_event", dateColumn: "local_date", policyKey: "receiptRedemptionDays" }),
  Object.freeze({ table: "house_daily_counters", class: "aggregate", dateColumn: "local_date", policyKey: "dailyCounterDays" }),
  Object.freeze({ table: "house_daily_creative_stats", class: "aggregate", dateColumn: "local_date", policyKey: "dailyCounterDays" }),
  Object.freeze({ table: "house_receipt_daily_counters", class: "aggregate", dateColumn: "local_date", policyKey: "dailyCounterDays" }),
  Object.freeze({ table: "ads_rate_limit_events", class: "operational_pruned", dateColumn: "stamp_ms", policyKey: "operationalDays" }),
  Object.freeze({ table: "ads_abuse_events", class: "operational_pruned", dateColumn: "stamp_ms", policyKey: "operationalDays" }),
  Object.freeze({ table: "ads_abuse_signals", class: "operational_pruned", dateColumn: "stamp_ms", policyKey: "operationalDays" }),
  Object.freeze({ table: "ads_abuse_impressions", class: "operational_pruned", dateColumn: "last_at_ms", policyKey: "operationalDays" }),
  Object.freeze({ table: "ads_abuse_buckets", class: "operational_pruned", dateColumn: null, policyKey: "operationalDays" }),
  Object.freeze({ table: "house_creatives", class: "never_purge", dateColumn: null, policyKey: null }),
  Object.freeze({ table: "house_schema_meta", class: "never_purge", dateColumn: null, policyKey: null }),
]);

const POLICY_KEYS = Object.keys(DEFAULT_RETENTION_POLICY);

function resolvePolicy(policy) {
  if (policy === undefined || policy === null) {
    return { ...DEFAULT_RETENTION_POLICY, provisional: true };
  }
  if (typeof policy !== "object" || Array.isArray(policy)) return null;
  const resolved = { ...DEFAULT_RETENTION_POLICY };
  for (const key of Object.keys(policy)) {
    if (!POLICY_KEYS.includes(key)) return null; // unknown field
    const v = policy[key];
    // Horizons may only lengthen vs defaults here: shortening a
    // retention horizon is a policy decision, not a config tweak
    // this plan silently accepts.
    if (!Number.isInteger(v) || v < DEFAULT_RETENTION_POLICY[key] || v > 3650) return null;
    resolved[key] = v;
  }
  // Aggregates must outlive the events they summarise.
  if (resolved.dailyCounterDays < resolved.impressionEventDays) return null;
  if (resolved.dailyCounterDays < resolved.receiptRedemptionDays) return null;
  return { ...resolved, provisional: true };
}

function cutoffLocalDate(nowMs, days) {
  // Rows with local_date strictly before this date would be
  // eligible: a full `days` of retention is always kept.
  return new Date(nowMs - days * DAY_MS).toISOString().slice(0, 10);
}

function validNow(nowMs) {
  return typeof nowMs === "number" && Number.isFinite(nowMs) && nowMs > 0;
}

// Build the dry-run plan. Never touches a database.
export function planRetentionPurge({ nowMs, policy, legalHold } = {}) {
  const resolved = resolvePolicy(policy);
  if (!validNow(nowMs) || resolved === null || (legalHold !== undefined && typeof legalHold !== "boolean")) {
    return Object.freeze({
      ok: false, dryRun: true, executable: false,
      reason: "retention_invalid_input", tables: Object.freeze([]),
    });
  }
  const tables = RETENTION_TABLES.map((t) => {
    if (t.class === "never_purge" || t.dateColumn === null) {
      return Object.freeze({ ...t, cutoff: null, eligible: false, note: "never_purged" });
    }
    const days = resolved[t.policyKey];
    const cutoff = t.dateColumn !== "local_date"
      ? nowMs - days * DAY_MS
      : cutoffLocalDate(nowMs, days);
    return Object.freeze({
      ...t, retentionDays: days, cutoff,
      // Operational rows are pruned by their own modules; the
      // append-only/aggregate classes are plan-only until a
      // future migration + Mikey deletion decision exist.
      eligible: false,
      note: t.class === "operational_pruned"
        ? "pruned_by_owning_module"
        : "requires_future_migration_and_mikey_decision",
    });
  });
  return Object.freeze({
    ok: true,
    dryRun: true,
    executable: false,
    reason: legalHold ? "retention_legal_hold" : "retention_dry_run_only",
    legalHold: legalHold === true,
    policy: Object.freeze(resolved),
    // Preconditions a future purge migration must satisfy, in
    // order. This module performs none of them.
    preconditions: Object.freeze([
      "mikey_deletion_decision_recorded",
      "retention_policy_confirmed_by_hal_mikey",
      "daily_counters_reconciled_for_every_purged_day",
      "aggregates_retained_beyond_event_cutoff",
      "append_only_triggers_replaced_inside_purge_migration",
      "batched_delete_with_row_count_verification",
      "no_legal_hold",
    ]),
    tables: Object.freeze(tables),
    revenue: Object.freeze({ amount: 0, currency: "USD", credit: 0 }),
    servable: 0,
  });
}

// SELECT COUNT dry-run against an injected D1-shaped db.
// Read-only by construction: every statement is a COUNT with a
// bound cutoff; table/column names come only from the frozen
// inventory above, never from caller input.
export async function dryRunRetentionCounts(
  { db, nowMs, policy, legalHold, dbTimeoutMs } = {},
) {
  const plan = planRetentionPurge({ nowMs, policy, legalHold });
  if (!plan.ok) return plan;
  if (dbTimeoutMs !== undefined &&
      (!Number.isSafeInteger(dbTimeoutMs) || dbTimeoutMs < 1 ||
       dbTimeoutMs > RETENTION_DB_TIMEOUT_MS))
    return Object.freeze({ ...plan, ok: false, reason: "retention_unavailable", counts: null });
  const opTimeoutMs = dbTimeoutMs ?? RETENTION_DB_TIMEOUT_MS;
  if (!db || typeof db.prepare !== "function") {
    return Object.freeze({ ...plan, ok: false, reason: "retention_unavailable", counts: null });
  }
  const counts = {};
  try {
    for (const t of plan.tables) {
      if (t.cutoff === null) { counts[t.table] = null; continue; }
      const sql = `SELECT COUNT(*) AS n FROM ${t.table} WHERE ${t.dateColumn} < ?`;
      const row = await boundedRetentionOp(
        db.prepare(sql).bind(t.cutoff).first(), opTimeoutMs);
      const n = row?.n;
      if (!Number.isInteger(n) || n < 0) throw new Error("junk count");
      counts[t.table] = n;
    }
  } catch {
    // Fail closed: no partial counts a caller could act on.
    return Object.freeze({ ...plan, ok: false, reason: "retention_unavailable", counts: null });
  }
  return Object.freeze({ ...plan, counts: Object.freeze(counts) });
}

// There is deliberately no execution path. Deletions need a
// Mikey-direct decision and a future migration that replaces
// the append-only triggers; until both exist this refuses.
export function executeRetentionPurge() {
  return Object.freeze({
    ok: false, dryRun: true, executable: false, deleted: 0,
    reason: "retention_execution_not_authorized",
  });
}
