import type { SessionClaims } from "./auth/index.ts";
import type { KillSwitchConfig } from "./kill-switch.ts";
import type { DailyPaidPool } from "./pool.ts";
import { poolSharePerActiveUser } from "./active-free.ts";
import {
  POOL_FALLBACK_MESSAGE,
  type CostSource,
  type ReserveDecision,
} from "./budget/pool-budget.ts";
import {
  authorizeGuestPoolRequest,
  GUEST_DAILY_MAX,
  type GuestQuotaPort,
} from "./guest-quota.ts";
import {
  alertsFromPoolStatus,
  CACHE_ALERT_MIN_TURNS,
  observeCacheAlerts,
  type AlertPort,
} from "./alerts.ts";
import type { SessionTracker } from "./session.ts";
import type { OverCapGuardPort } from "./over-cap-guard.ts";
import {
  hasLoneSurrogate,
  hasUnsafeControls,
  isPromoModel,
  isPromoShapedModel,
  isProviderNotDispatched,
  PROMO_KILL_SURFACE,
  isSaneProviderId,
  SessionRoutePins,
  validateProviderResult,
  type PromoConfig,
  type ProviderPort,
} from "./provider.ts";
import { byokWiring, promoWiring } from "./biz-wiring.ts";
import type { UsageLedgerPort } from "./usage-ledger.ts";
import type { ProviderCapPort } from "./provider-cap-source.ts";
import type { AbuseLimiterPort } from "./abuse-limiter.ts";
import {
  buildReserveEvent,
  buildSettleEvent,
  type LedgerEvent,
  type LedgerEventsPort,
} from "./ledger.ts";
import type {
  PrepaidAdmissionPort,
  PrepaidDecision,
} from "./prepaid.ts";
import {
  ephemeralTranscriptSigner,
  finishTurn,
  parseAgentEnvelope,
  providerMessages,
  transcriptCompactionEpoch,
  REJECTION_MESSAGES,
  verifyTranscript,
  type AgentEnvelope,
  type TranscriptSigner,
  type TurnOutcome,
} from "./agent/envelope.ts";
import { AGENT_MANIFEST_ID, AGENT_PROVIDER_TOOLS } from "./agent/manifest.ts";

// Request handlers for the first wired backend slice. Kept free of
// Cloudflare imports so they unit-test under Node; index.ts injects the
// real KV reads and the GlobalBudget Durable Object stub.
//
// Zero-loss rules enforced here (ADR-0007/0008):
// - runtime kill-switch paused stops every pool/provider path for
//   every tier; only a signed-in BYOK-tier account still gets its
//   $0 byok_direct answers (mode byok 200, mode paid 409) while
//   paused (ADR-0004 amendment 2026-12-23). Promo, Plus, Free and
//   Guest stay paused; anonymous/unauthenticated stays paused;
// - paid Free/Guest reserves max cost against today's revenue-pegged
//   pool before any provider work, pool $0 => promo/BYOK fallback;
// - prepaid admission (src/prepaid.ts, migration 0009): paid
//   dispatch draws only on manually topped-up provider prepaid
//   (never auto-recharge). Free/Guest spendable pool shrinks to
//   min(pool, prepaid daily/monthly caps, usable prepaid net) so
//   the cumulative reserve bound cannot exceed prepaid; Plus paid
//   is bounded per request by the same ceiling. Empty/frozen/
//   invalid prepaid admits no paid dispatch (promo/BYOK exempt);
// - BYOK never touches the pool (it goes CLI -> provider directly, so
//   this endpoint only confirms that routing, it never sees a key);
//   a signed-in BYOK-tier user is a valid session (never 503'd), and
//   its paid requests get 409 byok_direct before any pool work;
//   provider keys in headers/body are refused, never accepted;
// - provider/promo (src/provider.ts, selective port of the backend
//   Space delta): no provider configured => admitted paid/promo
//   settles at $0 with provider_not_configured; promo is $0-only,
//   allowlisted models, badge + explicit opt-in required; paid
//   settles actual cost capped at the reservation.
// - Zero-loss settle policy (ADR-0009, supersedes PASS255's $0
//   settle of junk results): $0 only when the request provably never
//   left (pre-dispatch). After dispatch, a junk result, throw,
//   timeout or network error settles the FULL reservation flagged
//   cost_source=reserved_unknown; a reported cost above the
//   reservation is refused and settles the full reservation
//   (provider_over_cap). Junk figures are never echoed.
// - PASS 255 selective hardening: strict bounded completion schema
//   (unknown/credential fields refused, never ignored), provider
//   results validated in every mode before settle/echo, provider
//   throws in promo/Plus are 502 not uncaught, paid settle is
//   never NaN/above reservation.
// - PASS 260 selective hardening (Space PASS 260 tar b67e8386 vs
//   ba8a9a2, repo-native, not verbatim): every injected dep is
//   validated before it can admit spend — authenticate/loadKill-
//   Switch/loadPool/reserve throws or junk fail closed, an
//   allowed decision without a reservation id never reaches a
//   provider, settle is attempted exactly once (a failed settle
//   is never retried as $0), unknown claim tiers never fall
//   through to the pool. Auth delta is PR #64, not duplicated.
// - PASS 266 selective hardening (Space PASS 266 tar b127a497 vs
//   31fcc91, repo-native): claims/kill-switch/promo/provider are
//   snapshotted once (getters cannot flip a validated value), a
//   pinned route that has since been disabled is refused, and a
//   junk poolEnabled flag fails closed like pool-off.
// - PASS 269 selective hardening (Space PASS 269 tar 7573cf8e vs
//   d344f43, repo-native): injected dep functions are snapshotted
//   once (throwing/flipping getters fail closed, never uncaught),
//   expired/junk-dated claims are refused, a stale/future-dated
//   pool never funds spend, reserve decisions are single-read,
//   and a provider result for a different model than requested
//   is refused in promo/Plus/paid.
// - PASS 272 selective hardening (Space PASS 272 tar df2eb319
//   vs 426cc23, repo-native): session claims must be live,
//   not future-dated, and within the 15-minute session TTL;
//   a pool above the $1/day hard cap never funds spend;
//   budget reserve/settle and guest-quota reserve are
//   snapshotted once (flipping getters cannot swap the port
//   between check and call); guest authz fields single-read.
// - PASS 278 selective hardening (Space PASS 278 tar 699ac9e3 vs
//   10e8616, repo-native): a reserve decision must name the exact
//   reservation id requested (a hold under another id is not this
//   request's hold), a paid provider cost above the reservation
//   is refused and settled $0 instead of clamped into validity,
//   and a promo badge must carry the log/train + opt-in warning.
// - PASS 281 selective hardening (Space PASS 281 tar 85917fc9 vs
//   a3fc477, repo-native): future-dated session claims (iat
//   beyond clock skew) never admit spend; a paid max-cost above
//   today's whole pool is refused before any reserve/guest-quota
//   burn; promo cache stats record only after the $0 cost check;
//   guest remaining above the daily max is junk, never echoed;
//   echoed badge/reserve text rejects C1/bidi controls too.
// - PASS 284 selective hardening (Space PASS 284 tar 855bd30a vs
//   34ff94d, repo-native): a declared completions body over
//   8 MiB is refused 413 before JSON parsing.
// - PASS 287 selective hardening (Space PASS 287 tar 074a35c1 vs
//   75aa311, repo-native): completions need a non-empty user
//   turn before they can reserve/spend, and a missing budget
//   settle port refuses before reserve/provider (unrecordable
//   spend is never incurred).
// - PASS 290 selective hardening (Space PASS 290 tar 70f2e555 vs
//   d265dbf, repo-native): the 8 MiB cap binds the actual body
//   stream too (chunked/no-length bodies are not read unbounded
//   into JSON parsing, junk declared length refuses), and an
//   empty-day pool record is the $0 EMPTY_POOL shape only — a
//   dateless record carrying money/providers never funds spend;
//   pool figures are capped and provider lists deduplicated by
//   refusal, agreeing with src/pool.ts.
// - PASS 293 selective hardening (Space PASS 293 tar a030b982 vs
//   2268295, config 459ad37e / provider 1b81f483 / completions
//   6015d915, repo-native): the runtime daily cap binds the
//   effective pool completions reserve against (and usage
//   reports), not just the /v1/config display and alert ceiling;
//   a junk cap fails closed. Session route pins are bound to
//   the authenticated subject, so one user cannot pin another
//   user's session id to a route or pollute its cache stats.

// - PASS 296 selective hardening (Space PASS 296 tar 3ba64153 vs
//   e1b3402, repo-native): the body stream decodes as fatal
//   UTF-8 — invalid bytes refuse instead of silently mutating
//   the prompt with replacement characters.
// - PASS 302 selective hardening (Space PASS 302 tar af4e297e
//   vs 2b88fdb, repo-native): paid mode naming a promo-shaped
//   model (":free" / "/promo") is refused at parse — promo
//   models run only on the promo route, allowlisted, badged
//   and opted into, never against the sponsor pool.
// - Server-owned agent (plan 6.5 amendment 2026-12-23): on the
//   sponsor-funded routes (promo, paid incl. Plus) the client no
//   longer writes the prompt. It sends a constrained turn envelope
//   (src/agent/envelope.ts); the Worker supplies the system prompt,
//   the versioned tool manifest (src/agent/manifest.ts) and the
//   model. Client system/tools/model/sampling/messages are refused
//   400 agent_envelope_rejected, never merged. Prior turns must
//   carry the server's transcript HMAC (bound to account, session
//   and manifest), model tool calls and client tool results are
//   checked against the manifest and the ids the server issued.
//   BYOK ($0 byok_direct answers) keeps its existing shape.

// - PASS 324 selective hardening (nordicnode0012@gmail.com
//   Space59 vs main d805ca5, repo-native): while a paid attempt
//   is in flight, a hold heartbeat pokes every HEARTBEAT_MS
//   (reserve TTL / 3, lower-only override). A definitive
//   hold-loss verdict (404/409 with one of the 11 lease/hold
//   codes) aborts the attempt and settles the full ceiling
//   retryable:false — the hold is gone, so continuing could
//   spend unreserved money. Transient heartbeat failures
//   (503, throws, junk) never abort a healthy attempt.
// - PASS 328 selective hardening (nordicnode0012@gmail.com
//   Space59 PASS 328 tar 0bb78086 vs 8987c83, completions
//   fe96eea2, repo-native): every admission RPC is bounded
//   in time — auth, kill-switch, pool, alert gate, budget
//   reserve and guest quota each race ADMISSION_RPC_TIMEOUT_MS
//   (lower-only override). A hung admission dep previously
//   hung the request forever (and, post-reserve, wedged the
//   hold until expiry); now it fails closed on the existing
//   per-surface 503, a late landing is ignored, a late
//   rejection is swallowed, and a budget reserve that lands
//   allowed after its timeout is released at $0
//   not_dispatched so no stranded hold outlives the refusal.
//   A guest-quota reserve landing late still burns quota
//   (complete/release never refund, by design).
// - PASS 331 selective hardening (nordicnode0012@gmail.com
//   Space59 PASS 331 tar 8be214ea vs 0edd2d7, completions
//   9aa74013, repo-native): every post-admission RPC is
//   bounded in time — budget settle, pool-alert status /
//   observe, cache-alert observe, usage-ledger record,
//   over-cap guard and the hold-heartbeat poke each race
//   POST_ADMISSION_RPC_TIMEOUT_MS (lower-only override). A
//   hung post-admission dep previously hung the response
//   forever after money had already moved; now settle
//   timeout is a failed settle (never retried, reservation
//   expiry charges the full hold), the contained observers
//   fail into their existing swallow, a late landing is
//   ignored and a late rejection is swallowed.

/** Reserve TTL the heartbeat cadence is derived from. */
export const RESERVE_TTL_MS = 600_000;
export const HEARTBEAT_MS = RESERVE_TTL_MS / 3;

export const DEFINITIVE_HOLD_LOSS_CODES: ReadonlySet<string> = new Set([
  "session_lease_lost",
  "session_lease_expired",
  "reservation_unknown",
  "reservation_quarantined",
  "reservation_max_lifetime",
  "hold_unknown",
  "hold_quarantined",
  "hold_max_lifetime",
  "byok_quota_hold_not_found",
  "byok_quota_hold_terminal",
  "byok_quota_hold_max_lifetime",
]);

/** Lower-only heartbeat override: 1..HEARTBEAT_MS, else the dep
 * is not accepted (a slower heartbeat could outlive the hold). */
export function resolveHeartbeatMs(value: unknown): number {
  if (value === undefined) return HEARTBEAT_MS;
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1 ||
    (value as number) > HEARTBEAT_MS
  ) {
    throw new Error("completions_dep_not_accepted");
  }
  return value as number;
}

/** Hard ceiling for one admission RPC; deps may only lower it. */
export const ADMISSION_RPC_TIMEOUT_MS = 2_000;
const ADMISSION_TIMED_OUT = Symbol("busker.routes.admission_timed_out");

/** Lower-only admission override: 1..ADMISSION_RPC_TIMEOUT_MS,
 * else the dep is not accepted (a slower admission bound could
 * wedge a request, or a hold, past every other guard). */
export function resolveAdmissionRpcTimeoutMs(value: unknown): number {
  if (value === undefined) return ADMISSION_RPC_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1 ||
    (value as number) > ADMISSION_RPC_TIMEOUT_MS
  ) {
    throw new Error("completions_dep_not_accepted");
  }
  return value as number;
}

/** Hard ceiling for one post-admission RPC; deps may only
 * lower it. */
export const POST_ADMISSION_RPC_TIMEOUT_MS = 2_000;
const POST_ADMISSION_TIMED_OUT =
  Symbol("busker.routes.post_admission_timed_out");

/** Lower-only post-admission override:
 * 1..POST_ADMISSION_RPC_TIMEOUT_MS, else the dep is not
 * accepted (a slower bound could hang a settled response, or
 * a hold, past every other guard). */
