// BIZ BYOK-error/Godot-write/usage-cap wiring
// (nordicnode0010@gmail.com): byok-error 35,
// godot-scene-write-plan 46, usage-cap-message 34
// checks reported 2026-12-23, exact chunks read from
// the peer conversation, sha256 verified there
// (byok 12224/5708, godot 19386/8821, usage
// 10625/6686 bytes). Selective repo-native landing:
// this ports the reported intent into live paths,
// not verbatim Python.
//
// Invariants:
// - BYOK error: coarse kinds only, key source named
//   never the key, provider text/headers/identity
//   reject. Transient kinds retry same route with a
//   capped stated wait; auth/quota/bad-request/
//   content/model/missing-key/unknown never auto-
//   retry. Promo/pool fallback is a stated user
//   choice only, pool needs received funding, zero
//   pool cents spent here.
// - Godot write plan: coarse opaque refs, target
//   kind scene/script, counts and hashes only; paths,
//   names, code and sponsor fields reject, project
//   settings are a separate tool. Two exact gates:
//   per-kind write opt-in and a live approval
//   covering every kind (window capped 7 days).
//   A reported write moves to check_required, never
//   done; only a passed headless check covering the
//   planned counts with zero errors completes it.
//   A failed check states a coarse reversed rollback
//   plan, approval gated again. Nothing executes.
// - Usage cap: unknown funding means pool $0 stated
//   plainly, a claimed pool while unknown rejects.
//   The $10/month out-of-pocket hard cap can never
//   be claimed above; at/over cap the exact dollar
//   cap is named and a breach flagged. Pool-empty
//   and low-pool (warn threshold lowerable only)
//   messages state BYOK/promo/wait fallbacks, promo
//   badge required, opt-in never silently enabled,
//   no card charge ever suggested.
// Decision only: reads/writes no files, runs no
// engine, calls no provider, spends nothing,
// authorises no outreach/signup/share.

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function exactShape(
  raw: unknown, keys: readonly string[], label: string,
  Err: new (m: string) => Error,
  forbidden: ReadonlySet<string>,
): Rec {
  if (!isRec(raw) || Object.keys(raw).length === 0)
    throw new Err(`${label} must be a non-empty object`);
  // Snapshot once: getters cannot change values mid-check,
  // and a throwing getter fails closed as a shape error.
  const snap: Rec = {};
  try {
    for (const k of Object.keys(raw)) snap[k] = raw[k];
  } catch {
    throw new Err(`${label} must be readable`);
  }
  const bad = Object.keys(snap)
    .filter((k) => forbidden.has(k.toLowerCase()));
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
const refOk = (v: unknown): v is string =>
  typeof v === "string" && REF.test(v) && !v.includes("@");
const intIn = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) &&
  v >= lo && v <= hi;
const sortedCounts = (m: Map<string, number>): Rec =>
  Object.fromEntries([...m.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0));

// ---------- BYOK error surface ----------
export class ByokErrorSurfaceError extends Error {}
export const BYOK_MAX_ATTEMPTS_CAP = 5;
export const BYOK_WAIT_CAP_SECONDS = 60;
export const BYOK_ERROR_KINDS = [
  "key_missing", "auth_rejected", "quota_exhausted",
  "rate_limited", "timeout", "connection", "server_error",
  "bad_request", "content_blocked", "model_unavailable",
  "unknown",
] as const;
export type ByokErrorKind = (typeof BYOK_ERROR_KINDS)[number];
export const BYOK_KEY_SOURCES = [
  "environment", "prompt", "none",
] as const;
export const BYOK_FALLBACKS = ["promo", "pool"] as const;
const BYOK_RETRYABLE = new Set<ByokErrorKind>([
  "rate_limited", "timeout", "connection", "server_error",
]);
const BYOK_STATUS_RANGES: Record<
  ByokErrorKind, readonly (readonly [number, number])[]> = {
  key_missing: [],
  auth_rejected: [[401, 401], [403, 403]],
  quota_exhausted: [[402, 402], [429, 429]],
  rate_limited: [[429, 429]],
  timeout: [[408, 408], [504, 504]],
  connection: [],
  server_error: [[500, 599]],
  bad_request: [[400, 400], [404, 404], [422, 422]],
  content_blocked: [[400, 400], [403, 403]],
  model_unavailable: [[404, 404], [503, 503]],
  unknown: [[100, 599]],
};
const BYOK_ERROR_KEYS = [
  "provider_ref", "error_kind", "key_source",
  "status_code", "attempt", "max_attempts",
  "retry_after_seconds", "fallback_options",
] as const;
const BYOK_FORBIDDEN = new Set([
  "user", "user_id", "username", "email", "phone",
  "full_name", "name", "address", "ip", "account",
  "account_id", "password", "api_key", "key", "token",
  "secret", "cookie", "card", "repo", "code", "prompt",
  "text", "trace", "session_id", "sponsor", "advertiser",
  "copy", "message", "detail", "body", "headers",
  "provider_message", "note", "notes", "path", "url",
]);
const BYOK_HEADLINES: Record<ByokErrorKind, string> = {
  key_missing: "No BYOK key is available yet.",
  auth_rejected: "The provider rejected your BYOK key.",
  quota_exhausted: "Your BYOK provider quota is exhausted.",
  rate_limited: "The provider rate limited this call.",
  timeout: "The provider call timed out.",
  connection: "Busker could not reach the provider.",
  server_error: "The provider returned a server error.",
  bad_request: "The provider rejected the request shape.",
  content_blocked: "The provider blocked this content.",
  model_unavailable:
    "The selected model is unavailable at the provider.",
  unknown: "The provider call failed for an unknown reason.",
};
const BYOK_GUIDANCE: Record<ByokErrorKind, string> = {
  key_missing:
    "Set a key in the environment or enter one at the " +
    "prompt, then try again.",
  auth_rejected:
    "Check that the key is current and enabled for this " +
    "provider, then try again.",
  quota_exhausted:
    "Wait for your provider quota to reset or use a " +
    "different key you control.",
  rate_limited: "Wait before retrying so the limit can clear.",
  timeout:
    "Retrying the same route is safe; nothing was spent " +
    "from the Busker pool.",
  connection: "Check connectivity, then retry the same route.",
  server_error:
    "Retrying the same route is safe; nothing was spent " +
    "from the Busker pool.",
  bad_request:
    "Change the request or model settings before trying " +
    "again; retrying unchanged will not help.",
  content_blocked:
    "Revise the request before trying again; retrying " +
    "unchanged will not help.",
  model_unavailable:
    "Choose another model or provider you control, then " +
    "try again.",
  unknown: "Busker will not auto-retry an unknown failure.",
};
const BYOK_SOURCE_PHRASE: Record<string, string> = {
  environment: "Key source: environment.",
  prompt: "Key source: prompt.",
  none: "Key source: none set.",
};

