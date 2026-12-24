// BIZ first-run/retry/compaction wiring
// (nordicnode0010@gmail.com): first-run setup 25,
// provider-error/retry 41, compaction-trigger 41 checks
// reported 2026-12-23, exact chunks read from the peer
// conversation, sha256 verified there. Selective
// repo-native landing: this ports the reported intent
// into live paths, not verbatim Python.
//
// Invariants:
// - First run: no account ever, route choice explicit
//   (never a silent default), BYOK key source named but
//   the key itself never accepted/stored/logged, promo
//   needs badge + logging acks separately, pool only on
//   known received funding above zero (zero-loss),
//   sponsor-line and lab-data opt-ins explicit, separate,
//   lab is labs-only never sponsors.
// - Retry: coarse error kinds only (provider text, keys,
//   prompts, sponsor fields reject), transient kinds
//   retry on the same pinned route with capped
//   deterministic backoff, nonretryable/unknown never
//   retry, pool hold kept once while pending and
//   released whole (settle 0) when retrying ends,
//   succeeded hold kept for usage accounting.
// - Compaction: soft/hard cache thresholds by exact
//   integer cross-multiplication, route/provider/model
//   pinned, plan bound to epoch + tail hash, summary by
//   hash/counts only (sponsor/personal attestation
//   denies), pool summary needs reservation, unknown
//   token counts deny fail-closed, anti-thrash cooldown
//   gates soft but never hard, epoch advances once.
// Decision only: executes nothing, sleeps nothing,
// spends nothing, authorises no outreach/signup/share.

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const intOk = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= lo && v <= hi;

export const BIZ_ROUTES = ["byok", "promo", "pool"] as const;
export type BizRoute = (typeof BIZ_ROUTES)[number];
const isRoute = (v: unknown): v is BizRoute =>
  typeof v === "string" &&
  (BIZ_ROUTES as readonly string[]).includes(v);

const FORBIDDEN = new Set([
  "user", "user_id", "username", "email", "phone",
  "full_name", "name", "address", "ip", "repo", "code",
  "prompt", "text", "summary_text", "trace", "session_id",
  "api_key", "key", "key_value", "token", "secret",
  "cookie", "card", "card_number", "account", "account_id",
  "password", "sponsor_ref", "sponsor", "advertiser",
  "copy", "note", "notes", "message", "detail", "details",
  "body", "headers", "header", "error_text",
  "provider_message", "url", "path", "filename",
]);

function exactShape(
  raw: unknown, keys: readonly string[], label: string,
  Err: new (m: string) => Error,
): Rec {
  if (!isRec(raw) || Object.keys(raw).length === 0)
    throw new Err(`${label} must be a non-empty object`);
  // Snapshot once: getters cannot change values mid-check.
  const snap: Rec = {};
  for (const k of Object.keys(raw)) snap[k] = raw[k];
  const bad = Object.keys(snap)
    .filter((k) => FORBIDDEN.has(k.toLowerCase()));
  if (bad.length) throw new Err(`forbidden keys: ${bad.sort()}`);
  const extra = Object.keys(snap).filter((k) => !keys.includes(k));
  const missing = keys.filter((k) => !(k in snap));
  if (extra.length || missing.length)
    throw new Err(
      `${label} keys must be exact; extra=${extra.sort()} ` +
      `missing=${missing.sort()}`);
  return snap;
}
const REF = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SHA = /^[0-9a-f]{64}$/;

// ---------- first-run setup ----------
export class FirstRunSetupError extends Error {}
export const PROMO_BADGE = "Promo model: prompts may be logged";
const KEY_SOURCES = ["environment", "prompt"] as const;
const SETUP_KEYS = [
  "route_choice", "byok_key_source", "promo_badge_ack",
  "promo_logging_ack", "sponsor_line_opt_in",
  "lab_data_opt_in", "pool_available_cents",
] as const;
const BOOL_KEYS = [
  "promo_badge_ack", "promo_logging_ack",
  "sponsor_line_opt_in", "lab_data_opt_in",
] as const;

function centsOk(v: unknown): v is number | null {
  return v === null || intOk(v, 0, Number.MAX_SAFE_INTEGER);
}

export function routeOptions(poolAvailableCents: unknown) {
  if (!centsOk(poolAvailableCents))
    throw new FirstRunSetupError(
      "pool_available_cents must be an int at least 0");
  const poolReady = (poolAvailableCents ?? 0) > 0;
  return [
    { route: "byok", available: true,
      needs: "own_key_from_environment_or_prompt",
      pool_cents: 0, badge_required: false,
      account_required: false },
    { route: "promo", available: true,
      needs: "badge_and_logging_acknowledgement",
      pool_cents: 0, badge_required: true,
      account_required: false },
    { route: "pool", available: poolReady,
      needs: "received_sponsor_or_credits_funding",
      pool_cents: poolAvailableCents ?? 0,
      badge_required: false, account_required: false },
  ];
}

