// Sponsor-slot waitlist fairness audit (BIZ
// nordicnode0010@gmail.com). Selective TS port of exact paste
// busker-waitlist-fairness-audit-20261223-v1.py (9,857 B, sha256
// 156e63cf…) + tests (6,295 B, 2c870b38…, 29 passed). Flat
// $50/week, max 1 sponsor per 7-day week, no CPM. Audit/report
// only: books nothing, charges nothing, authorises no outreach,
// spend, or signup. Opaque refs only; aggregate strips them.
export class AuditError extends Error {}
export const PRICE_CENTS = 5000;
export const WEEK_DAYS = 7;
const PAYMENT_STATUSES = ["received_cleared", "unpaid", "refunded"];
const OUTCOMES = ["booked", "waitlisted", "cancelled", "expired"];
const RECORD_KEYS = new Set(["request_id", "sponsor_ref", "seq",
  "desired_start_day", "payment_status", "amount_cents", "outcome",
  "booked_start_day", "roll_forward", "sponsor_chose_roll"]);
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const FORBIDDEN_KEYS = new Set(["user", "user_id", "username",
  "email", "phone", "full_name", "name", "address", "ip", "repo",
  "code", "prompt", "card", "card_number", "account_id", "api_key",
  "token", "password", "cpm", "cpc", "cpa", "per_impression",
  "per_click", "impressions_guaranteed"]);
export const VIOLATION_KINDS = ["fifo_violation",
  "unpaid_occupying_slot", "unpaid_blocking_paid",
  "roll_forward_displacement", "roll_forward_without_choice",
  "overlap_double_book", "non_flat_amount"] as const;
const rec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
function checkId(name: string, v: unknown): string {
  if (typeof v !== "string" || !ID.test(v))
    throw new AuditError(`${name} must be an opaque slug id`);
  return v;
}
function checkInt(name: string, v: unknown, lo = 0): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo)
    throw new AuditError(`${name} must be an int >= ${lo}`);
  return v;
}
export interface BookingRecord {
  request_id: string; sponsor_ref: string; seq: number;
  desired_start_day: number; payment_status: string;
  amount_cents: number; outcome: string;
  booked_start_day: number | null; roll_forward: boolean;
  sponsor_chose_roll: boolean;
}
export function validateRecord(record: unknown): BookingRecord {
  if (!rec(record) || !Object.keys(record).length)
    throw new AuditError("record must be a non-empty dict");
  const bad = Object.keys(record).filter(
    (k) => FORBIDDEN_KEYS.has(k.toLowerCase()));
  if (bad.length)
    throw new AuditError(`forbidden keys present: ${bad.sort()}`);
  const keys = Object.keys(record);
  if (keys.length !== RECORD_KEYS.size ||
      keys.some((k) => !RECORD_KEYS.has(k)))
    throw new AuditError(
      `record keys must be exactly ${[...RECORD_KEYS].sort()}`);
  checkId("request_id", record["request_id"]);
  checkId("sponsor_ref", record["sponsor_ref"]);
  checkInt("seq", record["seq"]);
  checkInt("desired_start_day", record["desired_start_day"]);
  checkInt("amount_cents", record["amount_cents"]);
  if (!PAYMENT_STATUSES.includes(record["payment_status"] as string))
    throw new AuditError(
      `payment_status must be one of ${PAYMENT_STATUSES}`);
  if (!OUTCOMES.includes(record["outcome"] as string))
    throw new AuditError(`outcome must be one of ${OUTCOMES}`);
  for (const key of ["roll_forward", "sponsor_chose_roll"])
    if (typeof record[key] !== "boolean")
      throw new AuditError(`${key} must be a bool`);
  const bookedDay = record["booked_start_day"];
  if (record["outcome"] === "booked") {
    checkInt("booked_start_day", bookedDay);
    if ((bookedDay as number) <
          (record["desired_start_day"] as number) &&
        !record["roll_forward"])
      throw new AuditError(
        "booked before desired start without roll-forward");
  } else if (bookedDay !== null)
    throw new AuditError("only booked records carry booked_start_day");
  if (record["roll_forward"] && record["outcome"] !== "booked")
    throw new AuditError("roll_forward only on booked records");
  return record as unknown as BookingRecord;
}
const paidEligible = (r: BookingRecord): boolean =>
  r.payment_status === "received_cleared" &&
  r.amount_cents === PRICE_CENTS;
