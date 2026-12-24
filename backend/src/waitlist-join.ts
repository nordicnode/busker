// Waitlist join backend, inert end to end. POST
// /v1/waitlist/join exists so the CLI has a real route to call,
// but it collects and stores NOTHING: no identity fields are
// accepted (extra keys are refused whole and never echoed), no
// D1/KV write happens on any path, and every outcome reports
// joined:false / stored:false / join_authorized:false. State is
// derived server-side from the live kill-switch + runtime
// config (src/index.ts builds the view; signups require BOTH
// switches on, stricter than the /v1/config descriptor) — the
// client can never claim "open", a queue position, or an age
// gate pass it did not earn: github_age_days is self-reported
// preview input only and authorises nothing. Flipping KV
// signups on does NOT start collecting; a real join needs
// storage, consent/privacy terms and Mikey's signup
// authorisation first, then this handler is where it lands.
// Zero-loss: no spend, no pool, no outreach on any path.
import { WAITLIST_MIN_GITHUB_AGE_DAYS } from "./biz-core-flow.ts";
import { boundedOp, readBoundedText } from "./bounded-body.ts";

/** PASS 359 selective (nordicnode0012@gmail.com auth
 * da976c00 body bounded, repo-native, not verbatim): the
 * signup body was buffered whole by request.text() before
 * the size check and loadView awaited unbounded. Body
 * streams under WAITLIST_JOIN_MAX_BODY_BYTES, view races
 * WAITLIST_RPC_TIMEOUT_MS (lower-only rpcTimeoutMs; junk
 * config fails closed paused before any dep is called).
 * Still inert: collects and stores nothing. */
export const WAITLIST_RPC_TIMEOUT_MS = 2_000;

export function resolveWaitlistRpcTimeoutMs(
  value: unknown,
): number | null {
  if (value === undefined) return WAITLIST_RPC_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || (value as number) < 1 ||
      (value as number) > WAITLIST_RPC_TIMEOUT_MS) return null;
  return value as number;
}

export const WAITLIST_JOIN_ROUTE = "/v1/waitlist/join";
export const WAITLIST_JOIN_MAX_BODY_BYTES = 1024;

export interface WaitlistJoinView {
  state: "open" | "waitlist" | "paused";
  signups_available: boolean;
}

export interface WaitlistJoinDeps {
  /** Server-derived view; junk/throw fails closed to paused. */
  loadView: () => Promise<WaitlistJoinView>;
  /** Lower-only RPC bound; see WAITLIST_RPC_TIMEOUT_MS. */
  rpcTimeoutMs?: unknown;
}

const PAUSED: WaitlistJoinView = { state: "paused", signups_available: false };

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
  // Never echo client input: identity junk sent here must not
  // come back in the response (or land in a log via it).
  return json({
    error, joined: false, stored: false, collects: [],
    join_route: WAITLIST_JOIN_ROUTE, join_authorized: false,
  }, status, extra);
}

async function loadView(
  deps: WaitlistJoinDeps,
  timeoutMs: number,
): Promise<WaitlistJoinView> {
  try {
    const view = await boundedOp(
      (async () => deps.loadView())(), timeoutMs,
      "waitlist_rpc_timed_out");
    if (!view || typeof view !== "object") return PAUSED;
    const state = view.state;
    const available = view.signups_available;
    // Coherent pairs only, strict boolean: anything else is
    // garbled config and fails closed, agreeing with
    // waitlistView / waitlistJoinFlow.
    if (state === "paused" && available === false) return PAUSED;
    if (state === "waitlist" && available === false)
      return { state, signups_available: false };
    if (state === "open" && available === true)
      return { state, signups_available: true };
    return PAUSED;
  } catch {
    return PAUSED;
  }
}

export async function handleWaitlistJoin(
  request: Request, deps: WaitlistJoinDeps,
): Promise<Response> {
  if (request.method !== "POST")
    return refused(405, "method_not_allowed", { allow: "POST" });
  let url: URL;
  try { url = new URL(request.url); } catch {
    return refused(400, "invalid_request");
  }
  if (url.search !== "") return refused(400, "invalid_request");
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json\s*(;.*)?$/i.test(contentType))
    return refused(415, "unsupported_media_type");
  const timeoutMs = resolveWaitlistRpcTimeoutMs(deps?.rpcTimeoutMs);
  if (timeoutMs === null) return refused(503, "waitlist_unavailable");
  if (!request.body) return refused(400, "invalid_request");
  let text: string;
  try {
    text = await readBoundedText(
      request.body, request.headers, WAITLIST_JOIN_MAX_BODY_BYTES,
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
  if (!body || typeof body !== "object" || Array.isArray(body))
    return refused(400, "invalid_request");
  const keys = Object.keys(body);
  // Exactly consent + github_age_days. Email/username/any
  // identity or extra key refuses the whole request: inert
  // means collecting nothing, not collecting-and-discarding.
  if (keys.length !== 2 || !keys.includes("consent")
      || !keys.includes("github_age_days"))
    return refused(400, "invalid_request");
  const { consent, github_age_days: age } =
    body as { consent: unknown; github_age_days: unknown };
  if (typeof consent !== "boolean") return refused(400, "invalid_request");
  if (age !== null && (!Number.isInteger(age)
      || (age as number) < 0 || (age as number) > 100_000))
    return refused(400, "invalid_request");

  const view = await loadView(deps, timeoutMs);
  const base = {
    state: view.state,
    signups_available: view.signups_available,
    joined: false, stored: false, collects: [] as never[],
    join_route: WAITLIST_JOIN_ROUTE,
    // No queue is stored, so no position is promised.
    position_preview: null,
    preview_only: true, join_authorized: false,
  };
  if (view.state === "paused")
    return json({ outcome: "paused_no_join", ...base }, 503);
  if (!consent)
    return json({ outcome: "consent_required", ...base }, 422);
  if (age === null || (age as number) < WAITLIST_MIN_GITHUB_AGE_DAYS)
    return json({ outcome: "ineligible_github_age", ...base }, 403);
  if (view.state !== "open" || !view.signups_available)
    return json({ outcome: "waitlist_preview_only", ...base }, 202);
  return json({ outcome: "ready_to_join_but_inert", ...base }, 202);
}
