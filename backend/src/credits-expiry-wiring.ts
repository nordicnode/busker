// Credits-expiry wiring check (BIZ nordicnode0010@gmail.com).
// Selective TS port of exact paste busker-credits-expiry-wiring-check-
// 20261223-v1.py (9,631 B, sha256 73722249…) + tests (7,844 B,
// e0f81e9d…, 47 checks), over credits-expiry.ts (PR #47). Inert seam
// validation only: strict allowlists, explicit today, unknown expiry
// 0 spendable, output re-derived and compared, any drift/invalid
// input fails closed spendable 0, spend_authorized always false.
import { alertKey, alertLevel, parseGrant, scanGrants,
  type CreditGrant, type ExpiryAlert } from "./credits-expiry.ts";

const PAYLOAD_KEYS = new Set(["grants", "today", "seen_keys",
  "expected_summary"]);
export const WIRING_SUMMARY_KEYS = ["grants", "spendable_cents",
  "expiring_7d_cents", "expiring_30d_cents", "expiring_90d_cents",
  "expired_unspent_cents", "unknown_data_cents"] as const;
const SEEN_KEY = /^[a-z0-9][a-z0-9_-]{0,63}:(OK|NOTICE|WARNING|CRITICAL|EXPIRED|UNKNOWN_DATA):(\d{4}-\d{2}-\d{2}|unknown)$/;
const URGENT = new Set(["CRITICAL", "EXPIRED", "UNKNOWN_DATA"]);
const cents = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0;
export type WiringSummary = Record<typeof WIRING_SUMMARY_KEYS[number], number>;
const fail = (errors: string[]) => ({ ok: false, errors: [...errors].sort(),
  alerts: [] as ExpiryAlert[], summary: null as WiringSummary | null,
  spendable_cents: 0, action: "none" as const, spend_authorized: false });