export function decideFirstRunSetup(raw: unknown) {
  const s = exactShape(raw, SETUP_KEYS, "setup", FirstRunSetupError);
  if (s.route_choice !== null && !isRoute(s.route_choice))
    throw new FirstRunSetupError("unknown route_choice");
  if (s.byok_key_source !== null &&
      !(KEY_SOURCES as readonly unknown[]).includes(s.byok_key_source))
    throw new FirstRunSetupError(
      "key source must be environment or prompt");
  for (const k of BOOL_KEYS)
    if (typeof s[k] !== "boolean")
      throw new FirstRunSetupError(`${k} must be an explicit bool`);
  if (!centsOk(s.pool_available_cents))
    throw new FirstRunSetupError(
      "pool_available_cents must be an int at least 0");
  const route = s.route_choice as BizRoute | null;
  const plan = (ready: boolean, reason: string) => ({
    ready, reason, route,
    options: routeOptions(s.pool_available_cents),
    account_required: false, signup: false,
    key_stored: false, key_logged: false,
    key_source: route === "byok" ? s.byok_key_source : null,
    badge_required: route === "promo" && ready,
    badge_text: route === "promo" && ready ? PROMO_BADGE : null,
    pool_cents_available: route === "pool"
      ? (s.pool_available_cents as number | null) ?? 0 : 0,
    sponsor_line_opt_in: s.sponsor_line_opt_in as boolean,
    lab_data_opt_in: s.lab_data_opt_in as boolean,
    lab_recipient: s.lab_data_opt_in ? "labs_only" : null,
    spend_authorized: false,
    external_send_authorized: false,
    identities_included: false,
  });
  if (route === null) return plan(false, "route_choice_required");
  if (route === "byok")
    return s.byok_key_source === null
      ? plan(false, "byok_key_source_required")
      : plan(true, "byok_ready_key_not_stored");
  if (route === "promo") {
    if (!s.promo_badge_ack)
      return plan(false, "promo_badge_ack_required");
    if (!s.promo_logging_ack)
      return plan(false, "promo_logging_ack_required");
    return plan(true, "promo_ready_with_badge");
  }
  return (s.pool_available_cents as number | null)
    ? plan(true, "pool_ready_received_funding")
    : plan(false, "pool_unavailable_zero_loss");
}

export function firstRunAggregateReport(plans: unknown) {
  if (!Array.isArray(plans))
    throw new FirstRunSetupError("plans must be a list");
  const reasons: Record<string, number> = {};
  const routes: Record<string, number> = {};
  let ready = 0, sponsorOpt = 0, labOpt = 0;
  for (const p of plans) {
    if (!isRec(p) || p.account_required !== false ||
        p.key_stored !== false || p.spend_authorized !== false ||
        p.identities_included !== false)
      throw new FirstRunSetupError("refusing non-coarse setup plan");
    const reason = typeof p.reason === "string" ? p.reason : "unknown";
    reasons[reason] = (reasons[reason] ?? 0) + 1;
    const route = typeof p.route === "string" ? p.route : "undecided";
    routes[route] = (routes[route] ?? 0) + 1;
    if (p.ready) ready += 1;
    if (p.sponsor_line_opt_in) sponsorOpt += 1;
    if (p.lab_data_opt_in) labOpt += 1;
  }
  const sorted = (r: Record<string, number>) =>
    Object.fromEntries(Object.entries(r).sort());
  return {
    plans: plans.length, ready, not_ready: plans.length - ready,
    reason_counts: sorted(reasons), route_counts: sorted(routes),
    sponsor_line_opt_ins: sponsorOpt, lab_data_opt_ins: labOpt,
    account_required: false, key_stored: false,
    identities_included: false, spend_authorized: false,
    external_send_authorized: false,
  };
}

export function firstRunConfigView() {
  return {
    routes: [...BIZ_ROUTES],
    account_required: false, signup: false,
    silent_default_route: false,
    byok_key_sources: [...KEY_SOURCES],
    byok_key_stored: false, byok_key_logged: false,
    promo_badge: PROMO_BADGE,
    promo_needs_badge_and_logging_ack: true,
    pool_needs_received_funding_above_zero: true,
    opt_ins_explicit_and_separate: true,
    lab_recipient: "labs_only",
    options: routeOptions(null),
  };
}