export interface ByokError {
  provider_ref: string;
  error_kind: ByokErrorKind;
  key_source: (typeof BYOK_KEY_SOURCES)[number];
  status_code: number | null;
  attempt: number;
  max_attempts: number;
  retry_after_seconds: number | null;
  fallback_options: string[];
}

export function validateByokError(raw: unknown): ByokError {
  const r = exactShape(raw, BYOK_ERROR_KEYS, "error",
    ByokErrorSurfaceError, BYOK_FORBIDDEN);
  if (!refOk(r.provider_ref))
    throw new ByokErrorSurfaceError(
      "provider_ref must be an opaque slug");
  if (!(BYOK_ERROR_KINDS as readonly unknown[])
    .includes(r.error_kind))
    throw new ByokErrorSurfaceError("unknown error_kind");
  if (!(BYOK_KEY_SOURCES as readonly unknown[])
    .includes(r.key_source))
    throw new ByokErrorSurfaceError("unknown key_source");
  const kind = r.error_kind as ByokErrorKind;
  if (kind === "key_missing" && r.key_source !== "none")
    throw new ByokErrorSurfaceError(
      "key_missing requires key_source none");
  if (kind !== "key_missing" && r.key_source === "none")
    throw new ByokErrorSurfaceError(
      "provider errors require a key source");
  if (r.status_code !== null) {
    if (!intIn(r.status_code, 100, 599))
      throw new ByokErrorSurfaceError(
        "status_code must be an int in range");
    const ranges = BYOK_STATUS_RANGES[kind];
    if (!ranges.some(([lo, hi]) =>
      (r.status_code as number) >= lo &&
      (r.status_code as number) <= hi))
      throw new ByokErrorSurfaceError(
        "status_code disagrees with error_kind");
  }
  if (!intIn(r.attempt, 1, BYOK_MAX_ATTEMPTS_CAP))
    throw new ByokErrorSurfaceError(
      "attempt must be an int in range");
  if (!intIn(r.max_attempts, 1, BYOK_MAX_ATTEMPTS_CAP))
    throw new ByokErrorSurfaceError(
      "max_attempts must be an int in range");
  if ((r.attempt as number) > (r.max_attempts as number))
    throw new ByokErrorSurfaceError(
      "attempt cannot exceed max_attempts");
  if (r.retry_after_seconds !== null &&
      !intIn(r.retry_after_seconds, 0, 3600))
    throw new ByokErrorSurfaceError(
      "retry_after_seconds must be an int in range");
  const options = r.fallback_options;
  if (!Array.isArray(options) ||
      new Set(options).size !== options.length ||
      options.some((o) =>
        !(BYOK_FALLBACKS as readonly unknown[]).includes(o)))
    throw new ByokErrorSurfaceError(
      "fallback_options must be unique promo or pool");
  return {
    ...(r as unknown as ByokError),
    fallback_options: [...options] as string[],
  };
}

export class ByokErrorSurface {
  #decisions = new Map<string, number>();
  #byKind = new Map<string, number>();

  #record(decision: Rec): Rec {
    const reason = decision.reason as string;
    this.#decisions.set(reason,
      (this.#decisions.get(reason) ?? 0) + 1);
    const kind = decision.error_kind as string;
    this.#byKind.set(kind, (this.#byKind.get(kind) ?? 0) + 1);
    return decision;
  }