export function resolvePostAdmissionRpcTimeoutMs(
  value: unknown,
): number {
  if (value === undefined) return POST_ADMISSION_RPC_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1 ||
    (value as number) > POST_ADMISSION_RPC_TIMEOUT_MS
  ) {
    throw new Error("completions_dep_not_accepted");
  }
  return value as number;
}

function admissionRpcTimeoutMs(deps: RouteDeps): number {
  return resolveAdmissionRpcTimeoutMs(deps.admissionRpcTimeoutMs);
}

/** Race one admission RPC against its bound. Timeout throws
 * admission_rpc_timed_out into the caller's existing fail-closed
 * catch; a late landing is ignored (onLate may still reconcile
 * it, e.g. release a late reserve) and a late rejection is
 * swallowed, never unhandled. */
async function boundedAdmission<T>(
  op: Promise<T>,
  timeoutMs: number,
  onLate?: (value: T) => void,
): Promise<T> {
  const tracked = Promise.resolve(op);
  tracked.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raced = await Promise.race([
      tracked,
      new Promise<typeof ADMISSION_TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(ADMISSION_TIMED_OUT), timeoutMs);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    if (raced === ADMISSION_TIMED_OUT) {
      if (onLate) {
        tracked.then(
          (value) => {
            try { onLate(value); } catch { /* refusal stands */ }
          },
          () => undefined,
        );
      }
      throw new Error("admission_rpc_timed_out");
    }
    return raced;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function postAdmissionRpcTimeoutMs(deps: RouteDeps): number {
  return resolvePostAdmissionRpcTimeoutMs(
    deps.postAdmissionRpcTimeoutMs,
  );
}

/** Race one post-admission RPC against its bound. Timeout
 * throws post_admission_rpc_timed_out into the caller's
 * existing contained/fail-closed catch; a late landing is
 * ignored and a late rejection is swallowed, never
 * unhandled. */
async function boundedPostAdmission<T>(
  op: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const tracked = Promise.resolve(op);
  tracked.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raced = await Promise.race([
      tracked,
      new Promise<typeof POST_ADMISSION_TIMED_OUT>((resolve) => {
        timer = setTimeout(
          () => resolve(POST_ADMISSION_TIMED_OUT),
          timeoutMs,
        );
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    if (raced === POST_ADMISSION_TIMED_OUT) {
      throw new Error("post_admission_rpc_timed_out");
    }
    return raced;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Definitive hold loss iff ok===false, status 404|409, and the
 * code is one of the 11 lease/hold codes. Anything else —
 * transient 503, junk, throwing getters — is not definitive. */
export function definitiveHoldLossCode(value: unknown): string | null {
  try {
    if (typeof value !== "object" || value === null) return null;
    const raw = value as Record<string, unknown>;
    const ok = raw.ok;
    const status = raw.status;
    const code = raw.code;
    if (ok !== false) return null;
    if (status !== 404 && status !== 409) return null;
    if (typeof code !== "string") return null;
    return DEFINITIVE_HOLD_LOSS_CODES.has(code) ? code : null;
  } catch {
    return null;
  }
}

export interface BudgetPort {
  reserve(input: {
    day: string;
    poolUsdMicros: number;
    reservationId: string;
    tier: string;
    maxCostUsdMicros: number;
  }): Promise<ReserveDecision>;
  /** meta.costSource flags how the amount was derived (see
   * CostSource); ports that predate it may ignore the third arg. */
  settle(
    reservationId: string,
    actualCostUsdMicros: number,
    meta?: { costSource: CostSource },
  ): Promise<void>;
  /**
   * Hold heartbeat coordinator: renew the reservation lease
   * while a paid attempt runs; definitive loss verdict aborts
   * it (PASS 324). Production GlobalBudget implements it;
   * routes fall back to it when no holdHeartbeat dep is set.
   */
  heartbeat?(reservationId: string): Promise<unknown>;
  /** Real settled/reserved state for pool alerts; absent = unknown. */
  status?(): Promise<{
    day: string;
    poolUsdMicros: number;
    spentUsdMicros: number;
    reservations: Record<string, number>;
  } | null>;
}

export interface RouteDeps {
  loadKillSwitch(): Promise<KillSwitchConfig>;
  loadPool(): Promise<DailyPaidPool>;
  budget: BudgetPort;
  /** Server-side active Free user count (D1/DO). Never client-supplied. */
  loadActiveFreeUsers?(): Promise<number | null>;
  today(): string;
  newReservationId(): string;
  /**
   * Auth middleware (src/auth/index.ts). Wired in index.ts so the
   * deployed Worker always requires a session JWT on completions and
   * usage; omitted only in unit tests of the pool logic. Returns
   * claims, or a Response to send as-is.
   */
  authenticate?(request: Request): Promise<SessionClaims | Response>;
  /** Mock/real provider; null/absent = provider_not_configured. */
  provider?: ProviderPort | null;
  /** $0 promo allowlist; absent/empty = promo off. */
  promo?: PromoConfig;
  /** Session route pins for cache stability. */
  routePins?: SessionRoutePins;
  /**
   * Runtime pool flag (src/runtime-config.ts). Index always sets
   * it from KV (absent/garbled = false, fail closed); omitted only
   * in unit tests of the pool logic. Pool-off stops paid
   * Free/Guest with 503 pool_disabled; BYOK/Plus/promo unaffected.
   */
  poolEnabled?: boolean;
  /**
   * Runtime paid flag (src/runtime-config.ts paidEnabled, KV
   * paid_enabled; ADR-0009 amendment). Index always sets it from KV
   * (garbled = false, fail closed); omitted only in unit tests.
   * False stops EVERY paid provider route regardless of tier (Free,
   * Guest and Plus) with 503 paid_paused; BYOK and promo are handled
   * before this gate and never see it. Any non-boolean fails closed.
   */
  paidEnabled?: boolean;
  /**
   * Guest quota (src/guest-quota.ts). Index always sets it (absent
   * DO/secret fails closed inside the port); omitted only in unit
   * tests of the pool logic, where paid guest then fails closed.
   */
  guestQuota?: GuestQuotaPort;
  /**
   * Alert observe/gate (src/alerts.ts, migration 0010). Index
   * always sets the D1 store; omitted only in unit tests. A broken
   * store fails paid Free/Guest closed; BYOK/Plus/promo exempt.
   */
  alerts?: AlertPort;
  /** Runtime daily cap for pool-alert ceiling; absent = $1 hard cap. */
  dailyCapUsdMicros?: number;
  /** Session pin + cache turn stats (src/session.ts). Index sets
   * it; recordTurn stats feed observeCacheAlerts per-session,
   * then the cross-session aggregate for the pinned route is
   * observed as aggregate proof (the only thing that resolves
   * that route's cache alert). Verdicts never change
   * admission/settle. */
  sessionTracker?: SessionTracker;
  /**
   * Over-cap guard (src/over-cap-guard.ts, ADR-0009 amendment).
   * Index always sets it; omitted only in unit tests. A
   * provider_over_cap settle raises a critical alert and pauses
   * paid; a failed write latches paid closed in this isolate.
   */
  overCapGuard?: OverCapGuardPort;
  /**
   * PASS 324 hold heartbeat: poked every heartbeatMs while a
   * paid attempt is in flight. A definitive hold-loss verdict
   * ({ ok:false, status:404|409, code:<lease/hold code> })
   * aborts the attempt and settles the ceiling. Absent = no
   * heartbeat (unit tests only; production index.ts injects
   * the GlobalBudget coordinator, and routes otherwise fall
   * back to budget.heartbeat when the port provides one).
   * Called with this request's reservation id.
   */
  holdHeartbeat?: (reservationId: string) => Promise<unknown>;
  /** Lower-only heartbeat period, 1..HEARTBEAT_MS. */
  heartbeatMs?: number;
  /** PASS 331: lower-only bound for each post-admission RPC
   * (settle, pool/cache alert observe, usage-ledger record,
   * over-cap guard, heartbeat poke),
   * 1..POST_ADMISSION_RPC_TIMEOUT_MS. A junk value fails
   * settle closed and the contained observers into their
   * existing swallow. */
  postAdmissionRpcTimeoutMs?: number;
  /**
   * usage_ledger writer (src/usage-ledger.ts). Index always sets
   * the D1 store; omitted only in unit tests. One row per
   * provider run that settled/completed feeds the transparency
   * cache-metrics aggregation. A failed write never changes
   * admission, settle, or the completion already paid for.
   */
  usageLedger?: UsageLedgerPort;
  /**
   * Abuse limiter (src/abuse-limiter.ts, plan 9). Index always
   * sets the DO port (absent binding/secret/HAL-SET limits fail
   * closed inside it); omitted only in unit tests of the pool
   * logic. Gates paid Free/Guest before any pool/guest reserve,
   * so a denial burns neither; the lease settles at the actual
   * settled amount. BYOK/promo/Plus never reach it.
   */
  abuseLimiter?: AbuseLimiterPort;
  /**
   * ledger_events writer (src/ledger.ts, migration 0008).
   * Index always sets the D1 store; omitted only in unit tests.
   * Reserve/settle audit events (global scope) feed the
   * cost-ledger reconciliation and Open Books estimated split;
   * until now insertEvent had no caller, so those readers
   * reconciled against an always-empty table. A failed write
   * never changes admission, settle, or the response — the
   * disagreement stays visible in reconciliation instead.
   */
  ledgerEvents?: LedgerEventsPort;
  /** PASS 328: lower-only bound for each admission RPC (auth,
   * kill-switch, pool, alert gate, budget reserve, guest
   * quota), 1..ADMISSION_RPC_TIMEOUT_MS. A junk value fails
   * each surface closed on its existing 503. */
  admissionRpcTimeoutMs?: number;
  /**
   * Prepaid admission (src/prepaid.ts, migration 0009). Index
   * always sets the D1-backed port with env caps; omitted only
   * in unit tests of the pool logic. An explicitly null/junk
   * port, a broken/hung store, or a junk decision fails paid
   * closed (503 prepaid_unavailable); empty/frozen prepaid
   * refuses before any reserve, guest quota, or provider work.
   * BYOK/promo never reach this gate.
   */
  prepaid?: PrepaidAdmissionPort | null;
  /**
   * Provider-cap alert caller/source (src/provider-cap-source.ts).
   * Index wires it only with a configured real provider whose id
   * has an alert source (deepseek/fireworks); omitted in unit
   * tests and whenever no real provider is configured, in which
   * case nothing is observed and standing alerts stay untouched.
   * Observed alongside pool alerts with today's live holds as
   * reserved; failure is contained like pool alerts and never
   * changes admission/settle/response — the unacked-critical
   * gate is the fail-closed path.
   */
  providerCap?: ProviderCapPort | null;
  /**
   * Transcript HMAC for the server-owned agent envelope
   * (src/agent/envelope.ts). Index sets it from SESSION_JWT_SECRET
   * (domain-separated); absent = a per-isolate random key, which can
   * only fail verification, never forge. A throwing getter fails
   * the sponsored routes closed.
   */
  transcriptSigner?: TranscriptSigner;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type Mode = "byok" | "promo" | "paid";

interface CompletionRequest {
  sessionId: string;
  mode: Mode;
  tier: "free" | "guest";
  route: string;
  maxCostUsdMicros: number;
  model: string | null;
  promoOptIn: boolean;
  messages: { role: string; content: string }[];
}

/**
 * Legacy completion schema: { session_id, mode, tier?, route?,
 * max_cost_usd_micros?, model?, messages: [{ role, content }] }.
 * handleCompletions uses it ONLY for requests answered with a $0
 * byok_direct confirmation/refusal (mode byok, or a BYOK-tier
 * account's mode paid): those never reach a provider or the pool.
 * Every sponsored (promo/paid) request goes through the server-owned
 * agent envelope instead (parseAgentEnvelope). Returns null for
 * anything malformed; contents are never stored or logged.
 */
export function parseCompletionRequest(value: unknown): CompletionRequest | null {
  try {
    return parseCompletionRequestInner(value);
  } catch {
    return null;
  }
}

function parseCompletionRequestInner(value: unknown): CompletionRequest | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const raw = value as Record<string, unknown>;
  // Strict schema: unknown fields (incl. any api_key a client must
  // never send Busker) refuse the request, never silently ignored.
  const allowed = [
    "session_id", "mode", "tier", "route", "max_cost_usd_micros",
    "model", "promo_opt_in", "messages",
  ];
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) return null;
  }
  // Single-read snapshot: a getter that changes its answer cannot
  // validate one value and ship another.
  const sessionId = raw.session_id;
  const mode = raw.mode;
  const tierValue = raw.tier;
  const routeValue = raw.route;
  const maxCostValue = raw.max_cost_usd_micros;
  const modelValue = raw.model;
  const promoOptInValue = raw.promo_opt_in;
  const messagesValue = raw.messages;
  if (!isSaneProviderId(sessionId, 128)) return null;
  if (mode !== "byok" && mode !== "promo" && mode !== "paid") return null;
  const tier = tierValue === undefined ? "free" : tierValue;
  if (tier !== "free" && tier !== "guest") return null;
  const route = routeValue === undefined ? "default" : routeValue;
  if (!isSaneProviderId(route, 128)) return null;
  const maxCost = maxCostValue === undefined ? 0 : maxCostValue;
  if (
    !Number.isSafeInteger(maxCost) ||
    (maxCost as number) < 0 ||
    (maxCost as number) > 100_000_000
  ) {
    return null;
  }
  if (mode === "paid" && maxCost === 0) return null;
  // PASS 320: promo is $0-only — a promo request naming a paid
  // ceiling is incoherent (the mock already refuses it); the
  // route must not silently ignore the ceiling and run the
  // logging/training-terms model under a paid-shaped request.
  if (mode === "promo" && maxCost !== 0) return null;
  if (promoOptInValue !== undefined && typeof promoOptInValue !== "boolean") {
    return null;
  }
  if (
    !Array.isArray(messagesValue) ||
    messagesValue.length === 0 ||
    messagesValue.length > 256
  ) {
    return null;
  }
  let totalContent = 0;
  const messages: { role: string; content: string }[] = [];
  for (const message of messagesValue) {
    // A proxy/array-like whose iterator yields more than its
    // declared length is refused, not truncated into validity.
    if (messages.length >= 256) return null;
    if (typeof message !== "object" || message === null || Array.isArray(message)) {
      return null;
    }
    const m = message as Record<string, unknown>;
    for (const key of Object.keys(m)) {
      if (key !== "role" && key !== "content") return null;
    }
    const role = m.role;
    const content = m.content;
    if (
      role !== "system" &&
      role !== "user" &&
      role !== "assistant" &&
      role !== "tool"
    ) {
      return null;
    }
    if (typeof content !== "string" || content.length > 200_000) return null;
    // PASS 318: lone surrogates are garbled encoding (the body
    // stream already decodes fatal UTF-8; JSON escapes are the
    // remaining route in). Never ship a prompt whose bytes
    // mutate at the provider / cache-prefix boundary.
    if (hasLoneSurrogate(content)) return null;
    totalContent += content.length;
    if (totalContent > 1_000_000) return null;
    messages.push({ role, content });
  }
  // Tool/streaming/session hardening (nordicnode008@gmail.com
  // report, repo-native): system turns only as a leading block
  // (a mid-conversation system turn is prompt-injection shaped),
  // and a tool result only after an assistant/tool turn (an
  // orphan tool turn has no call to answer).
  for (let i = 0; i < messages.length; i++) {
    const role = messages[i]?.role;
    if (role === "system" && i > 0 && messages[i - 1]?.role !== "system") {
      return null;
    }
    if (role === "tool" &&
        (i === 0 || (messages[i - 1]?.role !== "assistant" &&
          messages[i - 1]?.role !== "tool" &&
          messages[i - 1]?.role !== "user"))) {
      return null;
    }
  }
  // No non-empty user turn = nothing to complete: system/tool/
  // assistant-only or blank requests never reserve or spend.
  if (!messages.some((m) => m.role === "user" && m.content.trim().length > 0)) {
    return null;
  }
  const model = modelValue === undefined ? null : modelValue;
  if (model !== null && !isSaneProviderId(model)) return null;
  // A promo-shaped model on the paid route would reserve pool
  // money for a logging/training-terms model with no badge or
  // opt-in ever shown (Plus included: it shares this parse).
  if (mode === "paid" && model !== null && isPromoShapedModel(model)) {
    return null;
  }
  return {
    sessionId,
    mode,
    tier,
    route,
    maxCostUsdMicros: maxCost as number,
    model,
    promoOptIn: promoOptInValue === true,
    messages,
  };
}

/** The sponsored request as the rest of the pipeline sees it: the
 * model is the server's (null = provider default / promo
 * allowlist head), and the prompt is built from the envelope. */
function requestFromEnvelope(envelope: AgentEnvelope): CompletionRequest {
  return {
    sessionId: envelope.sessionId,
    mode: envelope.mode,
    tier: envelope.tier,
    route: envelope.route,
    maxCostUsdMicros: envelope.maxCostUsdMicros,
    model: envelope.mode === "byok" ? envelope.byokModel : null,
    promoOptIn: envelope.promoOptIn,
    messages: [],
  };
}

/** Observe pool alerts from real budget state only. Unknown state
 * observes null (reconciles nothing); a $0 pool is exhausted
 * regardless of settled/reserved. Observe failure never spends.
 * Both RPCs race the lower of the admission (PASS 328) and
 * post-admission (PASS 331) bounds: this runs on both sides of
 * admission, so either lower-only override must bind it. */
async function observePoolAlerts(
  deps: RouteDeps,
  pool: DailyPaidPool,
  day: string,
): Promise<void> {
  let alertPort: AlertPort | undefined;
  try {
    alertPort = deps.alerts;
  } catch {
    return;
  }
  if (!alertPort) return;
  try {
    const cap = deps.dailyCapUsdMicros ?? 1_000_000;
    const budget = deps.budget;
    const statusFn = budget?.status;
    const status = typeof statusFn === "function"
      ? await boundedAdmission(
          Promise.resolve(statusFn.call(budget)),
          Math.min(
            admissionRpcTimeoutMs(deps),
            postAdmissionRpcTimeoutMs(deps),
          ),
        )
      : null;
    const alerts =
      status && status.day === day
        ? alertsFromPoolStatus({
            daily_pool_micro_usd: pool.poolUsdMicros,
            daily_cap_micro_usd: cap,
            settled_micro_usd: status.spentUsdMicros,
            reserved_micro_usd: Object.values(status.reservations).reduce(
              (a, b) => a + b,
              0,
            ),
          })
        : pool.poolUsdMicros <= 0
          ? alertsFromPoolStatus({
              daily_pool_micro_usd: 0,
              daily_cap_micro_usd: cap,
              settled_micro_usd: 0,
              reserved_micro_usd: 0,
            })
          : null;
    await boundedAdmission(
      Promise.resolve(alertPort.observe("pool_status", alerts)),
      Math.min(
        admissionRpcTimeoutMs(deps),
        postAdmissionRpcTimeoutMs(deps),
      ),
    );
    // Provider-cap caller: same cadence and bound as pool
    // alerts, reserved = today's live holds from the status
    // just read (unknown status = 0 reserved, spent still
    // observed). Absent port (no real provider configured)
    // observes nothing.
    let providerCap: RouteDeps["providerCap"];
    try { providerCap = deps.providerCap; } catch { providerCap = null; }
    if (providerCap && typeof providerCap.observe === "function") {
      const reserved = status && status.day === day
        ? Object.values(status.reservations).reduce((a, b) => a + b, 0)
        : 0;
      await boundedAdmission(
        Promise.resolve(providerCap.observe.call(providerCap, {
          day,
          reservedUsdMicros: reserved,
        })),
        Math.min(
          admissionRpcTimeoutMs(deps),
          postAdmissionRpcTimeoutMs(deps),
        ),
      );
    }
  } catch {
    // Alert observation is not admission authority; the critical
    // gate check below is the fail-closed path.
  }
}


/** Run the over-cap guard; never throws. No guard wired (unit tests
 * of the pool logic only) does nothing; a throwing or junk guard is
 * contained here and latches nothing it cannot reach. */
async function guardOverCap(
  deps: RouteDeps,
  event: {
    requestId: string;
    reservedUsdMicros: number;
    providerReportedUsdMicros: number;
  },
): Promise<void> {
  try {
    const guard = deps.overCapGuard;
    if (!guard) return;
    const handle = guard.onProviderOverCap;
    if (typeof handle !== "function") return;
    await boundedPostAdmission(
      Promise.resolve(handle.call(guard, event)),
      postAdmissionRpcTimeoutMs(deps),
    );
  } catch {
    // The guard latches itself on its own failures; a guard that
    // throws past that is a bug and must not turn into a 500 here.
  }
}

/** Claims from the auth dep are re-validated before they can admit
 * spend: unknown/banned tiers and refresh tokens fail closed, never
 * fall through to the sponsor pool.
 *
 * BYOK is a valid signed-in tier, not a failure: it used to be
 * refused here as "fail closed", which 503'd every logged-in BYOK
 * user on completions AND /v1/usage — locking them out of Busker
 * although BYOK costs Busker nothing (README "Bring your own key",
 * ADR-0007 "BYOK direct from CLI to the user's provider, uncapped by
 * us"). Fail-closed for the pool is kept where it belongs:
 * handleCompletions answers a BYOK-tier paid request with a non-5xx
 * byok_direct (go CLI -> provider directly) before any pool,
 * reservation, guest quota or provider work, and the pool path
 * re-checks that only Free/Guest (or unauthenticated unit-test)
 * requests can ever reach a reserve. */
function validClaims(value: unknown): SessionClaims | null {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return null;
    }
    const c = value as Record<string, unknown>;
    const sub = c.sub;
    const tier = c.tier;
    const typ = c.typ;
    const iat = c.iat;
    const exp = c.exp;
    if (!isSaneProviderId(sub, 128)) return null;
    if (
      tier !== "free" && tier !== "guest" && tier !== "plus" &&
      tier !== "byok"
    ) {
      return null;
    }
    if (typ !== undefined && typ !== "session") return null;
    // Dated claims must be sane and live: junk/expired dates never
    // admit spend. (Undated claims occur only in unit fixtures;
    // the real auth dep always issues iat/exp, PASS 258.)
    if (iat !== undefined || exp !== undefined) {
      const now = Math.floor(Date.now() / 1000);
      if (
        !Number.isSafeInteger(iat) || !Number.isSafeInteger(exp) ||
        (iat as number) < 0 || (exp as number) <= (iat as number) ||
        (exp as number) <= now ||
        // Not yet issued (beyond 60s clock skew) is not a live
        // session, however sane its expiry looks.
        (iat as number) > now + 60 ||
        // Session JWTs live 15 minutes (auth SESSION_TTL_SECONDS);
        // a long-lived "session" claim is not one the auth dep
        // issued, however it arrived here.
        (exp as number) - (iat as number) > 15 * 60 + 60
      ) {
        return null;
      }
    }
    // Snapshot: later reads must not see a getter-flipped tier/sub.
    return {
      sub,
      tier,
      typ: "session",
      iat: Number.isSafeInteger(iat) ? (iat as number) : 0,
      exp: Number.isSafeInteger(exp) ? (exp as number) : 0,
    };
  } catch {
    return null;
  }
}

/** Header names a client might use to carry a provider API key.
 * Busker never accepts, proxies or stores a BYOK key: the key goes
 * CLI -> provider directly (README "Bring your own key"). */
const PROVIDER_KEY_HEADERS = [
  "x-api-key", "api-key", "x-goog-api-key", "openai-api-key",
  "anthropic-api-key", "x-anthropic-api-key", "x-openai-api-key",
  "x-provider-api-key", "x-byok-key", "x-busker-byok-key",
  "deepseek-api-key", "openrouter-api-key",
];
/** Bearer values shaped like provider keys (OpenAI/OpenRouter/
 * DeepSeek sk-, Anthropic sk-ant-, Google AIza). Busker session
 * JWTs never start like this. */
const PROVIDER_KEY_SHAPE = /^(?:sk-|sk_|AIza)/;
/** Top-level body fields that would carry a key. The strict schema
 * already refuses unknown fields; this names the refusal. */
const PROVIDER_KEY_FIELD =
  /^(?:api[_-]?key|apikey|key|secret|token|access[_-]?token|authorization|byok(?:[_-]?key)?|provider[_-]?(?:api[_-]?)?key|[a-z]+[_-]api[_-]key)$/i;

const BYOK_KEY_REFUSAL = {
  error: "byok_key_not_accepted",
  message:
    "Busker never accepts your provider API key. BYOK requests go straight from the CLI to your provider; nothing was stored or forwarded.",
  fallback: ["byok"],
};

/** True when the request carries something that looks like a
 * provider key in a header. Never echoes or logs the value. */
function carriesProviderKeyHeader(request: Request): boolean {
  try {
    for (const name of PROVIDER_KEY_HEADERS) {
      if (request.headers.get(name) !== null) return true;
    }
    const auth = request.headers.get("authorization");
    if (auth !== null) {
      const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
      if (m && PROVIDER_KEY_SHAPE.test(m[1] as string)) return true;
    }
    return false;
  } catch {
    // Unreadable headers: refuse rather than risk accepting a key.
    return true;
  }
}

function bodyCarriesProviderKey(value: unknown): boolean {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return false;
    }
    return Object.keys(value).some((k) => PROVIDER_KEY_FIELD.test(k));
  } catch {
    return true;
  }
}

async function authenticateSafe(
  request: Request,
  deps: RouteDeps,
): Promise<SessionClaims | Response | null> {
  let authenticate: RouteDeps["authenticate"];
  try {
    authenticate = deps.authenticate;
  } catch {
    return json({ error: "auth_unavailable", fallback: ["byok"] }, 503);
  }
  if (!authenticate) return null;
  if (typeof authenticate !== "function") {
    return json({ error: "auth_unavailable", fallback: ["byok"] }, 503);
  }
  let auth: unknown;
  try {
    auth = await boundedAdmission(
      Promise.resolve(authenticate(request)),
      admissionRpcTimeoutMs(deps),
    );
  } catch {
    return json({ error: "auth_unavailable", fallback: ["byok"] }, 503);
  }
  if (auth instanceof Response) return auth;
  const claims = validClaims(auth);
  if (!claims) return json({ error: "auth_unavailable", fallback: ["byok"] }, 503);
  return claims;
}

function isValidDay(day: unknown): day is string {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}

/** Pool figures are re-validated before reserve/echo: junk money
 * (NaN/negative/fractional) or junk providers fail closed. */
function validPool(value: unknown): DailyPaidPool | null {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return null;
    }
    const pool = value as Record<string, unknown>;
    const day = pool.day;
    const poolUsdMicros = pool.poolUsdMicros;
    const yesterday = pool.yesterdayRevenueUsdMicros;
    const credits = pool.creditsAllottedUsdMicros;
    const infra = pool.fixedInfraUsdMicros;
    const providers = pool.providers;
    if (day !== "" && !isValidDay(day)) return null;
    // Above the $1/day hard cap (runtime-config) a pool record
    // is garbled, never a bigger budget: refuse, do not clamp.
    if (
      !Number.isSafeInteger(poolUsdMicros) ||
      (poolUsdMicros as number) < 0 ||
      (poolUsdMicros as number) > 1_000_000
    ) {
      return null;
    }
    for (const n of [yesterday, credits, infra]) {
      if (
        n !== null &&
        (!Number.isSafeInteger(n) || (n as number) < 0 ||
          (n as number) > 1_000_000_000)
      ) {
        return null;
      }
    }
    if (!Array.isArray(providers) || providers.length > 64) return null;
    // Snapshot once: entry getters cannot flip after validation.
    const providerList = [...providers];
    if (
      providerList.length > 64 ||
      providerList.some((provider) => !isSaneProviderId(provider, 128)) ||
      new Set(providerList).size !== providerList.length
    ) {
      return null;
    }
    // Empty day is EMPTY_POOL (src/pool.ts): $0, no figures, no
    // providers. A dateless record carrying money is garbled,
    // never today's pool by adoption.
    if (
      day === "" &&
      (poolUsdMicros !== 0 ||
        [yesterday, credits, infra].some((n) => n !== null && n !== 0) ||
        providerList.length !== 0)
    ) {
      return null;
    }
    return {
      day: day as string,
      poolUsdMicros: poolUsdMicros as number,
      yesterdayRevenueUsdMicros: yesterday as number | null,
      creditsAllottedUsdMicros: credits as number | null,
      fixedInfraUsdMicros: infra as number | null,
      providers: providerList as string[],
    };
  } catch {
    return null;
  }
}