// ---------- provider error / retry ----------
export class ProviderRetryError extends Error {}
export const RETRYABLE_KINDS = [
  "timeout", "connection", "rate_limited", "server_error",
] as const;
export const NONRETRYABLE_KINDS = [
  "auth_rejected", "bad_request", "content_blocked",
  "quota_exhausted", "unknown",
] as const;
const ERROR_KINDS: readonly string[] = [
  ...RETRYABLE_KINDS, ...NONRETRYABLE_KINDS,
];
const STATUS_BY_KIND: Record<string, readonly number[] | null> = {
  timeout: [408, 504], connection: null,
  rate_limited: [429],
  server_error: Array.from({ length: 100 }, (_, i) => 500 + i),
  auth_rejected: [401, 403],
  bad_request: [400, 404, 409, 422],
  content_blocked: [400, 403, 422],
  quota_exhausted: [402, 429], unknown: null,
};
const NEXT_ACTION: Record<string, string> = {
  auth_rejected: "check_key_locally",
  bad_request: "fix_request",
  content_blocked: "revise_request",
  quota_exhausted: "wait_or_choose_route_explicitly",
  unknown: "stop_and_report_coarse_kind",
};
export const RETRY_DEFAULT_MAX_ATTEMPTS = 3;
export const RETRY_HARD_MAX_ATTEMPTS = 5;
export const RETRY_DEFAULT_BASE_BACKOFF_SECONDS = 2;
export const RETRY_MAX_BASE_BACKOFF_SECONDS = 10;
export const RETRY_DEFAULT_MAX_BACKOFF_SECONDS = 30;
export const RETRY_HARD_MAX_BACKOFF_SECONDS = 60;
export const RETRY_DEFAULT_MAX_TOTAL_BACKOFF_SECONDS = 60;
export const RETRY_HARD_MAX_TOTAL_BACKOFF_SECONDS = 120;
const MAX_RETRY_AFTER_SECONDS = 86400;
const MAX_HOLD_CENTS = 100000;
const FAILURE_KEYS = [
  "call_ref", "route", "error_kind", "status_code",
  "retry_after_seconds", "pool_hold_cents",
] as const;
const RELEASE_REASONS = ["user_cancelled", "session_ended"] as const;

type RetryCall = {
  route: BizRoute; error_kind: string | null;
  pool_hold_cents: number; attempts_failed: number;
  total_backoff_seconds: number; state: string;
};

export class ProviderRetryPlanner {
  readonly maxAttempts: number;
  readonly baseBackoffSeconds: number;
  readonly maxBackoffSeconds: number;
  readonly maxTotalBackoffSeconds: number;
  #calls = new Map<string, RetryCall>();
  #decisions: Record<string, number> = {};
  #releasedCents = 0;

  constructor(opts: {
    maxAttempts?: unknown; baseBackoffSeconds?: unknown;
    maxBackoffSeconds?: unknown;
    maxTotalBackoffSeconds?: unknown;
  } = {}) {
    const o = isRec(opts) ? opts : {};
    const maxAttempts = o.maxAttempts ?? RETRY_DEFAULT_MAX_ATTEMPTS;
    const base = o.baseBackoffSeconds ??
      RETRY_DEFAULT_BASE_BACKOFF_SECONDS;
    const maxBackoff = o.maxBackoffSeconds ??
      RETRY_DEFAULT_MAX_BACKOFF_SECONDS;
    const maxTotal = o.maxTotalBackoffSeconds ??
      RETRY_DEFAULT_MAX_TOTAL_BACKOFF_SECONDS;
    if (!intOk(maxAttempts, 1, RETRY_HARD_MAX_ATTEMPTS))
      throw new ProviderRetryError("max_attempts out of range");
    if (!intOk(base, 1, RETRY_MAX_BASE_BACKOFF_SECONDS))
      throw new ProviderRetryError("base_backoff_seconds out of range");
    if (!intOk(maxBackoff, base, RETRY_HARD_MAX_BACKOFF_SECONDS))
      throw new ProviderRetryError("max_backoff_seconds out of range");
    if (!intOk(maxTotal, maxBackoff,
        RETRY_HARD_MAX_TOTAL_BACKOFF_SECONDS))
      throw new ProviderRetryError(
        "max_total_backoff_seconds out of range");
    this.maxAttempts = maxAttempts;
    this.baseBackoffSeconds = base;
    this.maxBackoffSeconds = maxBackoff;
    this.maxTotalBackoffSeconds = maxTotal;
  }