const overlaps = (a: number, b: number): boolean =>
  a < b + WEEK_DAYS && b < a + WEEK_DAYS;
export interface Violation {
  kind: string; offender_request_id: string;
  victim_request_id: string | null;
}
export function audit(records: unknown): Record<string, unknown> {
  if (!Array.isArray(records))
    throw new AuditError("records must be a list");
  const recs = records.map(validateRecord);
  const ids = recs.map((r) => r.request_id);
  const seqs = recs.map((r) => r.seq);
  if (new Set(ids).size !== ids.length)
    throw new AuditError("duplicate request_id");
  if (new Set(seqs).size !== seqs.length)
    throw new AuditError("duplicate seq: arrival order ambiguous");
  recs.sort((a, b) => a.seq - b.seq);
  const booked = recs.filter((r) => r.outcome === "booked");
  const waitingPaid = recs.filter(
    (r) => r.outcome === "waitlisted" && paidEligible(r));
  const violations: Violation[] = [];
  const add = (kind: string, offender: BookingRecord,
    victim: BookingRecord | null = null): void => {
    violations.push({ kind, offender_request_id: offender.request_id,
      victim_request_id: victim ? victim.request_id : null });
  };
  for (const r of booked) {
    if (r.amount_cents !== PRICE_CENTS) add("non_flat_amount", r);
    if (!paidEligible(r) && r.payment_status !== "received_cleared")
      add("unpaid_occupying_slot", r);
    if (r.roll_forward && !r.sponsor_chose_roll)
      add("roll_forward_without_choice", r);
  }
  for (let i = 0; i < booked.length; i++)
    for (let j = i + 1; j < booked.length; j++)
      if (overlaps(booked[i]!.booked_start_day as number,
          booked[j]!.booked_start_day as number))
        add("overlap_double_book", booked[j]!, booked[i]!);
  for (const waiter of waitingPaid)
    for (const r of booked) {
      if (r.seq <= waiter.seq) continue;
      const sameWeek = r.booked_start_day === waiter.desired_start_day;
      const bookedAhead =
        (r.booked_start_day as number) < waiter.desired_start_day;
      if (r.roll_forward) {
        if (sameWeek || bookedAhead)
          add("roll_forward_displacement", r, waiter);
      } else if (paidEligible(r) && (sameWeek || bookedAhead))
        add("fifo_violation", r, waiter);
      if (!paidEligible(r) && overlaps(
          r.booked_start_day as number, waiter.desired_start_day))
        add("unpaid_blocking_paid", r, waiter);
    }
  const paidBooked = booked.filter(
    (r) => paidEligible(r) && !r.roll_forward);
  for (const earlier of paidBooked)
    for (const later of paidBooked) {
      if (later.seq <= earlier.seq) continue;
      if (later.desired_start_day >= earlier.desired_start_day &&
          (later.booked_start_day as number) <
            (earlier.booked_start_day as number))
        add("fifo_violation", later, earlier);
    }
  const counts: Record<string, number> = {};
  for (const kind of VIOLATION_KINDS) counts[kind] = 0;
  for (const v of violations) counts[v.kind] = (counts[v.kind] ?? 0) + 1;
  return { records: recs.length, booked: booked.length,
    waitlisted_paid: waitingPaid.length, violations,
    violation_counts: counts, fair: violations.length === 0,
    identities_included: false, external_send_authorized: false };
}
export function aggregateReport(
  result: Record<string, unknown>): Record<string, unknown> {
  const violations = result["violations"] as Violation[];
  return { records: result["records"], booked: result["booked"],
    waitlisted_paid: result["waitlisted_paid"],
    violations: violations.length,
    violation_counts: { ...(result["violation_counts"] as object) },
    fair: result["fair"], price_cents: PRICE_CENTS,
    max_sponsors_per_week: 1, identities_included: false,
    external_send_authorized: false };
}