async function loadPoolSafe(deps: RouteDeps): Promise<DailyPaidPool | null> {
  try {
    const loadPool = deps.loadPool;
    if (typeof loadPool !== "function") return null;
    return validPool(await boundedAdmission(
      Promise.resolve(loadPool.call(deps)),
      admissionRpcTimeoutMs(deps),
    ));
  } catch {
    return null;
  }
}

/** Pool must be for today: a stale/future record never funds spend.
 * Empty day (EMPTY_POOL) adopts today at $0. */
function poolDay(pool: DailyPaidPool, deps: RouteDeps): string | null {
  const today = todaySafe(deps);
  if (!today) return null;
  return pool.day === "" || pool.day === today ? today : null;
}

/** The runtime daily cap (KV global_daily_cap_micro_usd, wired
 * from runtime-config) binds spend, not just display: the
 * effective pool is min(pool, cap). Absent cap = $1 hard cap
 * (unit tests); a present junk cap (NaN/negative/fractional/
 * above hard cap/throwing getter) is garbled config and fails
 * closed, never ignored into a bigger pool. */
function effectivePool(
  deps: RouteDeps,
  pool: DailyPaidPool,
): DailyPaidPool | null {
  let cap: unknown;
  try {
    cap = deps.dailyCapUsdMicros;
  } catch {
    return null;
  }
  if (cap === undefined) return pool;
  if (
    !Number.isSafeInteger(cap) ||
    (cap as number) < 0 ||
    (cap as number) > 1_000_000
  ) {
    return null;
  }
  return pool.poolUsdMicros <= (cap as number)
    ? pool
    : { ...pool, poolUsdMicros: cap as number };
}