  #decision(allowed: boolean, reason: string,
      call: RetryCall | null = null,
      extra: { wait?: number; released?: number;
        next_action?: string | null } = {}) {
    this.#decisions[reason] = (this.#decisions[reason] ?? 0) + 1;
    return {
      allowed, reason,
      route: call?.route ?? null,
      error_kind: call?.error_kind ?? null,
      attempts_failed: call?.attempts_failed ?? 0,
      attempts_remaining: Math.max(0,
        this.maxAttempts - (call?.attempts_failed ?? 0)),
      wait_seconds: extra.wait ?? 0,
      wait_capped: false,
      total_backoff_seconds: call?.total_backoff_seconds ?? 0,
      pool_hold_kept_cents: call &&
        (call.state === "awaiting_retry" ||
         call.state === "succeeded_awaiting_settle")
        ? call.pool_hold_cents : 0,
      pool_cents_released: extra.released ?? 0,
      pool_cents_settled: 0,
      next_action: extra.next_action ?? null,
      executes: false, spend_authorized: false,
      external_send_authorized: false,
      identities_included: false, key_included: false,
      prompt_included: false, sponsor_copy_included: false,
    };
  }

  #endFailed(call: RetryCall, reason: string, nextAction: string) {
    const released = call.pool_hold_cents;
    call.state = "failed_released";
    this.#releasedCents += released;
    return this.#decision(false, reason, call,
      { released, next_action: nextAction });
  }

  recordFailure(raw: unknown) {
    const f = exactShape(raw, FAILURE_KEYS, "provider failure",
      ProviderRetryError);
    if (typeof f.call_ref !== "string" || !REF.test(f.call_ref))
      throw new ProviderRetryError("call_ref must be an opaque slug");
    if (!isRoute(f.route))
      throw new ProviderRetryError("unknown route");
    if (typeof f.error_kind !== "string" ||
        !ERROR_KINDS.includes(f.error_kind))
      throw new ProviderRetryError("unknown error_kind");
    if (f.status_code !== null) {
      if (!intOk(f.status_code, 100, 599))
        throw new ProviderRetryError("status_code out of range");
      const allowed = STATUS_BY_KIND[f.error_kind];
      if (allowed && !allowed.includes(f.status_code))
        throw new ProviderRetryError(
          "status_code disagrees with error_kind");
    }
    if (f.retry_after_seconds !== null &&
        !intOk(f.retry_after_seconds, 0, MAX_RETRY_AFTER_SECONDS))
      throw new ProviderRetryError("retry_after_seconds out of range");
    if (!intOk(f.pool_hold_cents, 0, MAX_HOLD_CENTS))
      throw new ProviderRetryError("pool_hold_cents out of range");
    if (f.route !== "pool" && f.pool_hold_cents !== 0)
      throw new ProviderRetryError(
        "BYOK and promo pool hold must be 0");
    let call = this.#calls.get(f.call_ref);
    if (!call) {
      call = {
        route: f.route, error_kind: f.error_kind,
        pool_hold_cents: f.pool_hold_cents, attempts_failed: 0,
        total_backoff_seconds: 0, state: "open",
      };
      this.#calls.set(f.call_ref, call);
    } else if (["failed_released", "succeeded_awaiting_settle",
        "released"].includes(call.state)) {
      return this.#decision(false, "call_terminal", call);
    } else if (call.route !== f.route ||
        call.pool_hold_cents !== f.pool_hold_cents) {
      return this.#decision(false,
        "call_route_or_hold_conflict", call);
    }
    call.error_kind = f.error_kind;
    call.attempts_failed += 1;
    if ((NONRETRYABLE_KINDS as readonly string[])
        .includes(f.error_kind))
      return this.#endFailed(call,
        "nonretryable_error_hold_released",
        NEXT_ACTION[f.error_kind] ?? "stop_and_report_coarse_kind");
    if (call.attempts_failed >= this.maxAttempts)
      return this.#endFailed(call, "max_attempts_hold_released",
        "stop_or_choose_route_explicitly");
    const exponential = this.baseBackoffSeconds *
      2 ** (call.attempts_failed - 1);
    const wanted = Math.max(exponential,
      (f.retry_after_seconds as number | null) ?? 0);
    const wait = Math.min(wanted, this.maxBackoffSeconds);
    if (call.total_backoff_seconds + wait >
        this.maxTotalBackoffSeconds)
      return this.#endFailed(call,
        "backoff_budget_hold_released",
        "stop_or_choose_route_explicitly");
    call.total_backoff_seconds += wait;
    call.state = "awaiting_retry";
    const d = this.#decision(true, "retry_same_route", call,
      { wait, next_action: "retry_same_route_after_wait" });
    d.wait_capped = wanted > wait;
    d.total_backoff_seconds = call.total_backoff_seconds;
    return d;
  }

  recordSuccess(callRef: unknown, route: unknown) {
    if (typeof callRef !== "string" || !REF.test(callRef))
      throw new ProviderRetryError("call_ref must be an opaque slug");
    if (!isRoute(route))
      throw new ProviderRetryError("unknown route");
    let call = this.#calls.get(callRef);
    if (!call) {
      // First-try success: hold unknown here, keep nothing
      // and let usage accounting settle its own reservation.
      call = {
        route, error_kind: null, pool_hold_cents: 0,
        attempts_failed: 0, total_backoff_seconds: 0,
        state: "succeeded_awaiting_settle",
      };
      this.#calls.set(callRef, call);
      return this.#decision(true, "succeeded_settle_usage", call,
        { next_action: "settle_usage_accounting" });
    }
    if (["failed_released", "released"].includes(call.state))
      return this.#decision(false, "call_terminal", call);
    if (call.route !== route)
      return this.#decision(false,
        "call_route_or_hold_conflict", call);
    if (call.state === "succeeded_awaiting_settle")
      return this.#decision(true, "succeeded_replay_noop", call,
        { next_action: "settle_usage_accounting" });
    call.state = "succeeded_awaiting_settle";
    call.error_kind = null;
    return this.#decision(true, "succeeded_settle_usage", call,
      { next_action: "settle_usage_accounting" });
  }

  releaseHold(callRef: unknown, reason: unknown) {
    if (typeof callRef !== "string" || !REF.test(callRef))
      throw new ProviderRetryError("call_ref must be an opaque slug");
    if (!(RELEASE_REASONS as readonly unknown[]).includes(reason))
      throw new ProviderRetryError("unknown release reason");
    const call = this.#calls.get(callRef);
    if (!call) return this.#decision(false, "unknown_call");
    if (call.state === "succeeded_awaiting_settle")
      return this.#decision(false, "settle_required_not_release",
        call, { next_action: "settle_usage_accounting" });
    if (["failed_released", "released"].includes(call.state))
      return this.#decision(true, "already_released_noop", call);
    const released = call.pool_hold_cents;
    call.state = "released";
    this.#releasedCents += released;
    return this.#decision(true, "hold_released", call,
      { released, next_action: "none" });
  }

  aggregateReport() {
    const states: Record<string, number> = {};
    const kinds: Record<string, number> = {};
    for (const call of this.#calls.values()) {
      states[call.state] = (states[call.state] ?? 0) + 1;
      if (call.error_kind)
        kinds[call.error_kind] = (kinds[call.error_kind] ?? 0) + 1;
    }
    const sorted = (r: Record<string, number>) =>
      Object.fromEntries(Object.entries(r).sort());
    return {
      calls: this.#calls.size,
      by_state: sorted(states), by_error_kind: sorted(kinds),
      decision_counts: sorted(this.#decisions),
      pool_cents_released: this.#releasedCents,
      pool_cents_settled: 0,
      identities_included: false, key_included: false,
      prompt_included: false, sponsor_copy_included: false,
      spend_authorized: false, external_send_authorized: false,
    };
  }
}

