// Entitlement grant writer, inert end to end. The writer half
// that was missing: src/entitlement.ts could only read the
// entitlements table (migration 0008), so an operator-comp Plus
// grant had no code path into the table at all.
//
// What exists here:
// - validateEntitlementGrant: strict, single-read snapshot of a
//   grant request. Sources are mock/operator_comp only; a
//   payment source, card field, or any extra key refuses the
//   whole request and is never echoed. Grants must expire
//   (<= 366 days): the writer never mints indefinite Plus.
// - createD1EntitlementGrantWriter: the real D1 writer.
//   Idempotent on (user_id, grant_ref): an exact replay is
//   already_granted with no second write; the same grant_ref
//   with different terms is a conflict, never an edit; a new
//   grant_ref cannot silently overwrite an active grant, only
//   replace an expired/revoked one. Plus still carries no
//   spend authority (src/entitlement.ts resolveEntitlement).
// - POST /v1/entitlement/grant: wired in src/index.ts but HARD
//   DISABLED. It authenticates, validates, and returns a
//   preview with granted:false / stored:false; the writer is
//   never called on any path, so status stays free. Enabling
//   it needs an operator authorisation story (today any
//   authenticated user could ask, so preview is own-subject
//   only) plus Mikey's go-ahead; no env/KV flag flips it.
// Zero-loss: no payment, no signup, no spend on any path.
//
// PASS 361 selective (nordicnode0012@gmail.com admin
// b6cf6e0a body/auth/D1 bounded, repo-native, not verbatim):
// body/auth were bounded in PASS 357, but the writer's own
// D1 ops (find/insert/replace/re-read) awaited unbounded,
// so a hung D1 wedged the admin grant path. Every writer
// D1 op now races ENTITLEMENT_GRANT_DB_TIMEOUT_MS
// (lower-only dbTimeoutMs; junk config is unavailable
// before any D1 call). A timed-out write reports
// unavailable, never granted: a late landing is classified
// honestly on replay (already_granted/conflict).
import { boundedOp, readBoundedText } from "./bounded-body.ts";
import {
  resolveEntitlementRpcTimeoutMs,
  type EntitlementRow,
} from "./entitlement.ts";

export const ENTITLEMENT_GRANT_ROUTE = "/v1/entitlement/grant";
export const ENTITLEMENT_GRANT_MAX_BODY_BYTES = 1024;
export const ENTITLEMENT_GRANT_MAX_SECONDS = 366 * 24 * 60 * 60;
/** Hard ceiling for one writer D1 op; config may only lower it. */
export const ENTITLEMENT_GRANT_DB_TIMEOUT_MS = 2_000;

/** Lower-only writer D1 override, else null (fail closed). */
export function resolveEntitlementGrantDbTimeoutMs(
  value: unknown,
): number | null {
  if (value === undefined) return ENTITLEMENT_GRANT_DB_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || (value as number) < 1 ||
      (value as number) > ENTITLEMENT_GRANT_DB_TIMEOUT_MS) return null;
  return value as number;
}
/** Hard off. Not env/KV: flipping this is a code change. */
export const ENTITLEMENT_GRANT_WRITER_ENABLED = false;

export interface EntitlementGrant {
  user_id: string;
  plan: "plus";
  source: "mock" | "operator_comp";
  grant_ref: string;
  starts_at: number;
  expires_at: number;
  revoked_at: null;
}

const USER_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const GRANT_REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEYS = ["user_id", "source", "grant_ref", "starts_at", "expires_at"];

/** Strict snapshot; null refuses. nowSeconds bounds the window:
 * a grant may start at most a day early/late-dated is refused
 * outright (backdating would rewrite history), and must not
 * already be expired. */
export function validateEntitlementGrant(
  input: unknown,
  nowSeconds: number,
): EntitlementGrant | null {
  try {
    if (!Number.isSafeInteger(nowSeconds) || nowSeconds < 0) return null;
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      return null;
    }
    const r = input as Record<string, unknown>;
    const keys = Object.keys(r);
    if (keys.length !== KEYS.length || keys.some((k) => !KEYS.includes(k))) {
      return null;
    }
    const userId = r.user_id;
    const source = r.source;
    const grantRef = r.grant_ref;
    const startsAt = r.starts_at;
    const expiresAt = r.expires_at;
    if (typeof userId !== "string" || !USER_ID.test(userId)
        || userId.includes("//")) return null;
    if (source !== "mock" && source !== "operator_comp") return null;
    if (typeof grantRef !== "string" || !GRANT_REF.test(grantRef)) return null;
    if (!Number.isSafeInteger(startsAt) || !Number.isSafeInteger(expiresAt)) {
      return null;
    }
    const starts = startsAt as number;
    const expires = expiresAt as number;
    if (starts < nowSeconds - 86_400) return null;
    if (expires <= starts || expires <= nowSeconds) return null;
    if (expires - starts > ENTITLEMENT_GRANT_MAX_SECONDS) return null;
    return {
      user_id: userId, plan: "plus", source, grant_ref: grantRef,
      starts_at: starts, expires_at: expires, revoked_at: null,
    };
  } catch {
    return null;
  }
}