type PrepaidGate =
  | { kind: "absent" }
  | { kind: "unavailable" }
  | { kind: "decision"; decision: PrepaidDecision };

const PREPAID_REFUSAL_REASONS: ReadonlySet<string> = new Set([
  "prepaid_frozen",
  "prepaid_caps_invalid",
  "pool_empty",
  "prepaid_empty",
]);

/** Prepaid admission, bounded like every admission RPC and
 * re-validated single-read: a junk decision (NaN/fractional/
 * above-pool ceiling, unknown reason, flipping getters) is
 * unavailable, never an admission. Absent dep = unit tests of
 * the pool logic only; index always wires the D1 port. */
async function prepaidGate(
  deps: RouteDeps,
  poolUsdMicros: number,
  requestedUsdMicros: number,
): Promise<PrepaidGate> {
  let port: RouteDeps["prepaid"];
  try {
    port = deps.prepaid;
  } catch {
    return { kind: "unavailable" };
  }
  if (port === undefined) return { kind: "absent" };
  try {
    if (typeof port !== "object" || port === null) {
      return { kind: "unavailable" };
    }
    const authorize: unknown = port.authorize;
    if (typeof authorize !== "function") return { kind: "unavailable" };
    const raw: unknown = await boundedAdmission(
      Promise.resolve(
        (authorize as PrepaidAdmissionPort["authorize"]).call(port, {
          poolUsdMicros,
          requestedUsdMicros,
        }),
      ),
      admissionRpcTimeoutMs(deps),
    );
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return { kind: "unavailable" };
    }
    const d = raw as Record<string, unknown>;
    const allowed = d.allowed;
    const maxUsdMicros = d.maxUsdMicros;
    const reason = d.reason;
    const ceiling = Math.min(poolUsdMicros, requestedUsdMicros, 1_000_000);
    if (allowed === true) {
      return Number.isSafeInteger(maxUsdMicros) &&
          (maxUsdMicros as number) >= 1 &&
          (maxUsdMicros as number) <= ceiling
        ? {
            kind: "decision",
            decision: { allowed: true, maxUsdMicros: maxUsdMicros as number },
          }
        : { kind: "unavailable" };
    }
    if (
      allowed === false &&
      maxUsdMicros === 0 &&
      typeof reason === "string" &&
      PREPAID_REFUSAL_REASONS.has(reason)
    ) {
      return {
        kind: "decision",
        decision: {
          allowed: false,
          reason: reason as Extract<
            PrepaidDecision,
            { allowed: false }
          >["reason"],
          maxUsdMicros: 0,
        },
      };
    }
    return { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}

/** Prepaid refusal response: empty is a 402 funding refusal,
 * frozen/invalid caps are operator-side 503s. Never a bare hard
 * stop — promo/BYOK fallback is always named. No prepaid balance
 * figure is echoed. */
function prepaidRefusal(
  decision: Extract<PrepaidDecision, { allowed: false }>,
  fallback: string[],
): Response {
  const empty =
    decision.reason === "prepaid_empty" || decision.reason === "pool_empty";
  return json(
    {
      error: empty ? "prepaid_empty" : decision.reason,
      message: empty
        ? "Paid models are paused: no prepaid provider balance is available. Promo and BYOK still work."
        : "Paid models are paused by the operator; promo and BYOK still work.",
      daily_paid_pool_usd_micros: 0,
      fallback,
    },
    empty ? 402 : 503,
  );
}

function prepaidUnavailable(fallback: string[]): Response {
  return json(
    {
      error: "prepaid_unavailable",
      message:
        "Paid models are paused; promo and BYOK still work.",
      daily_paid_pool_usd_micros: 0,
      fallback,
    },
    503,
  );
}

function todaySafe(deps: RouteDeps): string | null {
  try {
    const today = deps.today;
    if (typeof today !== "function") return null;
    const day = today.call(deps);
    return isValidDay(day) ? day : null;
  } catch {
    return null;
  }
}

/** A reserve decision is re-validated: allowed without a sane
 * reservation id is not an admission (no hold = unreserved spend). */
function validReserveDecision(
  value: unknown,
  expectedReservationId: string,
): ReserveDecision | null {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return null;
    }
    const d = value as Record<string, unknown>;
    // Single-read snapshot: getters cannot flip allowed/id/reason.
    const allowed = d.allowed;
    const reservationId = d.reservationId;
    const reasonValue = d.reason;
    const messageValue = d.message;
    if (allowed === true) {
      return reservationId === expectedReservationId
        ? { allowed: true, reservationId }
        : null;
    }
    if (allowed === false) {
      const reason =
        reasonValue === "paid_pool_empty" ||
        reasonValue === "paid_pool_exhausted"
          ? reasonValue
          : "paid_pool_exhausted";
      const message =
        typeof messageValue === "string" &&
        messageValue.length >= 1 &&
        messageValue.length <= 512 &&
        !hasUnsafeControls(messageValue)
          ? messageValue
          : POOL_FALLBACK_MESSAGE;
      return { allowed: false, reason, message };
    }
    return null;
  } catch {
    return null;
  }
}

/** The provider's own default model, when it declares a sane
 * non-promo one: the paid route requests exactly that model and
 * refuses a result for any other. Unknown = null (as before). */
function providerModelOf(provider: ProviderPort | null): string | null {
  try {
    const model: unknown = provider?.model;
    return isSaneProviderId(model) && !isPromoShapedModel(model)
      ? model : null;
  } catch {
    return null;
  }
}

/** Snapshot provider.complete once, bound to its provider. */
function providerComplete(
  provider: ProviderPort | null,
): ProviderPort["complete"] | null {
  try {
    if (!provider) return null;
    const complete: unknown = provider.complete;
    return typeof complete === "function"
      ? (complete as ProviderPort["complete"]).bind(provider) : null;
  } catch {
    return null;
  }
}

const COMPLETIONS_BODY_MAX_BYTES = 8 * 1024 * 1024;

/** Read + parse the completions body under a hard byte cap on the
 * actual stream, not just the declared length: a chunked or
 * length-less body is cut off at the cap, never buffered whole
 * into JSON parsing. */
async function readCompletionsJson(
  request: Request,
): Promise<
  | { ok: true; value: unknown }
  | { ok: false; tooLarge: boolean }
> {
  try {
    const stream = request.body;
    if (stream && typeof stream.getReader === "function") {
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        // A chunk that is not bytes has no trustworthy length:
        // byteLength undefined would NaN the cap total and
        // bypass the byte limit entirely.
        if (!(value instanceof Uint8Array)) {
          try { await reader.cancel(); } catch { /* refusal stands */ }
          return { ok: false, tooLarge: false };
        }
        // Chunk-count cap too: millions of 1-byte chunks stay
        // under the byte cap while burning memory/CPU per chunk.
        if (chunks.length >= 65_536) {
          try {
            await reader.cancel();
          } catch {
            // Already over the cap; refusal stands either way.
          }
          return { ok: false, tooLarge: true };
        }
        total += value.byteLength;
        if (total > COMPLETIONS_BODY_MAX_BYTES) {
          try {
            await reader.cancel();
          } catch {
            // Already over the cap; refusal stands either way.
          }
          return { ok: false, tooLarge: true };
        }
        chunks.push(value);
      }
      try { reader.releaseLock(); } catch { /* already released */ }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return {
        ok: true,
        value: JSON.parse(
          new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
        ),
      };
    }
    const text = await request.text();
    if (new TextEncoder().encode(text).length > COMPLETIONS_BODY_MAX_BYTES) {
      return { ok: false, tooLarge: true };
    }
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, tooLarge: false };
  }
}