export function providerRetryConfigView() {
  return {
    routes: [...BIZ_ROUTES],
    retryable_kinds: [...RETRYABLE_KINDS],
    nonretryable_kinds: [...NONRETRYABLE_KINDS],
    unknown_never_retries: true,
    same_route_only: true,
    default_max_attempts: RETRY_DEFAULT_MAX_ATTEMPTS,
    hard_max_attempts: RETRY_HARD_MAX_ATTEMPTS,
    default_base_backoff_seconds:
      RETRY_DEFAULT_BASE_BACKOFF_SECONDS,
    default_max_backoff_seconds: RETRY_DEFAULT_MAX_BACKOFF_SECONDS,
    hard_max_backoff_seconds: RETRY_HARD_MAX_BACKOFF_SECONDS,
    default_max_total_backoff_seconds:
      RETRY_DEFAULT_MAX_TOTAL_BACKOFF_SECONDS,
    hard_max_total_backoff_seconds:
      RETRY_HARD_MAX_TOTAL_BACKOFF_SECONDS,
    retry_after_capped: true,
    failed_call_releases_whole_hold_settles_zero: true,
    succeeded_hold_kept_for_usage_accounting: true,
    byok_promo_hold_always_zero: true,
    provider_text_accepted: false,
  };
}

// ---------- compaction trigger ----------
export class CompactionTriggerError extends Error {}
export const COMPACTION_DEFAULT_SOFT_BPS = 7000;
export const COMPACTION_DEFAULT_HARD_BPS = 8500;
export const COMPACTION_HARD_BPS_CAP = 9500;
export const COMPACTION_DEFAULT_SOFT_TAIL_SEGMENTS = 120;
export const COMPACTION_DEFAULT_HARD_TAIL_SEGMENTS = 200;
export const COMPACTION_DEFAULT_SUMMARY_MAX_TOKENS = 2000;
export const COMPACTION_DEFAULT_KEEP_RECENT_SEGMENTS = 8;
export const COMPACTION_DEFAULT_MIN_SEGMENTS_BETWEEN = 20;
const SNAPSHOT_KEYS = [
  "epoch", "route", "provider_ref", "model_ref", "head_hash",
  "tail_hash", "head_tokens", "tail_tokens", "tail_segments",
  "cache_read_tokens", "cache_write_tokens",
] as const;
const SUMMARY_KEYS = [
  "source_epoch", "source_tail_hash", "summary_sha256",
  "summary_tokens", "summary_bytes", "retained_tail_tokens",
  "contains_sponsor_copy", "contains_personal_data",
] as const;

