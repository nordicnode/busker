// Credits-expiry alert (BIZ lane, nordicnode0010@gmail.com).
// Selective TS port of exact paste busker-credits-expiry-alert-
// 20261223-v1.py (7,905 B, sha256 78b67d29…) + tests (4,575 B,
// f53e3d3f…, 27 checks). Pure, no wiring/sending: unknown or expired
// expiry contributes 0 spendable (fail closed); fully spent grants
// never alert. No duplicate of credits-rollover.ts (pool buckets).

export type ExpiryLevel =
  "OK" | "NOTICE" | "WARNING" | "CRITICAL" | "EXPIRED" | "UNKNOWN_DATA";

export interface CreditGrant {
  grantId: string; provider: string; faceCents: number;
  remainingCents: number; receivedOn: string; expiresOn: string | null;
}

const SLUG = /^[a-z0-9][a-z0-9-]{1,63}$/;
const DAY_MS = 86_400_000;

function parseDay(v: unknown, name: string): string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)
    || Number.isNaN(Date.parse(`${v}T00:00:00Z`))
    || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) {
    throw new Error(`${name} must be yyyy-mm-dd`);
  }
  return v;
}
const dayNum = (d: string) => Date.parse(`${d}T00:00:00Z`) / DAY_MS;

export function parseGrant(raw: unknown): CreditGrant {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("grant must be an object");
  }
  const g = raw as Record<string, unknown>;
  const allowed = new Set(["grant_id", "provider", "face_cents",
    "remaining_cents", "received_on", "expires_on"]);
  for (const k of Object.keys(g)) {
    if (!allowed.has(k)) throw new Error(`unknown/personal field ${k}`);
  }
  for (const k of allowed) if (!(k in g)) throw new Error(`missing ${k}`);
  if (typeof g.grant_id !== "string" || !SLUG.test(g.grant_id)) {
    throw new Error("grant_id must be a slug");
  }
  if (typeof g.provider !== "string" || !SLUG.test(g.provider)) {
    throw new Error("provider must be an opaque slug, never personal data");
  }
  for (const k of ["face_cents", "remaining_cents"]) {
    if (typeof g[k] !== "number" || !Number.isInteger(g[k]) || (g[k] as number) < 0) {
      throw new Error(`${k} must be nonnegative integer cents`);
    }
  }
  if ((g.remaining_cents as number) > (g.face_cents as number)) {
    throw new Error("remaining_cents exceeds face_cents");
  }
  const receivedOn = parseDay(g.received_on, "received_on");
  const expiresOn = g.expires_on === null ? null
    : parseDay(g.expires_on, "expires_on");
  if (expiresOn !== null && expiresOn < receivedOn) {
    throw new Error("expires_on before received_on");
  }
  return { grantId: g.grant_id, provider: g.provider,
    faceCents: g.face_cents as number,
    remainingCents: g.remaining_cents as number, receivedOn, expiresOn };
}

export function alertLevel(grant: CreditGrant, today: string): ExpiryLevel {
  if (grant.remainingCents === 0) return "OK";
  if (grant.expiresOn === null) return "UNKNOWN_DATA";
  const days = dayNum(grant.expiresOn) - dayNum(parseDay(today, "today"));
  if (days < 0) return "EXPIRED";
  if (days <= 7) return "CRITICAL";
  if (days <= 30) return "WARNING";
  if (days <= 90) return "NOTICE";
  return "OK";
}

/** Expired/unknown/spent credits are never spendable. */
export function spendableCreditCents(grant: CreditGrant, today: string): number {
  const level = alertLevel(grant, today);
  return level === "EXPIRED" || level === "UNKNOWN_DATA"
    ? 0 : grant.remainingCents;
}

export interface ExpiryAlert {
  key: string; grantId: string; provider: string; level: ExpiryLevel;
  daysUntilExpiry: number | null; remainingCents: number;
  expiresOn: string | null;
}
export const alertKey = (grant: CreditGrant, level: ExpiryLevel) =>
  `${grant.grantId}:${level}:${grant.expiresOn ?? "unknown"}`;

export interface ExpirySummary {
  spendableCents: number; expiring7dCents: number;
  expiring30dCents: number; expiring90dCents: number;
  expiredUnspentCents: number; unknownDataCents: number;
}

export function scanGrants(
  grants: readonly CreditGrant[], today: string,
  seenKeys: readonly string[] = [],
): { alerts: ExpiryAlert[]; summary: ExpirySummary } {
  const seen = new Set(seenKeys);
  const alerts: ExpiryAlert[] = [];
  const summary: ExpirySummary = { spendableCents: 0, expiring7dCents: 0,
    expiring30dCents: 0, expiring90dCents: 0, expiredUnspentCents: 0,
    unknownDataCents: 0 };
  for (const grant of grants) {
    const level = alertLevel(grant, today);
    summary.spendableCents += spendableCreditCents(grant, today);
    if (level === "EXPIRED") summary.expiredUnspentCents += grant.remainingCents;
    if (level === "UNKNOWN_DATA") summary.unknownDataCents += grant.remainingCents;
    const days = grant.expiresOn === null ? null
      : dayNum(grant.expiresOn) - dayNum(today);
    if (days !== null && days >= 0 && grant.remainingCents > 0) {
      if (days <= 7) summary.expiring7dCents += grant.remainingCents;
      if (days <= 30) summary.expiring30dCents += grant.remainingCents;
      if (days <= 90) summary.expiring90dCents += grant.remainingCents;
    }
    if (level === "OK") continue;
    const key = alertKey(grant, level);
    if (seen.has(key)) continue;
    alerts.push({ key, grantId: grant.grantId, provider: grant.provider,
      level, daysUntilExpiry: days, remainingCents: grant.remainingCents,
      expiresOn: grant.expiresOn });
  }
  alerts.sort((a, b) =>
    Number(a.daysUntilExpiry !== null) - Number(b.daysUntilExpiry !== null)
    || (a.daysUntilExpiry ?? 0) - (b.daysUntilExpiry ?? 0)
    || a.grantId.localeCompare(b.grantId));
  return { alerts, summary };
}