export async function handleCompletions(
  request: Request,
  deps: RouteDeps,
): Promise<Response> {
  // A provider key must never reach Busker. Refused before auth,
  // body read, pool or provider work; the value is never echoed.
  if (carriesProviderKeyHeader(request)) {
    return json(BYOK_KEY_REFUSAL, 400);
  }
  const auth = await authenticateSafe(request, deps);
  if (auth instanceof Response) return auth;
  const claims: SessionClaims | null = auth;
  // Declared body over the cap is refused before parsing: the
  // schema admits at most 1M chars of content, so 8 MiB of JSON
  // is already garbled/abusive, never a bigger prompt to admit.
  try {
    const declared = request.headers.get("content-length");
    if (declared !== null) {
      // A declared length that is not a plain non-negative
      // integer is garbled framing, never ignored into an
      // unbounded read.
      if (!/^\d+$/.test(declared.trim())) {
        return json({ error: "invalid_request" }, 400);
      }
      if (Number(declared) > COMPLETIONS_BODY_MAX_BYTES) {
        return json({ error: "request_too_large" }, 413);
      }
    }
  } catch {
    return json({ error: "invalid_request" }, 400);
  }
  const read = await readCompletionsJson(request);
  if (!read.ok) {
    return read.tooLarge
      ? json({ error: "request_too_large" }, 413)
      : json(
          { error: "invalid_request", detail: "body must be JSON" },
          400,
        );
  }
  const body: unknown = read.value;
  if (bodyCarriesProviderKey(body)) {
    return json(BYOK_KEY_REFUSAL, 400);
  }
  // Which schema applies is decided by what the request can cost:
  // $0 byok_direct answers (mode byok, or a BYOK-tier account's
  // mode paid, refused 409 below) keep the legacy shape; anything
  // that could reach a sponsor-funded provider must be a
  // server-owned agent envelope.
  let rawMode: unknown;
  try {
    rawMode = typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>).mode
      : undefined;
  } catch {
    rawMode = undefined;
  }
  const byokShaped =
    rawMode === "byok" || (claims?.tier === "byok" && rawMode === "paid");
  let parsed: CompletionRequest | null = null;
  let envelope: AgentEnvelope | null = null;
  // Transcript MACs are bound to the authenticated subject.
  const transcriptOwner = typeof claims?.sub === "string" ? claims.sub : "";
  if (byokShaped) {
    parsed = parseCompletionRequest(body);
    if (!parsed) {
      // A current CLI sends its usual envelope here too; it is only
      // read for session/mode, never verified or dispatched.
      const agentParse = parseAgentEnvelope(body, { allowByok: true });
      if (agentParse.ok) parsed = requestFromEnvelope(agentParse.envelope);
    }
    if (!parsed || (parsed.mode !== "byok" && parsed.mode !== "paid")) {
      return json(
        {
          error: "invalid_request",
          detail:
            "expected {session_id, mode: byok, model?}; sponsored modes take a Busker agent envelope",
        },
        400,
      );
    }
  } else {
    const agentParse = parseAgentEnvelope(body);
    if (!agentParse.ok) {
      return json(
        {
          error: "agent_envelope_rejected",
          reason: agentParse.rejection.reason,
          message: agentParse.rejection.message,
          agent: AGENT_MANIFEST_ID,
        },
        400,
      );
    }
    let signer: TranscriptSigner;
    try {
      const injected = deps.transcriptSigner;
      signer = injected ?? ephemeralTranscriptSigner();
      if (typeof signer?.sign !== "function" || typeof signer?.verify !== "function") {
        throw new Error("junk signer");
      }
    } catch {
      return json({ error: "agent_state_unavailable", fallback: ["byok"] }, 503);
    }
    if (!(await verifyTranscript(agentParse.envelope, transcriptOwner, signer))) {
      return json(
        {
          error: "agent_envelope_rejected",
          reason: "history_unverified",
          message: REJECTION_MESSAGES.history_unverified,
          agent: AGENT_MANIFEST_ID,
        },
        400,
      );
    }
    envelope = agentParse.envelope;
    parsed = requestFromEnvelope(envelope);
  }
  // Signs the transcript after a provider answer; same signer
  // snapshot rule (absent = ephemeral, throwing = unavailable).
  const completeTurn = async (
    result: NonNullable<ReturnType<typeof validateProviderResult>>,
  ): Promise<TurnOutcome> => {
    if (!envelope) return { ok: false, error: "agent_state_unavailable" };
    let signer: TranscriptSigner;
    try {
      signer = deps.transcriptSigner ?? ephemeralTranscriptSigner();
    } catch {
      return { ok: false, error: "agent_state_unavailable" };
    }
    try {
      return await finishTurn(envelope, result, transcriptOwner, signer);
    } catch {
      return { ok: false, error: "agent_state_unavailable" };
    }
  };
  const agentFields = (turn: Extract<TurnOutcome, { ok: true }>) => ({
    agent: AGENT_MANIFEST_ID,
    completion: turn.assistant.tool_calls.length > 0
      ? {
          role: "assistant" as const,
          content: turn.assistant.content,
          tool_calls: turn.assistant.tool_calls,
        }
      : { role: "assistant" as const, content: turn.assistant.content },
    // Compaction replaces the signed transcript with a summary
    // epoch; it never appends, so the two shapes stay distinct
    // and an old client cannot append a summary onto full history.
    ...(turn.compaction && turn.historyReplace
      ? {
          history_replace: turn.historyReplace,
          compaction: turn.compaction,
        }
      : { history_append: turn.historyAppend }),
    history_mac: turn.historyMac,
  });

  // JWT tier is authoritative; a client-claimed tier in the body is
  // ignored. Plus bypasses the sponsor pool (plan 9.5) but never the
  // kill-switch; guest/free reserve against it below.
  const effectiveTier =
    claims && (claims.tier === "free" || claims.tier === "guest")
      ? claims.tier
      : parsed.tier;

  let killPaused: boolean;
  let killHas: (route: string) => unknown;
  try {
    const loadKillSwitch = deps.loadKillSwitch;
    if (typeof loadKillSwitch !== "function") throw new Error("junk dep");
    const killSwitch: KillSwitchConfig = await boundedAdmission(
      Promise.resolve(loadKillSwitch.call(deps)),
      admissionRpcTimeoutMs(deps),
    );
    const paused: unknown = killSwitch?.paused;
    const disabledRoutes: unknown = killSwitch?.disabledRoutes;
    const has: unknown = disabledRoutes
      ? (disabledRoutes as ReadonlySet<string>).has : undefined;
    if (
      typeof paused !== "boolean" || !disabledRoutes ||
      typeof has !== "function"
    ) {
      throw new Error("junk kill-switch");
    }
    killPaused = paused;
    // Snapshot has() once, bound: a flipping getter cannot swap it.
    killHas = (has as (route: string) => unknown).bind(disabledRoutes);
  } catch {
    return json(
      {
        error: "kill_switch_unavailable",
        message: "Busker is paused by the operator kill-switch. Try again later.",
      },
      503,
    );
  }
  // ADR-0004 amendment (2026-12-23): BYOK costs Busker $0, so a
  // pause does not stop a signed-in BYOK-tier account's byok_direct
  // answers. Only those two $0 branches below are exempt; promo and
  // every pool path stay paused for every tier (re-checked below).
  const byokPauseExempt =
    claims?.tier === "byok" &&
    (parsed.mode === "byok" || parsed.mode === "paid");
  if (killPaused && !byokPauseExempt) {
    return json(
      {
        error: "kill_switch_paused",
        message: "Busker is paused by the operator kill-switch. Try again later.",
      },
      503,
    );
  }
  const isRouteDisabled = (route: string): boolean => {
    try {
      return killHas(route) !== false;
    } catch {
      return true;
    }
  };
  const routeDisabled = isRouteDisabled(parsed.route);
  if (routeDisabled) {
    return json({ error: "route_disabled", route: parsed.route }, 503);
  }

  if (parsed.mode === "byok") {
    // BYOK bypasses the pool entirely and never sends the user's key
    // to Busker: the CLI talks to their provider directly. BIZ
    // wiring (nordicnode0010@gmail.com): a named model must be
    // provider-qualified on the BYOK allowlist and never
    // promo-shaped — logging/training terms belong to the badged,
    // opted-in promo route, not to a silent direct confirmation.
    const wiring = byokWiring(parsed.model);
    if (!wiring.direct_allowed) {
      return json(
        {
          error: "byok_route_not_allowed",
          session_id: parsed.sessionId,
          violations: wiring.violations,
          message:
            "That model is not a BYOK route Busker confirms: use an allowlisted provider with your own key, or the badged promo route for $0 promo models.",
          fallback: ["promo", "byok"],
        },
        403,
      );
    }
    return json({
      status: "byok_direct",
      session_id: parsed.sessionId,
      byok: wiring,
      message:
        "BYOK requests go straight from the CLI to your provider; Busker does not proxy them or see your key.",
    });
  }
  if (claims?.tier === "byok" && parsed.mode === "paid") {
    // A BYOK account is never funded by the sponsor pool and Busker
    // never proxies its traffic. Not an outage (no 5xx): tell the
    // CLI to go direct with the user's own key. Answered before any
    // route pin, pool read, reservation, guest quota or provider.
    return json(
      {
        error: "byok_direct",
        status: "byok_direct",
        tier: "byok",
        session_id: parsed.sessionId,
        message:
          "Your account uses your own key (BYOK): requests go straight from the CLI to your provider, with no cap from Busker. Busker does not proxy them, never sees your key, and never spends the sponsor pool on them.",
        fallback: ["byok"],
      },
      409,
    );
  }
  // Nothing past this point may run on a client-written prompt:
  // only a verified server-owned agent envelope reaches a provider.
  if (!envelope) {
    return json(
      {
        error: "agent_envelope_rejected",
        reason: "invalid_envelope",
        message: REJECTION_MESSAGES.invalid_envelope,
        agent: AGENT_MANIFEST_ID,
      },
      400,
    );
  }
  const agentEnvelope: AgentEnvelope = envelope;
  // Belt and braces: nothing past this point (route pins, promo,
  // pool, reservation, guest quota, provider) runs while paused,
  // whatever the tier.
  if (killPaused) {
    return json(
      {
        error: "kill_switch_paused",
        message: "Busker is paused by the operator kill-switch. Try again later.",
      },
      503,
    );
  }

  // Pins are bound to the authenticated subject: session_id is
  // client-chosen, so an unbound pin lets one user pin another
  // user's session to a route / pollute its cache stats.
  const pinOwner = claims?.sub;
  let pinnedRoute = parsed.route;
  try {
    const pins = deps.routePins ?? new SessionRoutePins();
    const pinned = pins.pin(parsed.sessionId, parsed.route, pinOwner);
    if (isSaneProviderId(pinned, 128)) pinnedRoute = pinned;
  } catch {
    pinnedRoute = parsed.route;
  }
  let sessionTracker: RouteDeps["sessionTracker"];
  try { sessionTracker = deps.sessionTracker; } catch { sessionTracker = undefined; }
  if (sessionTracker) {
    try {
      const pinned = sessionTracker.pin({
        session_id: parsed.sessionId,
        route: pinnedRoute,
        now: Date.now(),
        ...(pinOwner !== undefined ? { owner: pinOwner } : {}),
      });
      if (pinned?.ok && isSaneProviderId(pinned.pin?.route, 128)) {
        pinnedRoute = pinned.pin.route;
      }
    } catch {
      // Pin failure never admits or blocks spend by itself.
    }
  }
  // A route pinned earlier in the session may have been disabled
  // since: the pin never overrides the operator switch.
  if (pinnedRoute !== parsed.route && isRouteDisabled(pinnedRoute)) {
    return json({ error: "route_disabled", route: pinnedRoute }, 503);
  }
  const recordCacheTurn = async (inputTokens: number, cachedTokens: number) => {
    let alertsDep: RouteDeps["alerts"];
    try { alertsDep = deps.alerts; } catch { return; }
    if (!sessionTracker || !alertsDep) return;
    try {
      // Label the turn with the signed transcript's compaction
      // epoch (docs/CACHING.md rule 4): an ordinary turn after
      // compaction carries the new epoch, the compaction turn
      // itself the old epoch it ran against. The epoch comes
      // from the MAC-verified history, never a client field.
      const rec = sessionTracker.recordUsage(
        parsed.sessionId, inputTokens, cachedTokens, pinOwner, Date.now(),
        {
          compactionEpoch: transcriptCompactionEpoch(agentEnvelope.history),
          compactionTurn: agentEnvelope.kind === "compact",
        },
      );
      if (rec.ok) {
        await observeCacheAlerts({
          alerts: alertsDep,
          stats: rec.stats,
          route: pinnedRoute,
          observeTimeoutMs: deps.postAdmissionRpcTimeoutMs,
        });
        // Cross-session aggregate for this pinned route: the
        // route's sustained hit rate across every live session
        // is the alert metric (docs/CACHING.md), and only this
        // aggregate proof resolves the route's alert — one
        // healthy session never clears another's low rate, and
        // an ineligible aggregate (< CACHE_ALERT_MIN_TURNS
        // turns across sessions) proves nothing either way.
        const aggregate = sessionTracker.aggregateStats(
          pinnedRoute, Date.now(),
        );
        if (aggregate && aggregate.turns >= CACHE_ALERT_MIN_TURNS &&
            aggregate.input_tokens > 0) {
          await observeCacheAlerts({
            alerts: alertsDep,
            stats: aggregate,
            aggregate: true,
            route: pinnedRoute,
            observeTimeoutMs: deps.postAdmissionRpcTimeoutMs,
          });
        }
      }
    } catch {
      // Cache alert verdict never changes admission/settle.
    }
  };

  // Cache-metrics aggregation wiring: record the settled/
  // completed run in usage_ledger, the table transparency
  // aggregates by route. No authenticated subject = no row
  // (never invent a user); BYOK never reaches here (direct,
  // Busker sees no usage). Write failure is contained: the
  // completion is already settled, and refusing it would invite
  // a retry that spends twice. Idempotent ids (reservation id
  // on paid) make the writer's retry safe.
  const recordUsageLedger = async (
    id: string,
    result: {
      model: string; inputTokens: number;
      cachedTokens: number; outputTokens: number;
    } | null,
    costUsdMicros: number,
  ): Promise<void> => {
    let ledger: RouteDeps["usageLedger"];
    try { ledger = deps.usageLedger; } catch { return; }
    if (!ledger || !claims?.sub) return;
    try {
      const record = ledger.record;
      if (typeof record !== "function") return;
      await boundedPostAdmission(
        Promise.resolve(record.call(ledger, {
          id,
          userId: claims.sub,
          ts: new Date().toISOString(),
          route: pinnedRoute,
          model: result?.model ?? parsed.model ?? "unknown",
          inputTokens: result?.inputTokens ?? 0,
          cachedTokens: result?.cachedTokens ?? 0,
          outputTokens: result?.outputTokens ?? 0,
          costUsdMicros,
        })),
        postAdmissionRpcTimeoutMs(deps),
      );
    } catch {
      // Metrics write never changes admission/settle/response.
    }
  };
  // Audit ledger_events: contained like usage_ledger. No
  // authenticated subject is required — events carry no user id
  // (global scope, ids/amounts/model only, never prompts).
  const recordLedgerEvent = async (
    event: LedgerEvent | null,
  ): Promise<void> => {
    if (!event) return;
    let port: RouteDeps["ledgerEvents"];
    try { port = deps.ledgerEvents; } catch { return; }
    if (!port) return;
    try {
      const record = port.record;
      if (typeof record !== "function") return;
      // Bounded like usage_ledger (PASS 331): a hung audit write
      // must not wedge admission or the settled response.
      await boundedPostAdmission(
        Promise.resolve(record.call(port, event)),
        postAdmissionRpcTimeoutMs(deps),
      );
    } catch {
      // Audit write never changes admission/settle/response.
    }
  };
  const newUsageId = (): string => {
    try {
      const newId = deps.newReservationId;
      if (typeof newId !== "function") return "";
      const id: unknown = newId.call(deps);
      return typeof id === "string" ? id : "";
    } catch {
      return "";
    }
  };

  if (parsed.mode === "promo") {
    // The promo_models kill surface binds server-side: an
    // operator disabling that route name in the live switch
    // stops promo here whatever route name the client sent
    // (the generic check above only sees the client's name).
    if (isRouteDisabled(PROMO_KILL_SURFACE)) {
      return json(
        {
          error: "route_disabled",
          route: PROMO_KILL_SURFACE,
          mode: "promo",
          fallback: ["byok"],
        },
        503,
      );
    }
    let promoModels: string[] = [];
    let promoBadge = "";
    let promoProvider: ProviderPort | null = null;
    try {
      const promo = deps.promo;
      // Single-read snapshot: models/badge getters cannot flip
      // between the typeof check and the value actually used.
      const modelsRaw: unknown = promo?.models;
      const badgeRaw: unknown = promo?.badge;
      if (Array.isArray(modelsRaw) && modelsRaw.length <= 64) {
        promoModels = [...modelsRaw];
      }
      if (typeof badgeRaw === "string") promoBadge = badgeRaw;
      promoProvider = deps.provider ?? null;
    } catch {
      promoModels = [];
      promoBadge = "";
      promoProvider = null;
    }
    const promo = { models: promoModels, badge: promoBadge };
    const promoComplete = providerComplete(promoProvider);
    // BIZ wiring (nordicnode0010@gmail.com): one decision for
    // configured/offerable/terms, same status codes as before.
    const wiring = promoWiring(promo, parsed.model, parsed.promoOptIn);
    if (!wiring.configured || !promoComplete) {
      return json(
        {
          error: "provider_not_configured",
          mode: "promo",
          message: "No $0 promo route is configured yet.",
          fallback: ["byok"],
        },
        501,
      );
    }
    if (!parsed.promoOptIn) {
      return json(
        {
          error: "promo_opt_in_required",
          mode: "promo",
          badge: promo.badge,
          promo_terms: wiring,
          message: "Promo models need explicit opt-in: " + promo.badge,
          fallback: ["byok"],
        },
        403,
      );
    }
    const model = parsed.model ?? promo.models[0] as string;
    if (!isPromoModel(promo, model)) {
      return json(
        {
          error: "promo_model_not_allowed",
          model,
          violations: promoWiring(promo, model, true).violations,
          fallback: ["byok"],
        },
        403,
      );
    }
    let result;
    try {
      result = validateProviderResult(
        await promoComplete({
          sessionId: parsed.sessionId,
          route: pinnedRoute,
          mode: "promo",
          model,
          messages: providerMessages(agentEnvelope),
          tools: AGENT_PROVIDER_TOOLS,
          maxCostUsdMicros: 0,
        }),
      );
    } catch {
      return json({ error: "provider_error", fallback: ["byok"] }, 502);
    }
    if (!result || result.model !== model) {
      return json({ error: "provider_error", fallback: ["byok"] }, 502);
    }
    if (result.costUsdMicros !== 0) {
      // A promo route that reports cost is a bug/config error: refuse
      // rather than spend outside the pool.
      return json({ error: "promo_cost_nonzero", fallback: ["byok"] }, 502);
    }
    const promoTurn = await completeTurn(result);
    if (!promoTurn.ok) {
      return json({ error: promoTurn.error, fallback: ["byok"] }, 502);
    }
    await recordCacheTurn(result.inputTokens, result.cachedTokens);
    const promoRequestId = newUsageId();
    const promoDay = todaySafe(deps) ?? "";
    const promoTs = new Date().toISOString();
    await recordLedgerEvent(buildReserveEvent({
      requestId: promoRequestId, ceilingUsdMicros: 0,
      funding: "promo", day: promoDay, model: result.model, ts: promoTs,
    }));
    await recordLedgerEvent(buildSettleEvent({
      requestId: promoRequestId, ceilingUsdMicros: 0,
      actualUsdMicros: 0, costSource: "provider_reported",
      funding: "promo", day: promoDay, model: result.model, ts: promoTs,
    }));
    await recordUsageLedger(promoRequestId, result, 0);
    return json({
      status: "ok",
      mode: "promo",
      session_id: parsed.sessionId,
      route: pinnedRoute,
      model: result.model,
      provider: result.provider,
      badge: promo.badge,
      promo_terms: promoWiring(promo, model, true),
      cost_usd_micros: 0,
      usage: {
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
        cached_tokens: result.cachedTokens,
      },
      ...agentFields(promoTurn),
    });
  }

  // Paid pause (ADR-0009 amendment, over-cap): every paid provider
  // route, any tier, Plus included. BYOK and promo returned above,
  // so they never reach this. Two sources, either one closes paid:
  // the KV paid_enabled flag (durable, all isolates) and the
  // over-cap guard's in-isolate latch (a pause/alert write failed).
  let paidFlag: unknown;
  try {
    paidFlag = deps.paidEnabled;
  } catch {
    paidFlag = false;
  }
  if (paidFlag !== undefined && paidFlag !== true) {
    return json(
      {
        error: "paid_paused",
        message: "Paid models are paused by the operator; promo and BYOK still work.",
        fallback: ["promo", "byok"],
      },
      503,
    );
  }
  let overCapLatched = false;
  try {
    const guard = deps.overCapGuard;
    if (guard) {
      const blocked = guard.paidBlocked;
      if (typeof blocked !== "function") throw new Error("junk guard");
      overCapLatched = blocked.call(guard) !== false;
    }
  } catch {
    overCapLatched = true;
  }
  if (overCapLatched) {
    return json(
      {
        error: "paid_paused_over_cap",
        message: "Paid models are paused after a provider overspend; promo and BYOK still work.",
        fallback: ["promo", "byok"],
      },
      503,
    );
  }

  if (claims?.tier === "plus") {
    // Plus pays its own way and never draws the sponsor pool.
    let plusProvider: ProviderPort | null = null;
    try {
      plusProvider = deps.provider ?? null;
    } catch {
      plusProvider = null;
    }
    const plusComplete = providerComplete(plusProvider);
    const plusModel = providerModelOf(plusProvider);
    if (!plusComplete) {
      return json(
        {
          error: "provider_not_configured",
          mode: "paid",
          tier: "plus",
          message: "No paid provider route is configured yet. Nothing was spent.",
          fallback: ["byok"],
        },
        501,
      );
    }
    // Plus never draws the sponsor pool, but its dispatch still
    // draws Busker's provider prepaid balance: bound the worst
    // case (max cost) by usable prepaid + caps before dispatch.
    const plusPrepaid = await prepaidGate(
      deps,
      1_000_000,
      parsed.maxCostUsdMicros,
    );
    if (plusPrepaid.kind === "unavailable") {
      return prepaidUnavailable(["byok"]);
    }
    if (plusPrepaid.kind === "decision") {
      if (!plusPrepaid.decision.allowed) {
        return prepaidRefusal(plusPrepaid.decision, ["byok"]);
      }
      if (plusPrepaid.decision.maxUsdMicros < parsed.maxCostUsdMicros) {
        return json(
          {
            error: "prepaid_insufficient",
            message:
              "Paid models are paused: the prepaid provider balance does not cover this request. BYOK still works.",
            daily_paid_pool_usd_micros: 0,
            fallback: ["byok"],
          },
          402,
        );
      }
    }
    let result;
    try {
      result = validateProviderResult(
        await plusComplete({
          sessionId: parsed.sessionId,
          route: pinnedRoute,
          mode: "paid",
          model: plusModel,
          messages: providerMessages(agentEnvelope),
          tools: AGENT_PROVIDER_TOOLS,
          maxCostUsdMicros: parsed.maxCostUsdMicros,
        }),
      );
    } catch {
      return json({ error: "provider_error", fallback: ["byok"] }, 502);
    }
    if (result && result.costUsdMicros > parsed.maxCostUsdMicros) {
      // Provider overspend on a Plus request is the same money
      // incident as on Free/Guest (ADR-0009 amendment: over-cap
      // raises a critical alert and pauses EVERY paid tier, Plus
      // included). Plus is comp-only today, so this is Busker's
      // money with no pool or settle behind it; it used to be a
      // silent 502 with no alert and no pause.
      // Plus takes no reservation; a fresh server id names the
      // request. A junk id is refused by the guard, which then
      // latches paid closed in this isolate (fail closed).
      let plusRequestId = "";
      try {
        const newId = deps.newReservationId;
        if (typeof newId === "function") {
          const id: unknown = newId.call(deps);
          if (typeof id === "string") plusRequestId = id;
        }
      } catch {
        plusRequestId = "";
      }
      await guardOverCap(deps, {
        requestId: plusRequestId,
        reservedUsdMicros: parsed.maxCostUsdMicros,
        providerReportedUsdMicros: result.costUsdMicros,
      });
      const plusDay = todaySafe(deps) ?? "";
      const plusTs = new Date().toISOString();
      await recordLedgerEvent(buildReserveEvent({
        requestId: plusRequestId,
        ceilingUsdMicros: parsed.maxCostUsdMicros,
        funding: "paid", day: plusDay, model: result.model, ts: plusTs,
      }));
      await recordLedgerEvent(buildSettleEvent({
        requestId: plusRequestId,
        ceilingUsdMicros: parsed.maxCostUsdMicros,
        actualUsdMicros: parsed.maxCostUsdMicros,
        costSource: "provider_over_cap",
        funding: "paid", day: plusDay, model: result.model, ts: plusTs,
      }));
      return json(
        {
          error: "provider_error",
          message:
            "The provider reported a cost above this request's limit; the completion was refused and paid models are paused.",
          cost_source: "provider_over_cap",
          fallback: ["byok"],
        },
        502,
      );
    }
    if (
      !result || result.costUsdMicros > parsed.maxCostUsdMicros ||
      // PASS309: promo-shaped result on the paid route ran on
      // logging/training terms with no badge/opt-in: refuse.
      isPromoShapedModel(result.model) ||
      (plusModel !== null && result.model !== plusModel)
    ) {
      return json({ error: "provider_error", fallback: ["byok"] }, 502);
    }
    const plusTurn = await completeTurn(result);
    if (!plusTurn.ok) {
      return json({ error: plusTurn.error, fallback: ["byok"] }, 502);
    }
    await recordCacheTurn(result.inputTokens, result.cachedTokens);
    const plusRequestId = newUsageId();
    const plusDay = todaySafe(deps) ?? "";
    const plusTs = new Date().toISOString();
    await recordLedgerEvent(buildReserveEvent({
      requestId: plusRequestId,
      ceilingUsdMicros: parsed.maxCostUsdMicros,
      funding: "paid", day: plusDay, model: result.model, ts: plusTs,
    }));
    await recordLedgerEvent(buildSettleEvent({
      requestId: plusRequestId,
      ceilingUsdMicros: parsed.maxCostUsdMicros,
      actualUsdMicros: result.costUsdMicros,
      costSource: "provider_reported",
      funding: "paid", day: plusDay, model: result.model, ts: plusTs,
    }));
    await recordUsageLedger(plusRequestId, result, result.costUsdMicros);
    return json({
      status: "ok",
      mode: "paid",
      tier: "plus",
      session_id: parsed.sessionId,
      route: pinnedRoute,
      model: result.model,
      provider: result.provider,
      cost_usd_micros: result.costUsdMicros,
      usage: {
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
        cached_tokens: result.cachedTokens,
      },
      ...agentFields(plusTurn),
    });
  }

  // Only Free/Guest (or unauthenticated unit-test deps) may ever
  // reach the sponsor pool. Any other signed-in tier (BYOK is
  // answered above) fails closed here, never falls through to a
  // reserve under a body-claimed tier.
  if (claims && claims.tier !== "free" && claims.tier !== "guest") {
    return json(
      { error: "byok_direct", status: "byok_direct", fallback: ["byok"] },
      409,
    );
  }
  let poolEnabledFlag: unknown;
  try {
    poolEnabledFlag = deps.poolEnabled;
  } catch {
    poolEnabledFlag = false;
  }
  if (poolEnabledFlag !== undefined && poolEnabledFlag !== true) {
    return json(
      {
        error: "pool_disabled",
        message:
          "The sponsor-funded paid pool is not enabled yet. Promo and BYOK still work.",
        fallback: ["promo", "byok"],
      },
      503,
    );
  }
  const loadedPool = await loadPoolSafe(deps);
  const day = loadedPool ? poolDay(loadedPool, deps) : null;
  // Daily cap binds the reserve below: an operator lowering
  // global_daily_cap_micro_usd in KV shrinks today's spendable
  // pool immediately, whatever the pool record says.
  let pool = loadedPool ? effectivePool(deps, loadedPool) : null;
  if (!pool || !day) {
    return json(
      {
        error: "pool_unavailable",
        message: POOL_FALLBACK_MESSAGE,
        daily_paid_pool_usd_micros: 0,
        fallback: ["promo", "byok"],
      },
      503,
    );
  }
  if (pool.poolUsdMicros > 0) {
    // Prepaid admission: today's spendable pool shrinks to the
    // prepaid ceiling (min of pool, prepaid caps, usable net),
    // so the cumulative reserve bound below can never commit
    // more than the manually topped-up prepaid behind it. Runs
    // before reserve/guest-quota, so a prepaid refusal burns
    // neither. Pool $0 keeps its existing refusal above/below
    // without a prepaid read.
    const gate = await prepaidGate(
      deps,
      pool.poolUsdMicros,
      pool.poolUsdMicros,
    );
    if (gate.kind === "unavailable") {
      return prepaidUnavailable(["promo", "byok"]);
    }
    if (gate.kind === "decision") {
      if (!gate.decision.allowed) {
        return prepaidRefusal(gate.decision, ["promo", "byok"]);
      }
      pool = { ...pool, poolUsdMicros: gate.decision.maxUsdMicros };
    }
  }
  if (parsed.maxCostUsdMicros > pool.poolUsdMicros) {
    // A hold larger than today's whole pool can never be
    // admitted: refuse before burning a reserve or guest quota.
    return json(
      {
        error: pool.poolUsdMicros <= 0
          ? "paid_pool_empty" : "paid_pool_exhausted",
        message: POOL_FALLBACK_MESSAGE,
        daily_paid_pool_usd_micros: pool.poolUsdMicros,
        fallback: ["promo", "byok"],
      },
      402,
    );
  }
  // Unacked critical alert blocks paid Free/Guest (never BYOK/Plus/
  // promo, handled above). Broken alert store fails paid closed.
  let alertsGate: RouteDeps["alerts"];
  let alertsGateBroken = false;
  try { alertsGate = deps.alerts; } catch { alertsGateBroken = true; }
  if (alertsGateBroken) {
    return json(
      {
        error: "alert_gate_unavailable",
        message: "Paid models are paused; promo and BYOK still work.",
        fallback: ["promo", "byok"],
      },
      503,
    );
  }
  if (alertsGate) {
    let blocked: boolean;
    try {
      const paidGateBlocked = alertsGate.paidGateBlocked;
      if (typeof paidGateBlocked !== "function") throw new Error("junk");
      const verdict: unknown = await boundedAdmission(
        Promise.resolve(paidGateBlocked.call(alertsGate)),
        admissionRpcTimeoutMs(deps),
      );
      if (typeof verdict !== "boolean") throw new Error("junk alert gate");
      blocked = verdict;
    } catch {
      return json(
        {
          error: "alert_gate_unavailable",
          message: "Paid models are paused; promo and BYOK still work.",
          fallback: ["promo", "byok"],
        },
        503,
      );
    }
    if (blocked) {
      return json(
        {
          error: "alert_gate_blocked",
          message: "Paid models are paused by an operator alert; promo and BYOK still work.",
          fallback: ["promo", "byok"],
        },
        503,
      );
    }
  }
  let reservationId: string;
  try {
    const newReservationId = deps.newReservationId;
    if (typeof newReservationId !== "function") throw new Error("junk");
    reservationId = newReservationId.call(deps);
  } catch {
    reservationId = "";
  }
  if (!isSaneProviderId(reservationId, 128)) {
    return json(
      { error: "budget_unavailable", fallback: ["promo", "byok"] },
      503,
    );
  }
  const decisionBox: { current: ReserveDecision | null } = { current: null };
  let guestRemaining: number | null = null;
  let budget: BudgetPort | null = null;
  let budgetReserve: BudgetPort["reserve"] | null = null;
  let budgetSettle: BudgetPort["settle"] | null = null;
  let budgetHeartbeat: BudgetPort["heartbeat"] | null = null;
  try {
    budget = deps.budget ?? null;
    // Snapshot reserve/settle once, bound: a flipping getter
    // cannot pass the typeof check with one function and run
    // another at call time.
    const reserveFn: unknown = budget?.reserve;
    const settleFn: unknown = budget?.settle;
    const heartbeatFn: unknown = budget?.heartbeat;
    if (typeof reserveFn === "function") {
      budgetReserve = (reserveFn as BudgetPort["reserve"]).bind(budget);
    }
    if (typeof settleFn === "function") {
      budgetSettle = (settleFn as BudgetPort["settle"]).bind(budget);
    }
    if (typeof heartbeatFn === "function") {
      budgetHeartbeat =
        (heartbeatFn as NonNullable<BudgetPort["heartbeat"]>).bind(budget);
    }
  } catch {
    budget = null;
    budgetReserve = null;
    budgetSettle = null;
    budgetHeartbeat = null;
  }
  if (!budgetReserve || !budgetSettle) {
    // No settle port = spend could never be recorded/released:
    // refuse before reserving or calling any provider.
    return json(
      { error: "budget_unavailable", fallback: ["promo", "byok"] },
      503,
    );
  }
  // Settle is attempted exactly once per reservation: a failed
  // settle is never retried as $0 (that could release real spend).
  let settleAttempted = false;
  // Abuse lease (gate below): settled by settleOnce at the same
  // amount on budget-settle success, or $0 by abuseSettleOnce
  // on a pre-dispatch refusal. Declared here so settleOnce can
  // close over it.
  let abuseLeaseId: string | null = null;
  let abuseSettle: AbuseLimiterPort["settle"] | null = null;
  let abuseSettled = false;
  const abuseSettleOnce = async (amount: number): Promise<void> => {
    if (!abuseLeaseId || !abuseSettle || abuseSettled) return;
    abuseSettled = true;
    try {
      // PASS 331 bound applies here too: a hung abuse settle
      // must not wedge a completion whose budget already
      // settled; the reservation stays counting until expiry.
      await boundedPostAdmission(
        Promise.resolve(
          abuseSettle({ leaseId: abuseLeaseId, actualCostMicros: amount }),
        ),
        postAdmissionRpcTimeoutMs(deps),
      );
    } catch {
      // Reservation stays counting until lease expiry; a settle
      // failure never turns a refusal into an admission or
      // blocks a completion already paid for.
    }
  };
  // Model named on the reserve/settle audit events: the server's
  // model (the provider adapter's declared default; the client
  // never names one on sponsored routes), upgraded to the
  // provider-reported model once a result validates.
  let ledgerModel: string | null = parsed.model;
  try {
    ledgerModel = providerModelOf(deps.provider ?? null) ?? ledgerModel;
  } catch {
    // A throwing provider getter fails closed later at dispatch;
    // the audit model just stays unknown here.
  }
  const recordReserveEvent = async (): Promise<void> => {
    await recordLedgerEvent(buildReserveEvent({
      requestId: reservationId,
      ceilingUsdMicros: parsed.maxCostUsdMicros,
      funding: "paid", day, model: ledgerModel,
      ts: new Date().toISOString(),
    }));
  };
  const settleOnce = async (
    amount: number,
    costSource: CostSource,
  ): Promise<boolean> => {
    if (settleAttempted) return false;
    settleAttempted = true;
    try {
      if (!budgetSettle) return false;
      // PASS 331: a hung settle is a failed settle — never
      // retried (settleAttempted already latched), reservation
      // expiry charges the full hold, same worst case. On
      // success fall through to settle the abuse lease below.
      await boundedPostAdmission(
        Promise.resolve(
          budgetSettle(reservationId, amount, { costSource }),
        ),
        postAdmissionRpcTimeoutMs(deps),
      );
    } catch {
      // Budget settle failed: money state unknown, so the
      // abuse reservation stays counting (conservative).
      return false;
    }
    await abuseSettleOnce(amount);
    // Audit settle only after the budget settle landed: a failed
    // settle (expiry charges the hold) must not read as settled
    // in the books. Write failure is contained; reconciliation
    // then shows the disagreement instead of hiding it.
    await recordLedgerEvent(buildSettleEvent({
      requestId: reservationId,
      ceilingUsdMicros: parsed.maxCostUsdMicros,
      actualUsdMicros: amount,
      costSource,
      funding: "paid", day, model: ledgerModel,
      ts: new Date().toISOString(),
    }));
    return true;
  };
  // Abuse limiter (plan 9): admit before pool/guest reserve so
  // a denial burns neither pool hold nor guest quota. The
  // lease reserves the estimate in the daily counters and a
  // concurrency slot; it settles at the actual settled amount
  // inside settleOnce, or $0 on a pre-dispatch refusal below.
  // A failed budget settle leaves the abuse reservation
  // counting (conservative) rather than refunding on trust.
  let abuseDep: RouteDeps["abuseLimiter"];
  let abuseDepBroken = false;
  try { abuseDep = deps.abuseLimiter; } catch { abuseDepBroken = true; }
  if (abuseDepBroken || abuseDep !== undefined) {
    let abuseAdmit: AbuseLimiterPort["admit"] | null = null;
    try {
      const admitFn: unknown = abuseDep?.admit;
      const settleFn: unknown = abuseDep?.settle;
      if (typeof admitFn === "function" && typeof settleFn === "function") {
        abuseAdmit = (admitFn as AbuseLimiterPort["admit"]).bind(abuseDep);
        abuseSettle = (settleFn as AbuseLimiterPort["settle"]).bind(abuseDep);
      }
    } catch { abuseAdmit = null; abuseSettle = null; }
    // No identity = no admission: an unauthenticated paid
    // request must not slip past per-account limits.
    let admission: Awaited<ReturnType<AbuseLimiterPort["admit"]>> | null = null;
    if (abuseAdmit && claims?.sub) {
      const admit = abuseAdmit;
      const subject = claims.sub;
      try {
        admission = await boundedAdmission(
          Promise.resolve(admit({
            subject,
            estimatedCostMicros: parsed.maxCostUsdMicros,
          })),
          admissionRpcTimeoutMs(deps),
          (late) => {
            const raw = late as unknown as Record<string, unknown> | null;
            if (raw?.allowed === true && typeof raw.leaseId === "string" &&
                abuseSettle) {
              void abuseSettle({
                leaseId: raw.leaseId, actualCostMicros: 0,
              }).catch(() => undefined);
            }
          },
        );
      } catch { admission = null; }
    }
    // Single-read snapshot of the decision shape.
    let admitted = false;
    let denyReason: unknown;
    let denyRetry: unknown;
    try {
      const raw = admission as unknown as Record<string, unknown> | null;
      if (raw?.allowed === true && typeof raw.leaseId === "string" &&
          /^[A-Za-z0-9_-]{1,128}$/.test(raw.leaseId)) {
        admitted = true;
        abuseLeaseId = raw.leaseId;
      } else {
        denyReason = raw?.reason;
        denyRetry = raw?.retryAfterSeconds;
      }
    } catch { admitted = false; }
    if (!admitted) {
      const reason =
        typeof denyReason === "string" &&
        [
          "params_unset", "invalid_input", "killed_spend_cap",
          "account_suspended", "store_unavailable", "device_velocity",
          "account_velocity", "network_velocity", "device_concurrency",
          "account_concurrency", "account_daily_cost", "cohort_daily_cost",
        ].includes(denyReason)
          ? denyReason
          : "abuse_unavailable";
      const unavailable =
        reason === "params_unset" || reason === "store_unavailable" ||
        reason === "invalid_input" || reason === "abuse_unavailable" ||
        reason === "killed_spend_cap" || reason === "account_suspended";
      return json(
        {
          error: reason === "params_unset"
            ? "abuse_params_unset"
            : unavailable ? "abuse_unavailable" : "abuse_rate_limited",
          reason,
          retry_after_seconds:
            Number.isSafeInteger(denyRetry) && (denyRetry as number) >= 0
              ? denyRetry : null,
          message: unavailable
            ? "Paid models are paused; promo and BYOK still work."
            : "Too many paid requests; promo and BYOK still work.",
          fallback: ["promo", "byok"],
        },
        unavailable ? 503 : 429,
      );
    }
  }
  const reservePool = async (): Promise<ReserveDecision> => {
    if (!budgetReserve) {
      throw new Error("junk budget");
    }
    const decision = validReserveDecision(
      await boundedAdmission(
        Promise.resolve(budgetReserve({
          day,
          poolUsdMicros: pool.poolUsdMicros,
          reservationId,
          tier: effectiveTier,
          maxCostUsdMicros: parsed.maxCostUsdMicros,
        })),
        admissionRpcTimeoutMs(deps),
        // A reserve landing allowed after its timeout must not
        // strand a hold behind the 503 already returned: release
        // it at $0 (provably pre-dispatch, nothing was sent).
        (late) => {
          const lateDecision = validReserveDecision(late, reservationId);
          if (lateDecision?.allowed) {
            void (async () => {
              await recordReserveEvent();
              await settleOnce(0, "not_dispatched");
            })();
          }
        },
      ),
      reservationId,
    );
    if (!decision) throw new Error("junk reserve decision");
    decisionBox.current = decision;
    if (decision.allowed) await recordReserveEvent();
    return decision;
  };
  if (effectiveTier === "guest") {
    // Pool-first (src/guest-quota.ts): pool $0/exhausted refuses
    // before guest quota is burned; guest refusal releases the
    // pool hold. No identity/port fails closed after release.
    let authz;
    try {
      authz = await authorizeGuestPoolRequest({
        poolUsdMicros: pool.poolUsdMicros,
        reservePool: async () => {
          const d = await reservePool();
          return {
            allowed: d.allowed,
            release: async () => {
              if (d.allowed && d.reservationId) {
                await settleOnce(0, "not_dispatched");
              }
            },
          };
        },
        reserveGuest: async () => {
          let guestReserve: GuestQuotaPort["reserve"] | null = null;
          try {
            const guestQuota = deps.guestQuota;
            const reserveFn: unknown = guestQuota?.reserve;
            if (typeof reserveFn === "function") {
              guestReserve =
                (reserveFn as GuestQuotaPort["reserve"]).bind(guestQuota);
            }
          } catch { guestReserve = null; }
          // Bounded like every admission RPC: a hung guest quota
          // releases the pool hold (authorizeGuestPoolRequest)
          // and refuses 503 guest_quota_unavailable. A reserve
          // landing late still burns quota — never refunded.
          return guestReserve && claims?.sub
            ? boundedAdmission(
                Promise.resolve(guestReserve({
                  subject: claims.sub,
                  requestId: reservationId,
                  day,
                })),
                admissionRpcTimeoutMs(deps),
              )
            : { allowed: false as const, reason: "guest_quota_unavailable" as const };
        },
      });
    } catch {
      await abuseSettleOnce(0);
      return json(
        { error: "budget_unavailable", fallback: ["promo", "byok"] },
        503,
      );
    }
    await observePoolAlerts(deps, pool, day);
    // Single-read snapshot: authz getters cannot flip allowed
    // after the check or smuggle a junk reason/status/remaining.
    let authzAllowed: unknown, authzReason: unknown;
    let authzStatus: unknown, authzRemaining: unknown;
    try {
      const authzRaw = authz as unknown as
        Record<string, unknown> | null | undefined;
      authzAllowed = authzRaw?.allowed;
      authzReason = authzRaw?.reason;
      authzStatus = authzRaw?.status;
      const guest: unknown = authzRaw?.guest;
      authzRemaining =
        guest && typeof guest === "object"
          ? (guest as Record<string, unknown>).remaining
          : undefined;
    } catch {
      authzAllowed = undefined;
    }
    if (typeof authzAllowed !== "boolean") {
      await abuseSettleOnce(0);
      return json(
        { error: "budget_unavailable", fallback: ["promo", "byok"] },
        503,
      );
    }
    if (!authzAllowed) {
      // Pool hold already released at $0 inside authz when one
      // existed (which settled the abuse lease); this covers
      // the pool-denied path where no settle ran. Idempotent.
      await abuseSettleOnce(0);
      const poolDecision = decisionBox.current;
      return json(
        {
          error: isSaneProviderId(authzReason, 128)
            ? authzReason
            : "budget_unavailable",
          message:
            poolDecision && !poolDecision.allowed
              ? poolDecision.message || POOL_FALLBACK_MESSAGE
              : POOL_FALLBACK_MESSAGE,
          daily_paid_pool_usd_micros: pool.poolUsdMicros,
          fallback: ["promo", "byok"],
        },
        Number.isSafeInteger(authzStatus) &&
          (authzStatus as number) >= 400 &&
          (authzStatus as number) <= 599
          ? (authzStatus as number)
          : 503,
      );
    }
    guestRemaining =
      Number.isSafeInteger(authzRemaining) &&
      (authzRemaining as number) >= 0 &&
      (authzRemaining as number) <= GUEST_DAILY_MAX
        ? (authzRemaining as number)
        : null;
  } else {
    let freeDecision: ReserveDecision;
    try {
      freeDecision = await reservePool();
    } catch {
      await abuseSettleOnce(0);
      return json(
        { error: "budget_unavailable", fallback: ["promo", "byok"] },
        503,
      );
    }
    await observePoolAlerts(deps, pool, day);
    if (!freeDecision.allowed) {
      await abuseSettleOnce(0);
      return json(
        {
          error: freeDecision.reason,
          message: freeDecision.message || POOL_FALLBACK_MESSAGE,
          daily_paid_pool_usd_micros: pool.poolUsdMicros,
          fallback: ["promo", "byok"],
        },
        402,
      );
    }
  }
  const decision = decisionBox.current;
  if (!decision || !decision.allowed) {
    // Unreachable: both branches return on refusal. Fail closed.
    await abuseSettleOnce(0);
    return json({ error: "paid_pool_exhausted", fallback: ["promo", "byok"] }, 402);
  }
  const guestField =
    guestRemaining === null ? {} : { guest_remaining: guestRemaining };

  let paidProvider: ProviderPort | null = null;
  try {
    paidProvider = deps.provider ?? null;
  } catch {
    paidProvider = null;
  }
  const paidComplete = providerComplete(paidProvider);
  const paidModel = providerModelOf(paidProvider);
  if (!paidComplete) {
    // Admitted by the pool, but no paid provider route configured.
    // Settle at $0 so the reservation is released, nothing spent
    // (provably pre-dispatch: there is no provider to send to).
    await settleOnce(0, "not_dispatched");
    await observePoolAlerts(deps, pool, day);
    return json(
      {
        ...guestField,
        error: "provider_not_configured",
        mode: "paid",
        message:
          "Your request fits today's sponsor-funded pool, but no paid provider route is configured yet. Nothing was spent.",
        daily_paid_pool_usd_micros: pool.poolUsdMicros,
        fallback: ["promo", "byok"],
      },
      501,
    );
  }
  // ---- Dispatch boundary (zero-loss settle policy, ADR-0007/0008) ----
  // Everything above this line provably never reached a provider
  // (validation, kill-switch, pool $0, alerts, no provider config,
  // guest refusal): those paths settle/release at $0. From the
  // moment paidComplete() is invoked the request MAY have reached
  // the provider and been billed. Without a trustworthy cost, the
  // only safe number is the worst case: the FULL reservation,
  // flagged cost_source=reserved_unknown so the books show it as an
  // estimate. (Previously PASS255 settled these at $0, which
  // released money the provider may already have charged.) The
  // single exception is a provider adapter proving it sent nothing
  // (ProviderNotDispatchedError, see src/provider.ts).
  let rawResult: unknown;
  let dispatchThrew = false;
  let dispatchError: unknown = null;
  // PASS 324 hold heartbeat: poke while the attempt is active; a
  // definitive hold-loss verdict aborts it. A junk heartbeat dep
  // period is not accepted — fail closed before dispatch ($0
  // release, nothing sent) rather than run unguarded.
  let heartbeatMs: number;
  try {
    heartbeatMs = resolveHeartbeatMs(deps.heartbeatMs);
  } catch {
    await settleOnce(0, "not_dispatched");
    return json(
      { ...guestField, error: "budget_unavailable", fallback: ["promo", "byok"] },
      503,
    );
  }
  let holdHeartbeat: RouteDeps["holdHeartbeat"];
  try { holdHeartbeat = deps.holdHeartbeat; } catch { holdHeartbeat = undefined; }
  // Coordinator wiring: an explicit dep wins; otherwise the
  // budget port's own heartbeat (production GlobalBudget) is
  // the coordinator, so a wired budget is never unguarded.
  const pokeHeartbeat: ((id: string) => Promise<unknown>) | null =
    typeof holdHeartbeat === "function"
      ? (id) => (holdHeartbeat as NonNullable<RouteDeps["holdHeartbeat"]>)
          .call(deps, id)
      : budgetHeartbeat
        ? (id) => (budgetHeartbeat as NonNullable<BudgetPort["heartbeat"]>)(id)
        : null;
  const attemptCtl = new AbortController();
  let leaseCode: string | null = null;
  let attemptActive = false;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  if (pokeHeartbeat) {
    const poke = pokeHeartbeat;
    heartbeatTimer = setInterval(() => {
      if (!attemptActive || leaseCode !== null) return;
      boundedPostAdmission(
        Promise.resolve().then(() => poke(reservationId)),
        postAdmissionRpcTimeoutMs(deps),
      )
        .then((verdict) => {
          const code = definitiveHoldLossCode(verdict);
          if (code !== null && attemptActive && leaseCode === null) {
            leaseCode = code;
            attemptCtl.abort();
          }
        })
        .catch(() => undefined); // transient: never abort healthy work
    }, heartbeatMs);
    (heartbeatTimer as { unref?: () => void }).unref?.();
  }
  try {
    attemptActive = true;
    rawResult = await paidComplete({
      sessionId: parsed.sessionId,
      route: pinnedRoute,
      mode: "paid",
      model: paidModel,
      messages: providerMessages(agentEnvelope),
      tools: AGENT_PROVIDER_TOOLS,
      maxCostUsdMicros: parsed.maxCostUsdMicros,
      signal: attemptCtl.signal,
    });
  } catch (err) {
    // Throw, timeout, network error after send, or abort.
    dispatchThrew = true;
    dispatchError = err;
  } finally {
    attemptActive = false;
    if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer);
  }
  let result: ReturnType<typeof validateProviderResult> = null;
  if (!dispatchThrew) {
    try {
      result = validateProviderResult(rawResult);
    } catch {
      result = null;
    }
  }
  if (result) ledgerModel = result.model;
  const reserved = parsed.maxCostUsdMicros;
  const settleFailed = async (): Promise<Response> => {
    // Settle failed: never retried (or retried as $0), never echo
    // the completion as paid-for. Reservation expiry charges the
    // full hold (RESERVATION_TTL_MS), the same worst case.
    await observePoolAlerts(deps, pool, day);
    return json(
      { ...guestField, error: "budget_unavailable", fallback: ["promo", "byok"] },
      502,
    );
  };

  if (leaseCode !== null && !result) {
    // PASS 324 mid-attempt hold loss: the attempt was aborted.
    // A loss landing after generation (valid result already in
    // hand) does not convert the actual settle to the ceiling.
    // because its lease/hold is definitively gone. Upstream may
    // have billed, so settle the full ceiling (never release,
    // never fall back to another attempt on a dead hold) and
    // report the lease code retryable:false. A failed settle is
    // retryable:true — reservation expiry charges the same hold.
    if (!(await settleOnce(reserved, "reserved_unknown"))) {
      await observePoolAlerts(deps, pool, day);
      return json(
        {
          ...guestField,
          error: "budget_unavailable",
          retryable: true,
          fallback: ["promo", "byok"],
        },
        502,
      );
    }
    await recordUsageLedger(reservationId, result, reserved);
    await observePoolAlerts(deps, pool, day);
    return json(
      {
        ...guestField,
        error: leaseCode,
        retryable: false,
        cost_usd_micros: reserved,
        cost_source: "reserved_unknown",
        fallback: ["promo", "byok"],
      },
      409,
    );
  }

  if (dispatchThrew && isProviderNotDispatched(dispatchError)) {
    // Provably pre-dispatch: the adapter refused before sending.
    if (!(await settleOnce(0, "not_dispatched"))) return settleFailed();
    await observePoolAlerts(deps, pool, day);
    return json(
      {
        ...guestField,
        error: "provider_error",
        message: "The request was refused before it was sent to the provider. Nothing was spent.",
        cost_usd_micros: 0,
        cost_source: "not_dispatched",
        fallback: ["promo", "byok"],
      },
      502,
    );
  }

  if (!result) {
    // Reached (or may have reached) the provider, but the reply is
    // an error or junk: charge the worst case. Never echo any number
    // from a junk result; the only figure shown is our reservation.
    if (!(await settleOnce(reserved, "reserved_unknown"))) {
      return settleFailed();
    }
    await recordUsageLedger(reservationId, null, reserved);
    await observePoolAlerts(deps, pool, day);
    return json(
      {
        ...guestField,
        error: "provider_error",
        message:
          "The provider failed after the request was sent, so its real cost is unknown. The full reserved amount was counted against today's sponsor pool, because the provider may have billed it.",
        cost_usd_micros: reserved,
        cost_source: "reserved_unknown",
        fallback: ["promo", "byok"],
      },
      502,
    );
  }

  if (result.costUsdMicros > reserved) {
    // Provider overspend: the completion is refused (PASS278: not
    // clamped into a paid-for answer), and the pool is charged the
    // whole reservation (zero overshoot, ADR-0008) — at least that
    // much was spent. The excess is outside the pool's control and
    // must be capped by the provider's prepaid limit.
    const settled = await settleOnce(reserved, "provider_over_cap");
    // Money incident (ADR-0009 amendment): critical alert + paid
    // pause, whether or not the settle landed. Ids/figures only.
    await guardOverCap(deps, {
      requestId: reservationId,
      reservedUsdMicros: reserved,
      providerReportedUsdMicros: result.costUsdMicros,
    });
    if (!settled) return settleFailed();
    await recordUsageLedger(reservationId, result, reserved);
    await observePoolAlerts(deps, pool, day);
    return json(
      {
        ...guestField,
        error: "provider_error",
        message:
          "The provider reported a cost above this request's reservation; the completion was refused and the full reserved amount was counted against today's pool.",
        cost_usd_micros: reserved,
        cost_source: "provider_over_cap",
        fallback: ["promo", "byok"],
      },
      502,
    );
  }

  const actual = result.costUsdMicros;
  if (
    // PASS309: a promo-shaped model returned on the paid route ran
    // on logging/training terms with no badge/opt-in, even when
    // the client named no model: refuse like a mismatch, settle
    // the real capped spend.
    isPromoShapedModel(result.model) ||
    (paidModel !== null && result.model !== paidModel)
  ) {
    // (#91) The provider ran and reported a validated cost for a
    // model we did not ask for: refuse the completion, but settle
    // the real (<= reservation) spend so the pool is not
    // undercounted. A $0 settle would release money actually spent.
    if (!(await settleOnce(actual, "provider_reported"))) {
      return settleFailed();
    }
    await recordUsageLedger(reservationId, result, actual);
    await observePoolAlerts(deps, pool, day);
    return json(
      {
        ...guestField,
        error: "provider_error",
        message: "Provider returned a different model; the completion was refused.",
        cost_usd_micros: actual,
        cost_source: "provider_reported",
        fallback: ["promo", "byok"],
      },
      502,
    );
  }

  // Manifest check on the model's tool calls + transcript signing.
  // The provider ran and reported a validated cost either way, so a
  // refused turn still settles the real (<= reservation) spend.
  const paidTurn = await completeTurn(result);
  if (!paidTurn.ok) {
    if (!(await settleOnce(actual, "provider_reported"))) {
      return settleFailed();
    }
    await observePoolAlerts(deps, pool, day);
    return json(
      {
        ...guestField,
        error: paidTurn.error,
        message: paidTurn.error === "invalid_tool_call"
          ? "The model called a tool outside Busker's manifest or with malformed arguments; the turn was refused."
          : "The turn could not be signed; it was refused.",
        cost_usd_micros: actual,
        cost_source: "provider_reported",
        fallback: ["promo", "byok"],
      },
      502,
    );
  }
  if (!(await settleOnce(actual, "provider_reported"))) return settleFailed();
  await observePoolAlerts(deps, pool, day);
  await recordCacheTurn(result.inputTokens, result.cachedTokens);
  await recordUsageLedger(reservationId, result, actual);
  return json({
    ...guestField,
    status: "ok",
    mode: "paid",
    session_id: parsed.sessionId,
    route: pinnedRoute,
    model: result.model,
    provider: result.provider,
    cost_usd_micros: actual,
    cost_source: "provider_reported",
    daily_paid_pool_usd_micros: pool.poolUsdMicros,
    usage: {
      input_tokens: result.inputTokens,
      output_tokens: result.outputTokens,
      cached_tokens: result.cachedTokens,
    },
    ...agentFields(paidTurn),
  });
}