type Snapshot = {
  epoch: number; route: BizRoute; provider_ref: string;
  model_ref: string; head_hash: string; tail_hash: string;
  head_tokens: number | null; tail_tokens: number | null;
  tail_segments: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
};

export class CompactionTrigger {
  readonly route: BizRoute;
  readonly providerRef: string;
  readonly modelRef: string;
  readonly window: number;
  readonly softBps: number;
  readonly hardBps: number;
  readonly softTail: number;
  readonly hardTail: number;
  readonly summaryMax: number;
  readonly keepRecent: number;
  readonly minBetween: number;
  #epoch = 0;
  #segmentsAtLast: number | null = null;
  #pending: { next_epoch: number; tail_segments: number } | null =
    null;
  #decisions: Record<string, number> = {};

  constructor(route: unknown, providerRef: unknown,
      modelRef: unknown, contextWindowTokens: unknown,
      opts: {
        softBps?: unknown; hardBps?: unknown;
        softTailSegments?: unknown; hardTailSegments?: unknown;
        summaryMaxTokens?: unknown;
        keepRecentSegments?: unknown;
        minSegmentsBetween?: unknown;
      } = {}) {
    const o = isRec(opts) ? opts : {};
    const softBps = o.softBps ?? COMPACTION_DEFAULT_SOFT_BPS;
    const hardBps = o.hardBps ?? COMPACTION_DEFAULT_HARD_BPS;
    const softTail = o.softTailSegments ??
      COMPACTION_DEFAULT_SOFT_TAIL_SEGMENTS;
    const hardTail = o.hardTailSegments ??
      COMPACTION_DEFAULT_HARD_TAIL_SEGMENTS;
    const summaryMax = o.summaryMaxTokens ??
      COMPACTION_DEFAULT_SUMMARY_MAX_TOKENS;
    const keepRecent = o.keepRecentSegments ??
      COMPACTION_DEFAULT_KEEP_RECENT_SEGMENTS;
    const minBetween = o.minSegmentsBetween ??
      COMPACTION_DEFAULT_MIN_SEGMENTS_BETWEEN;
    const bad = (m: string) => {
      throw new CompactionTriggerError(m);
    };
    if (!isRoute(route)) bad("unknown route");
    if (typeof providerRef !== "string" || !REF.test(providerRef) ||
        providerRef.includes("@"))
      bad("provider_ref must be an opaque slug ref");
    if (typeof modelRef !== "string" || !REF.test(modelRef) ||
        modelRef.includes("@"))
      bad("model_ref must be an opaque slug ref");
    if (!intOk(contextWindowTokens, 1, Number.MAX_SAFE_INTEGER))
      bad("context_window_tokens must be an int in range");
    if (!intOk(softBps, 1, 10000)) bad("soft_bps out of range");
    if (!intOk(hardBps, 1, COMPACTION_HARD_BPS_CAP))
      bad("hard_bps out of range");
    if ((softBps as number) >= (hardBps as number))
      bad("soft threshold must sit below hard");
    if (!intOk(softTail, 1, Number.MAX_SAFE_INTEGER))
      bad("soft_tail_segments out of range");
    if (!intOk(hardTail, 1, Number.MAX_SAFE_INTEGER))
      bad("hard_tail_segments out of range");
    if ((softTail as number) >= (hardTail as number))
      bad("soft tail threshold must sit below hard");
    if (!intOk(summaryMax, 1, Number.MAX_SAFE_INTEGER))
      bad("summary_max_tokens out of range");
    if (!intOk(keepRecent, 0, Number.MAX_SAFE_INTEGER))
      bad("keep_recent_segments out of range");
    if (!intOk(minBetween, 0, Number.MAX_SAFE_INTEGER))
      bad("min_segments_between out of range");
    this.route = route as BizRoute;
    this.providerRef = providerRef as string;
    this.modelRef = modelRef as string;
    this.window = contextWindowTokens as number;
    this.softBps = softBps as number;
    this.hardBps = hardBps as number;
    this.softTail = softTail as number;
    this.hardTail = hardTail as number;
    this.summaryMax = summaryMax as number;
    this.keepRecent = keepRecent as number;
    this.minBetween = minBetween as number;
  }

