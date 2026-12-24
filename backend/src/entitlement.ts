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
//
// PASS 357 selective (nordicnode0012@gmail.com entitlement
// 1937b9af body/auth bounded, repo-native, not verbatim):
// kill-switch load, authenticate and the store read awaited
// unbounded, and the plus-signup body was request.text()
// with no size or time cap at all. Every dep now races
// ENTITLEMENT_RPC_TIMEOUT_MS (lower-only rpcTimeoutMs; junk
// config fails closed 503 before any dep is called), only an
// explicit paused:false proceeds, and the signup body
// streams under PLUS_SIGNUP_MAX_BODY_BYTES. Timeout/failure
// is the existing fail-closed verdict, never fabricated Plus.
import { boundedOp, readBoundedText } from "./bounded-body.ts";

/** Hard ceiling for one entitlement RPC; config may only lower it. */
export const ENTITLEMENT_RPC_TIMEOUT_MS = 2_000;
export const PLUS_SIGNUP_MAX_BODY_BYTES = 1_024;

/** Lower-only entitlement RPC override, else null (fail closed). */
export function resolveEntitlementRpcTimeoutMs(
  value: unknown,
): number | null {
  if (value === undefined) return ENTITLEMENT_RPC_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || (value as number) < 1 ||
      (value as number) > ENTITLEMENT_RPC_TIMEOUT_MS) return null;
  return value as number;
}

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
  /** Lower-only RPC bound, 1..ENTITLEMENT_RPC_TIMEOUT_MS. */
  rpcTimeoutMs?: unknown;
}

/** Bounded kill-switch + auth gate shared by both routes. */
async function entitlementGate(
  request: Request,
  deps: EntitlementDeps,
): Promise<{ sub: string; timeoutMs: number } | Response> {
  const timeoutMs = resolveEntitlementRpcTimeoutMs(deps?.rpcTimeoutMs);
  if (timeoutMs === null) {
    return json({ error: "entitlement_unavailable" }, 503);
  }
  let kill: { paused: boolean };
  try {
    kill = await boundedOp(
      (async () => deps.loadKillSwitch())(), timeoutMs,
      "entitlement_rpc_timed_out");
  } catch {
    return json({ error: "kill_switch_paused" }, 503);
  }
  if (kill?.paused !== false) {
    return json({ error: "kill_switch_paused" }, 503);
  }
  let auth: { sub: string } | Response;
  try {
    auth = await boundedOp(
      (async () => deps.authenticate(request))(), timeoutMs,
      "entitlement_rpc_timed_out");
  } catch {
    return json({ error: "entitlement_unavailable" }, 503);
  }
  if (auth instanceof Response) return auth;
  if (typeof auth?.sub !== "string" || auth.sub.length === 0 ||
      auth.sub.length > 256) {
    return json({ error: "entitlement_unavailable" }, 503);
  }
  return { sub: auth.sub, timeoutMs };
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
  const auth = await entitlementGate(request, deps);
  if (auth instanceof Response) return auth;
  let row: EntitlementRow | null;
  try {
    row = await boundedOp(
      (async () => deps.store.findByUserId(auth.sub))(),
      auth.timeoutMs, "entitlement_rpc_timed_out");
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
  const auth = await entitlementGate(request, deps);
  if (auth instanceof Response) return auth;
  let body: unknown = {};
  let text = "";
  if (request.body) {
    try {
      text = await readBoundedText(
        request.body, request.headers, PLUS_SIGNUP_MAX_BODY_BYTES,
        auth.timeoutMs, "body_too_large", "invalid_request");
    } catch (err) {
      return err instanceof Error && err.message === "body_too_large"
        ? json({ error: "body_too_large" }, 413)
        : json({ error: "invalid_request" }, 400);
    }
  }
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