export async function handleUsage(
  request: Request,
  deps: RouteDeps,
): Promise<Response> {
  if (carriesProviderKeyHeader(request)) {
    return json(BYOK_KEY_REFUSAL, 400);
  }
  const auth = await authenticateSafe(request, deps);
  if (auth instanceof Response) return auth;
  const claims: SessionClaims | null = auth;
  const byokTier = claims?.tier === "byok";
  const loadedPool = await loadPoolSafe(deps);
  const day = loadedPool ? poolDay(loadedPool, deps) : null;
  // Usage agrees with completions and /v1/config: the reported
  // pool/share are capped at the runtime daily cap.
  const pool = loadedPool ? effectivePool(deps, loadedPool) : null;
  if (!pool || !day) {
    return json({ error: "usage_unavailable" }, 503);
  }
  // Share comes from server counts only. A client-supplied
  // ?active_free_users= must never inflate/deflate a share, so the
  // query string is ignored entirely; until server counts exist the
  // share is null (unknown), never faked.
  let serverActive: number | null = null;
  let loadActive: RouteDeps["loadActiveFreeUsers"];
  try { loadActive = deps.loadActiveFreeUsers; } catch { loadActive = undefined; }
  if (loadActive) {
    try {
      if (typeof loadActive !== "function") throw new Error("junk");
      serverActive = await boundedAdmission(
        Promise.resolve(loadActive.call(deps)),
        admissionRpcTimeoutMs(deps),
      );
    } catch {
      // Broken server count: unknown (null), never fabricated 0.
      serverActive = null;
    }
  }
  const active =
    typeof serverActive === "number" &&
    Number.isSafeInteger(serverActive) &&
    serverActive >= 0
      ? serverActive
      : null;
  // Capped equal split (src/active-free.ts): share * active <= pool,
  // pool above the $1 interim cap is refused (share null), never
  // clamped. Proven-empty active (0) shares 0.
  let share: number | null = null;
  // BYOK never draws the pool, so it has no pool share (null).
  if (active !== null && !byokTier) {
    try {
      const candidate: unknown =
        poolSharePerActiveUser(pool.poolUsdMicros, active).shareUsdMicros;
      share =
        Number.isSafeInteger(candidate) && (candidate as number) >= 0
          ? (candidate as number)
          : null;
    } catch {
      share = null;
    }
  }
  return json({
    day,
    daily_paid_pool_usd_micros: pool.poolUsdMicros,
    yesterday_revenue_usd_micros: pool.yesterdayRevenueUsdMicros,
    credits_allotted_usd_micros: pool.creditsAllottedUsdMicros,
    fixed_infra_usd_micros: pool.fixedInfraUsdMicros,
    paid_providers: pool.providers,
    active_free_users: active,
    your_share_usd_micros: share,
    user_id: claims?.sub ?? null,
    tier: claims?.tier ?? null,
    ...(byokTier ? { byok_direct: true } : {}),
    // No per-user ledger yet: null, never faked.
    model: null,
    provider: null,
    last_request_cost_usd_micros: null,
  });
}