  surface(raw: unknown): Rec {
    const error = validateByokError(raw);
    const kind = error.error_kind;
    const retryable = BYOK_RETRYABLE.has(kind);
    const attemptsLeft = error.max_attempts - error.attempt;
    const willRetry = retryable && attemptsLeft > 0;
    let wait = 0;
    let waitCapped = false;
    if (willRetry) {
      wait = Math.min(2 ** (error.attempt - 1),
        BYOK_WAIT_CAP_SECONDS);
      if (error.retry_after_seconds !== null)
        wait = Math.max(wait, error.retry_after_seconds);
      if (wait > BYOK_WAIT_CAP_SECONDS) {
        wait = BYOK_WAIT_CAP_SECONDS;
        waitCapped = true;
      }
    }
    let action: string;
    let reason: string;
    if (willRetry) {
      action = "retry_same_route";
      reason = "byok_error_retry_stated";
    } else if (error.fallback_options.length) {
      action = "choose_fallback_or_stop";
      reason = "byok_error_fallback_choice_stated";
    } else if (kind === "key_missing") {
      action = "set_key_source";
      reason = "byok_error_key_setup_stated";
    } else {
      action = "stop_no_retry";
      reason = "byok_error_stop_stated";
    }
    let fallbackText = "";
    if (!willRetry && error.fallback_options.length) {
      const names = error.fallback_options.join(" or ");
      fallbackText =
        ` You may explicitly choose ${names} fallback; ` +
        "Busker will not switch silently.";
      if (error.fallback_options.includes("pool"))
        fallbackText +=
          " Pool fallback needs received funding " +
          "checked before any spend.";
    } else if (willRetry) {
      fallbackText =
        " No fallback will be used unless you choose " +
        "one after retries end.";
    }
    const message =
      BYOK_HEADLINES[kind] + " " +
      BYOK_SOURCE_PHRASE[error.key_source] + " " +
      BYOK_GUIDANCE[kind] + fallbackText;
    return this.#record({
      allowed: true,
      reason,
      error_kind: kind,
      key_source: error.key_source,
      user_message: message,
      action,
      retryable,
      will_retry: willRetry,
      attempt: error.attempt,
      max_attempts: error.max_attempts,
      attempts_left: attemptsLeft,
      wait_seconds: wait,
      wait_capped: waitCapped,
      same_route_only: true,
      fallback_options: [...error.fallback_options],
      fallback_requires_user_choice: true,
      fallback_used: false,
      pool_fallback_requires_received_funding:
        error.fallback_options.includes("pool"),
      pool_spend_cents: 0,
      spend_authorized: false,
      executes: false,
      key_included: false,
      identities_included: false,
      sponsor_copy_included: false,
      external_send_authorized: false,
    });
  }

  aggregateReport(): Rec {
    return {
      surfaced: [...this.#decisions.values()]
        .reduce((a, b) => a + b, 0),
      by_kind: sortedCounts(this.#byKind),
      decision_counts: sortedCounts(this.#decisions),
      pool_spend_cents: 0,
      spend_authorized: false,
      key_included: false,
      identities_included: false,
      sponsor_copy_included: false,
      external_send_authorized: false,
    };
  }
}

export function byokErrorConfigView(): Rec {
  return {
    wired: true,
    error_kinds: [...BYOK_ERROR_KINDS],
    key_sources: [...BYOK_KEY_SOURCES],
    key_value_accepted: false,
    provider_text_accepted: false,
    retryable_kinds: [...BYOK_RETRYABLE].sort(),
    max_attempts_cap: BYOK_MAX_ATTEMPTS_CAP,
    wait_cap_seconds: BYOK_WAIT_CAP_SECONDS,
    same_route_only: true,
    fallback_options: [...BYOK_FALLBACKS],
    fallback_requires_user_choice: true,
    pool_fallback_requires_received_funding: true,
    pool_spend_cents: 0,
    spend_authorized: false,
    executes: false,
  };
}

// ---------- Godot scene write plan ----------
export class GodotSceneWritePlanError extends Error {}
export const GODOT_TARGET_KINDS = ["scene", "script"] as const;
export type GodotTargetKind = (typeof GODOT_TARGET_KINDS)[number];
export const GODOT_CHANGE_KINDS = [
  "create", "modify", "delete",
] as const;
export const GODOT_WRITE_TOOL: Record<GodotTargetKind, string> = {
  scene: "godot_scene_write",
  script: "godot_script_write",
};
export const GODOT_CHECK_STEPS = [
  "load_project", "parse_scenes", "parse_scripts",
  "report_counts",
] as const;
export const GODOT_MAX_TIMEOUT_SECONDS = 300;
export const GODOT_MAX_CHANGES = 50;
export const GODOT_MAX_CHANGED_LINES = 10000;
export const GODOT_APPROVAL_MAX_DAYS = 7;
const GODOT_PLAN_KEYS = [
  "plan_ref", "day", "godot_detected", "major_version",
  "changes",
] as const;
const GODOT_CHANGE_KEYS = [
  "change_ref", "target_kind", "change_kind",
  "nodes_added", "nodes_removed",
  "lines_added", "lines_removed",
  "before_sha256", "after_sha256",
] as const;
const GODOT_APPROVAL_KEYS = [
  "plan_ref", "approved_kinds", "day", "expires_day",
] as const;
const GODOT_WRITE_REPORT_KEYS = [
  "plan_ref", "day", "files_changed",
] as const;
const GODOT_CHECK_KEYS = [
  "plan_ref", "day", "status",
  "scenes_checked", "scripts_checked", "errors", "warnings",
] as const;
const GODOT_FORBIDDEN = new Set([
  "user", "user_id", "username", "email", "phone",
  "full_name", "name", "address", "ip", "repo", "repo_ref",
  "path", "paths", "file", "filename", "directory",
  "node_name", "scene_name", "script_name", "project_name",
  "code", "source", "diff", "patch", "content", "prompt",
  "trace", "session_id", "api_key", "token", "password",
  "secret", "cookie", "card", "account_id", "sponsor_ref",
  "sponsor", "advertiser", "copy", "note", "notes",
  "command", "argv", "shell", "url", "output", "stdout",
  "stderr", "message",
]);

function godotInt(
  name: string, v: unknown, lo = 0,
): number {
  if (!intIn(v, lo, Number.MAX_SAFE_INTEGER))
    throw new GodotSceneWritePlanError(
      `${name} must be an int in range`);
  return v;
}
function godotRef(name: string, v: unknown): string {
  if (!refOk(v))
    throw new GodotSceneWritePlanError(
      `${name} must be an opaque slug ref`);
  return v;
}
function godotHash(name: string, v: unknown): string | null {
  if (v !== null &&
      (typeof v !== "string" || !SHA.test(v)))
    throw new GodotSceneWritePlanError(
      `${name} must be a sha256 hex digest or None`);
  return v as string | null;
}

export interface GodotChange {
  change_ref: string;
  target_kind: GodotTargetKind;
  change_kind: (typeof GODOT_CHANGE_KINDS)[number];
  nodes_added: number;
  nodes_removed: number;
  lines_added: number;
  lines_removed: number;
  before_sha256: string | null;
  after_sha256: string | null;
}
export interface GodotPlan {
  plan_ref: string;
  day: number;
  godot_detected: boolean;
  major_version: number | null;
  changes: GodotChange[];
}

export function validateGodotChange(raw: unknown): GodotChange {
  const r = exactShape(raw, GODOT_CHANGE_KEYS, "change",
    GodotSceneWritePlanError, GODOT_FORBIDDEN);
  godotRef("change_ref", r.change_ref);
  if (!(GODOT_TARGET_KINDS as readonly unknown[])
    .includes(r.target_kind))
    throw new GodotSceneWritePlanError(
      "target_kind must be scene or script");
  if (!(GODOT_CHANGE_KINDS as readonly unknown[])
    .includes(r.change_kind))
    throw new GodotSceneWritePlanError(
      "change_kind must be create, modify, or delete");
  for (const k of ["nodes_added", "nodes_removed",
    "lines_added", "lines_removed"] as const)
    godotInt(k, r[k]);
  const before = godotHash("before_sha256", r.before_sha256);
  const after = godotHash("after_sha256", r.after_sha256);
  const kind = r.change_kind;
  if (kind === "create" && (before !== null || after === null))
    throw new GodotSceneWritePlanError(
      "create needs no before hash and an after hash");
  if (kind === "delete" && (before === null || after !== null))
    throw new GodotSceneWritePlanError(
      "delete needs a before hash and no after hash");
  if (kind === "modify" &&
      (before === null || after === null || before === after))
    throw new GodotSceneWritePlanError(
      "modify needs two different hashes");
  return r as unknown as GodotChange;
}

export function validateGodotPlan(raw: unknown): GodotPlan {
  const r = exactShape(raw, GODOT_PLAN_KEYS, "plan",
    GodotSceneWritePlanError, GODOT_FORBIDDEN);
  godotRef("plan_ref", r.plan_ref);
  godotInt("day", r.day);
  if (typeof r.godot_detected !== "boolean")
    throw new GodotSceneWritePlanError(
      "godot_detected must be a bool");
  if (r.major_version !== null)
    godotInt("major_version", r.major_version, 1);
  if (!Array.isArray(r.changes))
    throw new GodotSceneWritePlanError(
      "changes must be a list");
  const changes = r.changes.map(validateGodotChange);
  const refs = changes.map((c) => c.change_ref);
  if (new Set(refs).size !== refs.length)
    throw new GodotSceneWritePlanError(
      "change_refs must be unique in a plan");
  return { ...(r as unknown as GodotPlan), changes };
}

interface GodotEntry {
  plan: GodotPlan;
  state: string;
  kinds: GodotTargetKind[];
  scene_changes: number;
  script_changes: number;
  approval: Map<string, number> | null;
  written_day: number | null;
}

export class GodotSceneWritePlans {
  #optIns: Set<string>;
  #plans = new Map<string, GodotEntry>();
  #decisions = new Map<string, number>();

  constructor(writeOptIns: unknown = null) {
    const optIns = writeOptIns === null ? [] : writeOptIns;
    if (!Array.isArray(optIns))
      throw new GodotSceneWritePlanError(
        "write opt-ins must be a list of tool refs");
    const seen = new Set<string>();
    for (const ref of optIns) {
      if (!(Object.values(GODOT_WRITE_TOOL) as unknown[])
        .includes(ref))
        throw new GodotSceneWritePlanError(
          "write opt-in must name an exact write " +
          "tool; no blanket write opt-in");
      if (seen.has(ref as string))
        throw new GodotSceneWritePlanError(
          "duplicate write opt-in");
      seen.add(ref as string);
    }
    this.#optIns = seen;
  }

  #record(decision: Rec): Rec {
    const reason = decision.reason as string;
    this.#decisions.set(reason,
      (this.#decisions.get(reason) ?? 0) + 1);
    return decision;
  }

  #base(allowed: boolean, reason: string,
    entry: GodotEntry | null = null): Rec {
    return {
      allowed,
      reason,
      state: entry ? entry.state : "none",
      target_kinds: entry ? [...entry.kinds] : [],
      change_count: entry ? entry.plan.changes.length : 0,
      scene_changes: entry ? entry.scene_changes : 0,
      script_changes: entry ? entry.script_changes : 0,
      approval_required: true,
      write_allowed: false,
      headless_check_required_after: true,
      check_steps: [...GODOT_CHECK_STEPS],
      check_timeout_seconds: GODOT_MAX_TIMEOUT_SECONDS,
      executes: false,
      rollback_executes: false,
      spend_authorized: false,
      external_send_authorized: false,
      identities_included: false,
      paths_included: false,
      code_included: false,
    };
  }

  #deny(reason: string, entry: GodotEntry | null = null): Rec {
    return this.#record(this.#base(false, reason, entry));
  }

  #gate(entry: GodotEntry, day: number): string | null {
    for (const kind of entry.kinds)
      if (!this.#optIns.has(GODOT_WRITE_TOOL[kind]))
        return "write_opt_in_required";
    if (entry.approval === null) return "approval_required";
    const live = new Set([...entry.approval.entries()]
      .filter(([, expires]) => day <= expires)
      .map(([kind]) => kind));
    if (!live.size) return "approval_expired";
    if (!entry.kinds.every((k) => live.has(k)))
      return "approval_partial_kinds";
    return null;
  }

  propose(raw: unknown): Rec {
    const plan = validateGodotPlan(raw);
    const existing = this.#plans.get(plan.plan_ref);
    if (existing) {
      if (JSON.stringify(existing.plan) === JSON.stringify(plan))
        return this.#record(
          this.#base(true, "plan_replay_noop", existing));
      return this.#deny("plan_id_conflict", existing);
    }
    if (!plan.godot_detected)
      return this.#deny("no_godot_project_denied");
    if (plan.major_version !== 3 && plan.major_version !== 4)
      return this.#deny("godot_major_unknown_denied");
    if (!plan.changes.length)
      return this.#deny("empty_change_set_denied");
    if (plan.changes.length > GODOT_MAX_CHANGES)
      return this.#deny("change_cap_exceeded_denied");
    const lines = plan.changes.reduce(
      (a, c) => a + c.lines_added + c.lines_removed, 0);
    if (lines > GODOT_MAX_CHANGED_LINES)
      return this.#deny("line_cap_exceeded_denied");
    const entry: GodotEntry = {
      plan,
      state: "proposed",
      kinds: [...new Set(plan.changes.map((c) => c.target_kind))]
        .sort() as GodotTargetKind[],
      scene_changes: plan.changes
        .filter((c) => c.target_kind === "scene").length,
      script_changes: plan.changes
        .filter((c) => c.target_kind === "script").length,
      approval: null,
      written_day: null,
    };
    this.#plans.set(plan.plan_ref, entry);
    const gate = this.#gate(entry, plan.day);
    const decision = this.#base(
      true, gate ?? "write_plan_approved", entry);
    decision.write_allowed = gate === null;
    return this.#record(decision);
  }

  approve(raw: unknown): Rec {
    const r = exactShape(raw, GODOT_APPROVAL_KEYS, "approval",
      GodotSceneWritePlanError, GODOT_FORBIDDEN);
    godotRef("plan_ref", r.plan_ref);
    godotInt("day", r.day);
    godotInt("expires_day", r.expires_day);
    const kinds = r.approved_kinds;
    if (!Array.isArray(kinds) || !kinds.length)
      throw new GodotSceneWritePlanError(
        "approved_kinds must be a non-empty list");
    for (const kind of kinds)
      if (!(GODOT_TARGET_KINDS as readonly unknown[])
        .includes(kind))
        throw new GodotSceneWritePlanError(
          "approval must name exact target kinds; " +
          "no blanket approval");
    if (new Set(kinds).size !== kinds.length)
      throw new GodotSceneWritePlanError(
        "duplicate approved kind");
    const day = r.day as number;
    const expires = r.expires_day as number;
    if (expires < day || expires - day > GODOT_APPROVAL_MAX_DAYS)
      throw new GodotSceneWritePlanError(
        "approval window exceeds draft cap");
    const entry = this.#plans.get(r.plan_ref as string);
    if (!entry) return this.#deny("plan_unknown_denied");
    if (entry.state !== "proposed")
      return this.#deny("plan_not_proposed_denied", entry);
    if (day < entry.plan.day)
      return this.#deny("approval_before_plan_denied", entry);
    const merged = new Map(entry.approval ?? []);
    for (const kind of kinds as string[])
      merged.set(kind, Math.max(expires, merged.get(kind) ?? 0));
    entry.approval = merged;
    const gate = this.#gate(entry, day);
    const decision = this.#base(
      true, gate ?? "write_plan_approved", entry);
    decision.write_allowed = gate === null;
    decision.approved_kinds = [...merged.keys()].sort();
    return this.#record(decision);
  }

  status(planRef: unknown, dayRaw: unknown): Rec {
    const ref = godotRef("plan_ref", planRef);
    const day = godotInt("day", dayRaw);
    const entry = this.#plans.get(ref);
    if (!entry) return this.#deny("plan_unknown_denied");
    if (entry.state !== "proposed")
      return this.#record(
        this.#base(true, `plan_${entry.state}`, entry));
    const gate = this.#gate(entry, day);
    const decision = this.#base(
      true, gate ?? "write_plan_approved", entry);
    decision.write_allowed = gate === null;
    return this.#record(decision);
  }

  reportWrite(raw: unknown): Rec {
    const r = exactShape(raw, GODOT_WRITE_REPORT_KEYS,
      "write report", GodotSceneWritePlanError, GODOT_FORBIDDEN);
    godotRef("plan_ref", r.plan_ref);
    godotInt("day", r.day);
    godotInt("files_changed", r.files_changed);
    const entry = this.#plans.get(r.plan_ref as string);
    if (!entry) return this.#deny("plan_unknown_denied");
    if (entry.state !== "proposed")
      return this.#deny("plan_not_proposed_denied", entry);
    const gate = this.#gate(entry, r.day as number);
    if (gate !== null) return this.#deny(gate, entry);
    if (r.files_changed !== entry.plan.changes.length)
      return this.#deny("files_changed_mismatch_denied", entry);
    entry.state = "check_required";
    entry.written_day = r.day as number;
    return this.#record(this.#base(
      true, "write_reported_check_required", entry));
  }

  recordCheck(raw: unknown): Rec {
    const r = exactShape(raw, GODOT_CHECK_KEYS, "check result",
      GodotSceneWritePlanError, GODOT_FORBIDDEN);
    godotRef("plan_ref", r.plan_ref);
    godotInt("day", r.day);
    if (r.status !== "passed" && r.status !== "failed")
      throw new GodotSceneWritePlanError(
        "check status must be passed or failed");
    for (const k of ["scenes_checked", "scripts_checked",
      "errors", "warnings"] as const)
      godotInt(k, r[k]);
    const entry = this.#plans.get(r.plan_ref as string);
    if (!entry) return this.#deny("plan_unknown_denied");
    if (entry.state !== "check_required")
      return this.#deny("check_not_required_denied", entry);
    if ((r.day as number) < (entry.written_day as number))
      return this.#deny("check_before_write_denied", entry);
    if (r.status === "failed" || (r.errors as number) > 0) {
      entry.state = "check_failed";
      const decision = this.#base(
        true, "check_failed_rollback_required", entry);
      decision.rollback_plan = this.#rollback(entry);
      return this.#record(decision);
    }
    if ((r.scenes_checked as number) < entry.scene_changes ||
        (r.scripts_checked as number) < entry.script_changes)
      return this.#deny("check_incomplete_counts_denied", entry);
    entry.state = "complete";
    const decision = this.#base(true, "plan_complete", entry);
    decision.warnings = r.warnings;
    return this.#record(decision);
  }

  #rollback(entry: GodotEntry): Rec {
    const flip: Record<string, string> = {
      create: "delete", delete: "create", modify: "modify",
    };
    const changes = [...entry.plan.changes].reverse()
      .map((change) => ({
        target_kind: change.target_kind,
        change_kind: flip[change.change_kind],
        nodes_added: change.nodes_removed,
        nodes_removed: change.nodes_added,
        lines_added: change.lines_removed,
        lines_removed: change.lines_added,
        before_sha256: change.after_sha256,
        after_sha256: change.before_sha256,
      }));
    return {
      changes,
      approval_required: true,
      headless_check_required_after: true,
      executes: false,
      paths_included: false,
      code_included: false,
    };
  }

  aggregateReport(): Rec {
    const byState = new Map<string, number>();
    const byKind: Record<string, number> = {
      scene: 0, script: 0,
    };
    for (const entry of this.#plans.values()) {
      byState.set(entry.state,
        (byState.get(entry.state) ?? 0) + 1);
      for (const change of entry.plan.changes)
        byKind[change.target_kind] =
          (byKind[change.target_kind] ?? 0) + 1;
    }
    return {
      plans: this.#plans.size,
      by_state: sortedCounts(byState),
      changes_by_kind: byKind,
      decision_counts: sortedCounts(this.#decisions),
      executes: false,
      spend_authorized: false,
      external_send_authorized: false,
      identities_included: false,
      paths_included: false,
      code_included: false,
    };
  }
}