export type EntitlementGrantOutcome =
  | "granted" | "already_granted" | "conflict" | "invalid" | "unavailable";

export interface EntitlementGrantWriter {
  grant(input: unknown, nowSeconds: number): Promise<{
    outcome: EntitlementGrantOutcome;
    granted: boolean;
    spend_authority: false;
  }>;
}

interface GrantDb {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      first<T>(): Promise<T | null>;
      run(): Promise<{ meta?: { changes?: number } }>;
    };
  };
}

const SELECT_SQL =
  "SELECT user_id, plan, source, grant_ref, starts_at, expires_at, revoked_at" +
  " FROM entitlements WHERE user_id = ?";
const INSERT_SQL =
  "INSERT INTO entitlements" +
  " (user_id, plan, source, grant_ref, starts_at, expires_at, revoked_at)" +
  " VALUES (?, 'plus', ?, ?, ?, ?, NULL)";
const REPLACE_SQL =
  "UPDATE entitlements SET plan = 'plus', source = ?, grant_ref = ?," +
  " starts_at = ?, expires_at = ?, revoked_at = NULL" +
  " WHERE user_id = ? AND grant_ref IS ?";

function sameGrant(row: EntitlementRow, grant: EntitlementGrant): boolean {
  return row.plan === "plus" && row.source === grant.source
    && row.grant_ref === grant.grant_ref
    && row.starts_at === grant.starts_at
    && row.expires_at === grant.expires_at
    && row.revoked_at === null;
}

function replaceable(row: EntitlementRow, nowSeconds: number): boolean {
  // Only a grant already expired/revoked at write time may be
  // replaced by a new ref. A future-dated renewal over a still-
  // active grant is a conflict: replacing now would truncate
  // the active grant before its expiry.
  const expired = row.expires_at !== null
    && Number.isInteger(row.expires_at)
    && row.expires_at <= nowSeconds;
  const revoked = row.revoked_at !== null
    && Number.isInteger(row.revoked_at)
    && row.revoked_at <= nowSeconds;
  return expired || revoked;
}

export function createD1EntitlementGrantWriter(
  db: GrantDb,
  opts: { dbTimeoutMs?: unknown } = {},
): EntitlementGrantWriter {
  const timeoutMs = resolveEntitlementGrantDbTimeoutMs(opts?.dbTimeoutMs);
  const bounded = <T>(op: () => Promise<T>): Promise<T> => {
    if (timeoutMs === null) {
      return Promise.reject(new Error("entitlement_grant_bad_db_timeout"));
    }
    return boundedOp(
      (async () => op())(), timeoutMs,
      "entitlement_grant_db_timed_out");
  };
  const result = (outcome: EntitlementGrantOutcome) => ({
    outcome,
    granted: outcome === "granted" || outcome === "already_granted",
    spend_authority: false as const,
  });
  async function find(userId: string): Promise<EntitlementRow | null> {
    return bounded(
      () => db.prepare(SELECT_SQL).bind(userId).first<EntitlementRow>());
  }
  return {
    async grant(input, nowSeconds) {
      const grant = validateEntitlementGrant(input, nowSeconds);
      if (!grant) return result("invalid");
      let existing: EntitlementRow | null;
      try {
        existing = await find(grant.user_id);
      } catch {
        return result("unavailable");
      }
      if (existing && existing.user_id !== grant.user_id) {
        return result("conflict");
      }
      if (existing && existing.grant_ref === grant.grant_ref) {
        return result(sameGrant(existing, grant)
          ? "already_granted" : "conflict");
      }
      try {
        if (!existing) {
          await bounded(() => db.prepare(INSERT_SQL).bind(
            grant.user_id, grant.source, grant.grant_ref,
            grant.starts_at, grant.expires_at,
          ).run());
          return result("granted");
        }
        if (!replaceable(existing, nowSeconds)) return result("conflict");
        const replaced = await bounded(() => db.prepare(REPLACE_SQL).bind(
          grant.source, grant.grant_ref, grant.starts_at,
          grant.expires_at, grant.user_id, existing.grant_ref,
        ).run());
        // changes !== 1 means a concurrent writer moved first;
        // report conflict rather than claim a grant we did not make.
        return result(replaced.meta?.changes === 1 ? "granted" : "conflict");
      } catch {
        // Insert raced another writer (PK) or D1 failed: re-read
        // and classify honestly; never claim granted on a guess.
        try {
          const now = await find(grant.user_id);
          if (now && now.grant_ref === grant.grant_ref
              && sameGrant(now, grant)) return result("already_granted");
          if (now) return result("conflict");
        } catch { /* fall through */ }
        return result("unavailable");
      }
    },
  };
}

