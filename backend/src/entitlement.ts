// Entitlement resolution (selective TS port of backend Space delta
// entitlement.mjs, PASS 227 bundle; Space publishes no download
// actions, so this is a port of the inspected rules, not verbatim).
//
// Plus is mock/operator-comp only: NOT a payment, signup or spend
// path. Resolution is read-only and fail-closed to free: absent,
// expired, revoked, not-yet-started, corrupt or other-user rows all
// resolve free; a broken store is 503, never fabricated Plus.
// Payment-source rows resolve free and migration 0008 CHECK-refuses
// storing one. spend_authority is always false: Plus never bypasses
// pool $0 or the $1/day + $10/month hard caps.

export type EntitlementPlan = "free" | "plus";

export interface EntitlementRow {
  user_id: string;
  plan: string;
  source: string;
  grant_ref: string | null;
  starts_at: number;
  expires_at: number | null;
  revoked_at: number | null;
}

export interface EntitlementStore {
  findByUserId(userId: string): Promise<EntitlementRow | null>;
}

const SOURCES = new Set(["mock", "operator_comp"]);
const GRANT_REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface Entitlement {
  plan: EntitlementPlan;
  source: "mock" | "operator_comp" | null;
  badge: "[Plus]" | null;
  spend_authority: false;
  signup_available: false;
  payment_available: false;
  price_usd_micros: null;
  benefits: readonly [];
}

const FREE: Entitlement = {
  plan: "free",
  source: null,
  badge: null,
  spend_authority: false,
  signup_available: false,
  payment_available: false,
  price_usd_micros: null,
  benefits: [],
};

/** Pure resolution; any doubt resolves free. Boundaries: start
 * inclusive, expiry/revoke exclusive (at the instant = free). */
export function resolveEntitlement(
  row: EntitlementRow | null,
  userId: string,
  nowSeconds: number,
): Entitlement {
  if (!row || row.user_id !== userId) return FREE;
  if (row.plan !== "plus" || !SOURCES.has(row.source)) return FREE;
  if (row.grant_ref !== null && !GRANT_REF.test(row.grant_ref)) return FREE;
  if (!Number.isInteger(row.starts_at) || row.starts_at > nowSeconds) return FREE;
  if (row.expires_at !== null &&
      (!Number.isInteger(row.expires_at) || row.expires_at <= nowSeconds)) return FREE;
  if (row.revoked_at !== null &&
      (!Number.isInteger(row.revoked_at) || row.revoked_at <= nowSeconds)) return FREE;
  return {
    ...FREE,
    plan: "plus",
    source: row.source as "mock" | "operator_comp",
    badge: "[Plus]",
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export interface EntitlementDeps {
  store: EntitlementStore;
  authenticate(request: Request): Promise<{ sub: string } | Response>;
  loadKillSwitch(): Promise<{ paused: boolean }>;
  nowSeconds(): number;
}

/** GET /v1/entitlement/status — authenticated, strict no-query. */
export async function handleEntitlementStatus(
  request: Request,
  deps: EntitlementDeps,
): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.search !== "") {
    return json({ error: "invalid_request" }, 400);
  }
  if ((await deps.loadKillSwitch()).paused) {
    return json({ error: "kill_switch_paused" }, 503);
  }
  const auth = await deps.authenticate(request);
  if (auth instanceof Response) return auth;
  let row: EntitlementRow | null;
  try {
    row = await deps.store.findByUserId(auth.sub);
  } catch {
    return json({ error: "entitlement_unavailable" }, 503);
  }
  const ent = resolveEntitlement(row, auth.sub, deps.nowSeconds());
  return json({
    plan: ent.plan,
    source: ent.source,
    badge: ent.badge,
    spend_authority: false,
    signup_available: false,
    payment_available: false,
    price_usd_micros: null,
    benefits: [],
  });
}

/** POST /v1/entitlement/plus/signup — always 501; payment/card or
 * any extra field is 400 and nothing is accepted/stored/forwarded. */
export async function handlePlusSignup(
  request: Request,
  deps: EntitlementDeps,
): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== "POST" || url.search !== "") {
    return json({ error: "invalid_request" }, 400);
  }
  if ((await deps.loadKillSwitch()).paused) {
    return json({ error: "kill_switch_paused" }, 503);
  }
  const auth = await deps.authenticate(request);
  if (auth instanceof Response) return auth;
  let body: unknown = {};
  const text = await request.text();
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      return json({ error: "invalid_request" }, 400);
    }
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return json({ error: "invalid_request" }, 400);
  }
  const keys = Object.keys(body as Record<string, unknown>);
  const plan = (body as Record<string, unknown>).plan;
  if (keys.some((k) => k !== "plan") || (plan !== undefined && plan !== "plus")) {
    return json({ error: "invalid_request" }, 400);
  }
  return json({ error: "plus_signup_not_available", spend_authority: false }, 501);
}

export function createD1EntitlementStore(db: D1Database): EntitlementStore {
  return {
    async findByUserId(userId) {
      return db
        .prepare(
          "SELECT user_id, plan, source, grant_ref, starts_at, expires_at, revoked_at" +
            " FROM entitlements WHERE user_id = ?",
        )
        .bind(userId)
        .first<EntitlementRow>();
    },
  };
}