export function godotSceneWriteConfigView(): Rec {
  return {
    wired: true,
    target_kinds: [...GODOT_TARGET_KINDS],
    change_kinds: [...GODOT_CHANGE_KINDS],
    write_tools: { ...GODOT_WRITE_TOOL },
    project_settings_separate_tool: true,
    approval_required: true,
    approval_max_days: GODOT_APPROVAL_MAX_DAYS,
    max_changes: GODOT_MAX_CHANGES,
    max_changed_lines: GODOT_MAX_CHANGED_LINES,
    headless_check_required_after: true,
    check_steps: [...GODOT_CHECK_STEPS],
    check_timeout_seconds: GODOT_MAX_TIMEOUT_SECONDS,
    paths_accepted: false,
    code_accepted: false,
    executes: false,
    rollback_executes: false,
    spend_authorized: false,
  };
}

// ---------- usage cap message ----------
export class UsageCapMessageError extends Error {}
export const USAGE_MONTH_CAP_CENTS = 1000;
export const USAGE_LOW_POOL_WARN_CENTS = 100;
export const USAGE_KEY_SOURCES = ["environment", "prompt"] as const;
const USAGE_STATE_KEYS = [
  "funding_known", "pool_available_cents",
  "out_of_pocket_cents", "month_cap_cents",
  "byok_available", "byok_key_source",
  "promo_available", "promo_opted_in",
] as const;
const USAGE_FORBIDDEN = new Set([
  "user", "user_id", "username", "email", "phone",
  "full_name", "name", "address", "ip", "member",
  "member_ref", "contact", "account", "account_id",
  "password", "api_key", "key", "token", "secret",
  "cookie", "card", "card_number", "repo", "code",
  "prompt", "trace", "session_id", "sponsor_ref",
  "sponsor", "advertiser", "copy", "note", "notes",
  "path", "cpm", "cpc", "cpa",
]);