  get epoch() { return this.#epoch; }

  #record<T extends { reason: string }>(d: T): T {
    this.#decisions[d.reason] = (this.#decisions[d.reason] ?? 0) + 1;
    return d;
  }
  #base(allowed: boolean, reason: string, action: string) {
    return {
      allowed, reason, action, epoch: this.#epoch,
      route: this.route, spend_authorized: false,
      external_send_authorized: false,
      identities_included: false, sponsor_copy_included: false,
    };
  }
  #deny(reason: string) {
    return this.#record(this.#base(false, reason, "none"));
  }

  #validateSnapshot(raw: unknown): Snapshot {
    const s = exactShape(raw, SNAPSHOT_KEYS, "cache snapshot",
      CompactionTriggerError);
    const bad = (m: string) => {
      throw new CompactionTriggerError(m);
    };
    if (!isRoute(s.route)) bad("unknown route");
    for (const k of ["provider_ref", "model_ref"] as const)
      if (typeof s[k] !== "string" || !REF.test(s[k] as string) ||
          (s[k] as string).includes("@"))
        bad(`${k} must be an opaque slug ref`);
    for (const k of ["head_hash", "tail_hash"] as const)
      if (typeof s[k] !== "string" || !SHA.test(s[k] as string))
        bad(`${k} must be a sha256 hex digest`);
    if (!intOk(s.epoch, 0, Number.MAX_SAFE_INTEGER))
      bad("epoch out of range");
    for (const k of ["head_tokens", "tail_tokens", "tail_segments",
        "cache_read_tokens", "cache_write_tokens"] as const)
      if (s[k] !== null &&
          !intOk(s[k], 0, Number.MAX_SAFE_INTEGER))
        bad(`${k} out of range`);
    return s as unknown as Snapshot;
  }

  evaluate(raw: unknown) {
    const snap = this.#validateSnapshot(raw);
    if (snap.route !== this.route ||
        snap.provider_ref !== this.providerRef ||
        snap.model_ref !== this.modelRef)
      return this.#deny("route_pinned_denied");
    if (snap.epoch !== this.#epoch)
      return this.#deny("stale_epoch_denied");
    if (snap.head_tokens === null || snap.tail_tokens === null ||
        snap.tail_segments === null)
      return {
        ...this.#deny("usage_unknown_fail_closed"),
        cache_read_known: snap.cache_read_tokens !== null,
      };
    const total = snap.head_tokens + snap.tail_tokens;
    if (!Number.isSafeInteger(total))
      throw new CompactionTriggerError("token total overflow");
    for (const v of [snap.cache_read_tokens, snap.cache_write_tokens])
      if (v !== null && v > total)
        throw new CompactionTriggerError(
          "cache tokens cannot exceed total");
    // Exact integer cross-multiplication, never floats.
    const hard = BigInt(total) * 10000n >=
        BigInt(this.hardBps) * BigInt(this.window) ||
      snap.tail_segments >= this.hardTail;
    const soft = BigInt(total) * 10000n >=
        BigInt(this.softBps) * BigInt(this.window) ||
      snap.tail_segments >= this.softTail;
    const decision = {
      ...this.#base(true, "below_threshold", "none"),
      total_tokens: total,
      utilisation_bps: Number(
        (BigInt(total) * 10000n) / BigInt(this.window)),
      tail_segments: snap.tail_segments,
      cache_read_known: snap.cache_read_tokens !== null,
      thresholds_draft_default:
        this.softBps === COMPACTION_DEFAULT_SOFT_BPS &&
        this.hardBps === COMPACTION_DEFAULT_HARD_BPS,
      summary_requires_reservation: this.route === "pool",
    };
    if (hard) {
      decision.reason = "hard_threshold_reached";
      decision.action = "compact_required";
    } else if (soft) {
      if (this.#segmentsAtLast !== null &&
          snap.tail_segments - this.#segmentsAtLast <
            this.minBetween) {
        decision.reason = "soft_trigger_cooldown";
        decision.action = "none";
      } else {
        decision.reason = "soft_threshold_reached";
        decision.action = "compact_recommended";
      }
    }
    return this.#record(decision);
  }

  plan(rawSnapshot: unknown, rawSummary: unknown,
      force: unknown = false) {
    if (typeof force !== "boolean")
      throw new CompactionTriggerError("force must be a bool");
    const snap = this.#validateSnapshot(rawSnapshot);
    const summary = exactShape(rawSummary, SUMMARY_KEYS, "summary",
      CompactionTriggerError);
    if (this.#pending) return this.#deny("plan_already_pending");
    const verdict = this.evaluate(snap);
    if (!verdict.allowed) return verdict;
    if (verdict.action === "none" && !force)
      return this.#deny("compaction_not_triggered");
    const bad = (m: string) => {
      throw new CompactionTriggerError(m);
    };
    if (!intOk(summary.source_epoch, 0, Number.MAX_SAFE_INTEGER))
      bad("source_epoch out of range");
    for (const k of ["source_tail_hash", "summary_sha256"] as const)
      if (typeof summary[k] !== "string" ||
          !SHA.test(summary[k] as string))
        bad(`${k} must be a sha256 hex digest`);
    if (!intOk(summary.summary_tokens, 1, Number.MAX_SAFE_INTEGER))
      bad("summary_tokens out of range");
    if (!intOk(summary.summary_bytes, 1, Number.MAX_SAFE_INTEGER))
      bad("summary_bytes out of range");
    if (!intOk(summary.retained_tail_tokens, 0,
        Number.MAX_SAFE_INTEGER))
      bad("retained_tail_tokens out of range");
    for (const k of ["contains_sponsor_copy",
        "contains_personal_data"] as const)
      if (typeof summary[k] !== "boolean")
        bad(`${k} must be a bool`);
    if (summary.source_epoch !== this.#epoch)
      return this.#deny("stale_epoch_denied");
    if (summary.source_tail_hash !== snap.tail_hash)
      return this.#deny("stale_tail_hash_denied");
    if (summary.contains_sponsor_copy)
      return this.#deny("sponsor_copy_denied");
    if (summary.contains_personal_data)
      return this.#deny("personal_data_denied");
    if ((summary.summary_tokens as number) > this.summaryMax)
      return this.#deny("summary_too_large_denied");
    // evaluate() allowed => token counts are known ints.
    const tailTokens = snap.tail_tokens as number;
    const headTokens = snap.head_tokens as number;
    const tailSegments = snap.tail_segments as number;
    if ((summary.retained_tail_tokens as number) > tailTokens)
      return this.#deny("retained_exceeds_tail_denied");
    const before = headTokens + tailTokens;
    const after = headTokens + (summary.summary_tokens as number) +
      (summary.retained_tail_tokens as number);
    if (after >= before)
      return this.#deny("compaction_no_gain_denied");
    if (BigInt(after) * 10000n >=
        BigInt(this.hardBps) * BigInt(this.window))
      return this.#deny("compaction_insufficient_denied");
    const kept = Math.min(this.keepRecent, tailSegments);
    const plan = {
      ...this.#base(true, "compaction_planned",
        force ? "compact_forced" : verdict.action),
      from_epoch: this.#epoch, next_epoch: this.#epoch + 1,
      prev_head_hash: snap.head_hash,
      summary_sha256: summary.summary_sha256 as string,
      summary_tokens: summary.summary_tokens as number,
      summary_tail_index: 0,
      keep_recent_segments: kept,
      dropped_segments: tailSegments - kept,
      tokens_before: before, tokens_after_estimate: after,
      summary_route: this.route,
      summary_requires_reservation: this.route === "pool",
      executes: false,
    };
    this.#pending = {
      next_epoch: plan.next_epoch, tail_segments: tailSegments,
    };
    return this.#record(plan);
  }

  complete(nextEpoch: unknown) {
    if (!intOk(nextEpoch, 0, Number.MAX_SAFE_INTEGER))
      throw new CompactionTriggerError("next_epoch out of range");
    if (!this.#pending) return this.#deny("no_plan_pending");
    if (nextEpoch !== this.#pending.next_epoch)
      return this.#deny("stale_epoch_denied");
    this.#segmentsAtLast = this.#pending.tail_segments;
    this.#pending = null;
    this.#epoch = nextEpoch;
    return this.#record(
      this.#base(true, "compaction_completed", "none"));
  }

  aggregateReport() {
    return {
      route: this.route, epoch: this.#epoch,
      pending_plan: this.#pending !== null,
      decision_counts: Object.fromEntries(
        Object.entries(this.#decisions).sort()),
      identities_included: false,
      sponsor_copy_included: false,
      spend_authorized: false, external_send_authorized: false,
    };
  }
}

export function compactionConfigView() {
  return {
    routes: [...BIZ_ROUTES],
    default_soft_bps: COMPACTION_DEFAULT_SOFT_BPS,
    default_hard_bps: COMPACTION_DEFAULT_HARD_BPS,
    hard_bps_cap: COMPACTION_HARD_BPS_CAP,
    thresholds_draft_default: true,
    default_soft_tail_segments:
      COMPACTION_DEFAULT_SOFT_TAIL_SEGMENTS,
    default_hard_tail_segments:
      COMPACTION_DEFAULT_HARD_TAIL_SEGMENTS,
    default_summary_max_tokens:
      COMPACTION_DEFAULT_SUMMARY_MAX_TOKENS,
    default_keep_recent_segments:
      COMPACTION_DEFAULT_KEEP_RECENT_SEGMENTS,
    default_min_segments_between:
      COMPACTION_DEFAULT_MIN_SEGMENTS_BETWEEN,
    route_provider_model_pinned: true,
    summary_by_hash_and_counts_only: true,
    sponsor_copy_in_summary_denied: true,
    pool_summary_requires_reservation: true,
    unknown_usage_denies_fail_closed: true,
    executes: false,
  };
}