function parsePayload(payload: unknown) {
  if (typeof payload !== "object" || payload === null
    || Array.isArray(payload)) throw new Error("payload must be an object");
  const p = payload as Record<string, unknown>, errors: string[] = [];
  const extra = Object.keys(p).filter((k) => !PAYLOAD_KEYS.has(k));
  if (extra.length) errors.push(`unknown/personal payload keys: ${extra}`);
  for (const k of ["grants", "today"])
    if (!(k in p)) errors.push(`missing required key: ${k}`);
  let today = "";
  if ("today" in p) {
    if (typeof p.today !== "string"
      || !/^\d{4}-\d{2}-\d{2}$/.test(p.today)
      || new Date(`${p.today}T00:00:00Z`).toISOString().slice(0, 10) !== p.today)
      errors.push("today must be an ISO date string");
    else today = p.today;
  }
  const grants: CreditGrant[] = [], ids = new Set<string>();
  if ("grants" in p) {
    if (!Array.isArray(p.grants)) errors.push("grants must be a list");
    else p.grants.forEach((raw, i) => {
      try {
        const g = parseGrant(raw);
        if (ids.has(g.grantId)) errors.push(`duplicate grant_id: ${g.grantId}`);
        ids.add(g.grantId); grants.push(g);
      } catch (e) { errors.push(`grants[${i}]: ${(e as Error).message}`); }
    });
  }
  let seen: string[] = [];
  const rawSeen = p.seen_keys ?? [];
  if (!Array.isArray(rawSeen)
    || !rawSeen.every((k) => typeof k === "string" && SEEN_KEY.test(k)))
    errors.push("seen_keys must be a list of alert keys");
  else seen = rawSeen as string[];
  if (new Set(seen).size !== seen.length)
    errors.push("seen_keys contains duplicates");
  let expected: WiringSummary | null = null;
  if (p.expected_summary != null) {
    const e = p.expected_summary as Record<string, unknown>;
    if (typeof e !== "object" || Array.isArray(e)
      || Object.keys(e).sort().join() !== [...WIRING_SUMMARY_KEYS].sort().join()
      || !Object.values(e).every(cents))
      errors.push("expected_summary exact keys, nonnegative integers");
    else expected = e as WiringSummary;
  }
  if (errors.length) throw new Error(errors.sort().join("; "));
  return { grants, today, seen, expected };
}
const toSummary = (grants: CreditGrant[], today: string,
  seen: string[]): { alerts: ExpiryAlert[]; summary: WiringSummary } => {
  const { alerts, summary: s } = scanGrants(grants, today, seen);
  return { alerts, summary: { grants: grants.length,
    spendable_cents: s.spendableCents, expiring_7d_cents: s.expiring7dCents,
    expiring_30d_cents: s.expiring30dCents,
    expiring_90d_cents: s.expiring90dCents,
    expired_unspent_cents: s.expiredUnspentCents,
    unknown_data_cents: s.unknownDataCents } };
};
/** Re-derive expected output; any drift/tampering is an error. */
export function validateWiringOutput(alerts: unknown, summary: unknown,
  grants: CreditGrant[], today: string, seen: string[] = []): string[] {
  const errors: string[] = [];
  if (typeof summary !== "object" || summary === null
    || Object.keys(summary).sort().join()
      !== [...WIRING_SUMMARY_KEYS].sort().join())
    return ["summary keys must match exactly"];
  const s = summary as WiringSummary;
  if (!Object.values(s).every(cents))
    errors.push("summary values nonnegative integers");
  else if (!(s.expiring_7d_cents <= s.expiring_30d_cents
    && s.expiring_30d_cents <= s.expiring_90d_cents
    && s.expiring_90d_cents <= s.spendable_cents))
    errors.push("expiring buckets must nest inside spendable");
  if (!Array.isArray(alerts)) return [...errors, "alerts must be a list"];
  const byId = new Map(grants.map((g) => [g.grantId, g]));
  const seenIds = new Set<string>();
  for (const a of alerts as ExpiryAlert[]) {
    const grant = byId.get(a?.grantId);
    if (!grant) { errors.push(`alert for unknown grant: ${a?.grantId}`); continue; }
    if (seenIds.has(a.grantId)) errors.push(`duplicate alert: ${a.grantId}`);
    seenIds.add(a.grantId);
    const level = alertLevel(grant, today);
    if (a.level !== level || level === "OK")
      errors.push(`${a.grantId}: level mismatch`);
    if (a.key !== alertKey(grant, level))
      errors.push(`${a.grantId}: alert key mismatch`);
    if (seen.includes(a.key)) errors.push(`${a.grantId}: seen re-emitted`);
    if (a.provider !== grant.provider
      || a.remainingCents !== grant.remainingCents
      || a.expiresOn !== grant.expiresOn)
      errors.push(`${a.grantId}: provider/amount/expiry mismatch`);
    if (level === "UNKNOWN_DATA"
      && (a.daysUntilExpiry !== null || a.expiresOn !== null))
      errors.push(`${a.grantId}: unknown data must stay null`);
  }
  const expected = toSummary(grants, today, seen);
  if (JSON.stringify(alerts) !== JSON.stringify(expected.alerts))
    errors.push("alerts differ from re-derived scan (content/order)");
  if (JSON.stringify(s) !== JSON.stringify(expected.summary))
    errors.push("summary differs from re-derived scan");
  return errors;
}
export function checkCreditsExpiryWiring(payload: unknown) {
  let parsed;
  try { parsed = parsePayload(payload); }
  catch (e) { return fail([(e as Error).message]); }
  const { grants, today, seen, expected } = parsed;
  const { alerts, summary } = toSummary(grants, today, seen);
  const errors = validateWiringOutput(alerts, summary, grants, today, seen);
  if (expected && JSON.stringify(expected) !== JSON.stringify(summary))
    errors.push("summary differs from expected_summary snapshot");
  if (errors.length) return fail(errors);
  return { ok: true, errors: [] as string[], alerts, summary,
    spendable_cents: summary.spendable_cents, action: "none" as const,
    spend_authorized: false,
    urgent: alerts.some((a) => URGENT.has(a.level)) };
}