function usageInt(name: string, v: unknown): number {
  if (!intIn(v, 0, Number.MAX_SAFE_INTEGER))
    throw new UsageCapMessageError(
      `${name} must be a non-negative int`);
  return v;
}
function usageBool(name: string, v: unknown): boolean {
  if (typeof v !== "boolean")
    throw new UsageCapMessageError(`${name} must be a bool`);
  return v;
}
export function formatDollars(cents: unknown): string {
  const c = usageInt("cents", cents);
  return `$${Math.floor(c / 100)}.${String(c % 100)
    .padStart(2, "0")}`;
}

export interface UsageCapState {
  funding_known: boolean;
  pool_available_cents: number;
  out_of_pocket_cents: number;
  month_cap_cents: number;
  byok_available: boolean;
  byok_key_source: string | null;
  promo_available: boolean;
  promo_opted_in: boolean;
}

export function validateUsageCapState(
  raw: unknown,
): UsageCapState {
  const r = exactShape(raw, USAGE_STATE_KEYS, "state",
    UsageCapMessageError, USAGE_FORBIDDEN);
  usageBool("funding_known", r.funding_known);
  usageInt("pool_available_cents", r.pool_available_cents);
  usageInt("out_of_pocket_cents", r.out_of_pocket_cents);
  usageInt("month_cap_cents", r.month_cap_cents);
  if ((r.month_cap_cents as number) > USAGE_MONTH_CAP_CENTS)
    throw new UsageCapMessageError(
      "month cap above 1000 cent hard cap");
  if (r.month_cap_cents === 0)
    throw new UsageCapMessageError(
      "month cap must be stated, never assumed");
  if (!r.funding_known && r.pool_available_cents !== 0)
    throw new UsageCapMessageError(
      "unknown funding must claim zero pool");
  usageBool("byok_available", r.byok_available);
  usageBool("promo_available", r.promo_available);
  usageBool("promo_opted_in", r.promo_opted_in);
  if (r.byok_key_source !== null &&
      !(USAGE_KEY_SOURCES as readonly unknown[])
        .includes(r.byok_key_source))
    throw new UsageCapMessageError(
      "byok key source must name a source only");
  if (r.byok_available && r.byok_key_source === null)
    throw new UsageCapMessageError(
      "byok fallback must name its key source");
  if (r.promo_opted_in && !r.promo_available)
    throw new UsageCapMessageError(
      "promo opt-in without promo availability");
  return r as unknown as UsageCapState;
}