export interface EntitlementGrantDeps {
  writer: EntitlementGrantWriter;
  authenticate(request: Request): Promise<{ sub: string } | Response>;
  loadKillSwitch(): Promise<{ paused: boolean }>;
  nowSeconds(): number;
  /** Lower-only RPC bound; see ENTITLEMENT_RPC_TIMEOUT_MS. */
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
    error, granted: false, stored: false,
    grant_route: ENTITLEMENT_GRANT_ROUTE,
    writer_enabled: false, grant_authorized: false,
    spend_authority: false, payment_available: false,
  }, status, extra);
}

/** POST /v1/entitlement/grant — inert preview only. Validates
 * exactly what the writer would accept, then refuses to write:
 * the writer is not called while the hard switch is off. */
export async function handleEntitlementGrant(
  request: Request,
  deps: EntitlementGrantDeps,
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
  // PASS 357 selective (entitlement 1937b9af body/auth
  // bounded, repo-native): kill/auth awaited unbounded and
  // the body was buffered whole by request.text() before
  // the size check (a junk/absent Content-Length sailed
  // past the declared-length pre-check). Deps race the
  // lower-only entitlement RPC bound (junk config fails
  // closed before any dep is called) and the body streams
  // under ENTITLEMENT_GRANT_MAX_BODY_BYTES.
  const timeoutMs = resolveEntitlementRpcTimeoutMs(deps?.rpcTimeoutMs);
  if (timeoutMs === null) return refused(503, "entitlement_unavailable");
  let paused: boolean;
  try {
    paused = (await boundedOp(
      (async () => deps.loadKillSwitch())(), timeoutMs,
      "entitlement_rpc_timed_out"))?.paused !== false;
  } catch {
    paused = true;
  }
  if (paused) return refused(503, "kill_switch_paused");
  let auth: { sub: string } | Response;
  try {
    auth = await boundedOp(
      (async () => deps.authenticate(request))(), timeoutMs,
      "entitlement_rpc_timed_out");
  } catch {
    return refused(503, "entitlement_unavailable");
  }
  if (auth instanceof Response) return auth;
  if (typeof auth?.sub !== "string" || auth.sub.length === 0 ||
      auth.sub.length > 256) {
    return refused(503, "entitlement_unavailable");
  }
  if (!request.body) return refused(400, "invalid_request");
  let text: string;
  try {
    text = await readBoundedText(
      request.body, request.headers,
      ENTITLEMENT_GRANT_MAX_BODY_BYTES, timeoutMs,
      "body_too_large", "invalid_request");
  } catch (err) {
    return err instanceof Error && err.message === "body_too_large"
      ? refused(413, "body_too_large")
      : refused(400, "invalid_request");
  }
  let body: unknown;
  try { body = JSON.parse(text); } catch {
    return refused(400, "invalid_request");
  }
  const grant = validateEntitlementGrant(body, deps.nowSeconds());
  if (!grant) return refused(400, "invalid_request");
  // No operator authorisation exists yet, so even the preview
  // is own-subject only: nobody probes another user's grant.
  if (grant.user_id !== auth.sub) return refused(403, "grant_not_authorized");
  if (!ENTITLEMENT_GRANT_WRITER_ENABLED) {
    return json({
      error: "entitlement_grant_writer_disabled",
      outcome: "preview_only",
      granted: false, stored: false,
      grant_route: ENTITLEMENT_GRANT_ROUTE,
      writer_enabled: false, grant_authorized: false,
      spend_authority: false, payment_available: false,
      preview: {
        plan: grant.plan, source: grant.source,
        starts_at: grant.starts_at, expires_at: grant.expires_at,
      },
    }, 501);
  }
  // Unreachable while the hard switch is off; kept so enabling
  // is a one-line code change reviewed with operator auth.
  let written: Awaited<ReturnType<EntitlementGrantWriter["grant"]>>;
  try {
    written = await boundedOp(
      (async () => deps.writer.grant(grant, deps.nowSeconds()))(),
      timeoutMs, "entitlement_rpc_timed_out");
  } catch {
    return refused(503, "entitlement_unavailable");
  }
  return json({
    outcome: written.outcome, granted: written.granted,
    stored: written.granted, spend_authority: false,
    payment_available: false,
  }, written.granted ? 200 : 409);
}

/** Public /v1/config descriptor: terms only, no user data. */
export function entitlementGrantConfigView() {
  return {
    grant_route: ENTITLEMENT_GRANT_ROUTE,
    writer_enabled: false,
    grant_authorized: false,
    sources: ["mock", "operator_comp"],
    payment_available: false,
    spend_authority: false,
    max_grant_seconds: ENTITLEMENT_GRANT_MAX_SECONDS,
  };
}