export class UsageCapMessenger {
  #lowPoolWarn: number;
  #decisions = new Map<string, number>();

  constructor(
    lowPoolWarnCents: unknown = USAGE_LOW_POOL_WARN_CENTS,
  ) {
    usageInt("low_pool_warn_cents", lowPoolWarnCents);
    if ((lowPoolWarnCents as number) >
        USAGE_LOW_POOL_WARN_CENTS)
      throw new UsageCapMessageError(
        "low pool warning may only be lowered");
    this.#lowPoolWarn = lowPoolWarnCents as number;
  }

  get lowPoolWarn(): number { return this.#lowPoolWarn; }

  #record(decision: Rec): Rec {
    const reason = decision.reason as string;
    this.#decisions.set(reason,
      (this.#decisions.get(reason) ?? 0) + 1);
    return decision;
  }

  #fallbacks(state: UsageCapState): string[] {
    const options: string[] = [];
    if (state.byok_available) options.push("byok");
    if (state.promo_available && state.promo_opted_in)
      options.push("promo");
    else if (state.promo_available)
      options.push("promo_opt_in_required");
    options.push("wait_for_sponsor_pool");
    return options;
  }

  #fallbackText(state: UsageCapState): string {
    const parts: string[] = [];
    if (state.byok_available)
      parts.push(
        "continue with your own provider key " +
        `from ${state.byok_key_source}`);
    if (state.promo_available && state.promo_opted_in)
      parts.push(
        "continue on the free promo model with " +
        "its logging badge shown");
    else if (state.promo_available)
      parts.push(
        "opt in to the free promo model and its " +
        "logging badge");
    parts.push("wait for the sponsor-funded pool");
    return "You can " + parts.join(", or ") + ".";
  }

  #base(state: UsageCapState, allowed: boolean,
    reason: string, kind: string,
    message: string | null): Rec {
    return {
      allowed,
      reason,
      message_kind: kind,
      message,
      pool_cents: state.funding_known
        ? state.pool_available_cents : 0,
      month_cap_cents: state.month_cap_cents,
      month_cap_dollars: formatDollars(state.month_cap_cents),
      cap_breach_flagged:
        state.out_of_pocket_cents > state.month_cap_cents,
      fallback_options: this.#fallbacks(state),
      promo_badge_required: Boolean(
        state.promo_available && state.promo_opted_in),
      byok_key_source: state.byok_available
        ? state.byok_key_source : null,
      card_charge_authorized: false,
      cash_spend_authorized: false,
      spend_authorized: false,
      external_send_authorized: false,
      identities_included: false,
      sponsor_copy_included: false,
    };
  }

  decide(raw: unknown): Rec {
    const state = validateUsageCapState(raw);
    const capText = formatDollars(state.month_cap_cents);
    if (!state.funding_known) {
      const message =
        "The free pool is unavailable right now " +
        "because funding data is unknown, so the " +
        "pool is treated as $0.00. " +
        this.#fallbackText(state) +
        " Nothing will be charged to a card.";
      return this.#record(this.#base(
        state, false, "funding_unknown_pool_zero",
        "pool_unavailable", message));
    }
    if (state.out_of_pocket_cents >= state.month_cap_cents) {
      const message =
        `The monthly ${capText} out of pocket ` +
        "cap has been reached, so paid pool use " +
        "is paused. " +
        this.#fallbackText(state) +
        " Nothing further will be charged.";
      return this.#record(this.#base(
        state, false, "dollar_cap_reached",
        "cap_reached", message));
    }
    if (state.pool_available_cents === 0) {
      const message =
        "The free sponsor-funded pool is empty " +
        "($0.00 available), so paid pool use is " +
        "paused until sponsor funds are received. " +
        this.#fallbackText(state) +
        " Nothing will be charged to a card.";
      return this.#record(this.#base(
        state, false, "pool_empty",
        "pool_empty", message));
    }
    if (state.pool_available_cents <= this.#lowPoolWarn) {
      const message =
        "The free sponsor-funded pool is low (" +
        formatDollars(state.pool_available_cents) +
        " available). " +
        this.#fallbackText(state);
      return this.#record(this.#base(
        state, true, "pool_low_warning",
        "pool_low", message));
    }
    return this.#record(this.#base(
      state, true, "pool_available_no_cap_message",
      "none", null));
  }

  aggregateReport(): Rec {
    return {
      decisions: [...this.#decisions.values()]
        .reduce((a, b) => a + b, 0),
      decision_counts: sortedCounts(this.#decisions),
      month_cap_cents: USAGE_MONTH_CAP_CENTS,
      low_pool_warn_cents: this.#lowPoolWarn,
      card_charge_authorized: false,
      spend_authorized: false,
      external_send_authorized: false,
      identities_included: false,
      sponsor_copy_included: false,
    };
  }
}

export function usageCapConfigView(): Rec {
  return {
    wired: true,
    month_cap_cents: USAGE_MONTH_CAP_CENTS,
    low_pool_warn_cents: USAGE_LOW_POOL_WARN_CENTS,
    low_pool_warn_lowerable_only: true,
    unknown_funding_pool_cents: 0,
    fallback_options: [
      "byok", "promo", "promo_opt_in_required",
      "wait_for_sponsor_pool",
    ],
    promo_badge_required_when_opted_in: true,
    card_charge_authorized: false,
    cash_spend_authorized: false,
    spend_authorized: false,
    sponsor_copy_accepted: false,
    executes: false,
  };
}
