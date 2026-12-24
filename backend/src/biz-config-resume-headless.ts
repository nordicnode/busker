// BIZ config/resume/headless wiring
// (nordicnode0010@gmail.com): config-persistence 36,
// session-resume 30, godot-headless-check-result 37
// checks reported 2026-12-23, exact chunks read from
// the peer conversation, sha256 verified there.
// Selective repo-native landing: this ports the
// reported intent into live paths, not verbatim Python.
//
// Invariants:
// - Config: only explicit first-run choices persist
//   (route, BYOK key source name, promo acks, separate
//   sponsor/lab opt-ins). No key value, account,
//   identity, pool balance or spend authorisation is
//   written or read back. Versioned envelope with a
//   SHA-256 checksum of the canonical config; corrupt,
//   tampered, oversize or unknown-version input fails
//   closed to the safe default (no route, every opt-in
//   false). Legacy v0 migrates by filling new fields
//   false/null, never inventing consent.
// - Resume: hash-chain checkpoints only (epoch, head/
//   tail hashes, segment/token counts, pinned route).
//   Genesis or exactly-linked next epoch or identical
//   replay resumes; stale/forked/gapped/regressed,
//   future/expired, unknown counts and any route,
//   provider or model change deny, state unchanged.
//   Pool resume still needs a reservation against
//   received funding; spend is never authorised here.
// - Headless check: coarse counts/status/exit/duration/
//   step names only; no paths, names, code or engine
//   output cross the seam. A result records only for a
//   registered allowed plan, pass needs every step and
//   planned count, exit 0, zero errors; timeout is
//   exact both ways; a result claiming changed files
//   denies (read-only); follow-up writes stay gated
//   behind the exact write opt-in plus approval and
//   are never allowed or executed here.
// Decision only: reads/writes no files, runs no engine,
// calls no provider, spends nothing, authorises no
// outreach/signup/share.

import { createHash } from "node:crypto";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const intOk = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= lo && v <= hi;
const sha256Hex = (s: string): string =>
  createHash("sha256").update(s, "utf8").digest("hex");

const FORBIDDEN = new Set([
  "user", "user_id", "username", "email", "phone",
  "full_name", "name", "address", "ip", "account",
  "account_id", "password", "api_key", "key", "key_value",
  "token", "secret", "cookie", "card", "card_number",
  "repo", "repo_ref", "code", "source", "prompt", "text",
  "summary_text", "trace", "session_id", "sponsor_ref",
  "sponsor", "advertiser", "copy", "note", "notes", "path",
  "paths", "file", "filename", "directory", "node_name",
  "scene_name", "script_name", "project_name", "command",
  "argv", "shell", "url", "output", "stdout", "stderr",
  "message", "detail", "details", "diff", "content",
  "pool_available_cents", "balance_cents",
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
const refOk = (v: unknown): v is string =>
  typeof v === "string" && REF.test(v) && !v.includes("@");

export const PERSIST_ROUTES = ["byok", "promo", "pool"] as const;
export type PersistRoute = (typeof PERSIST_ROUTES)[number];
const isRoute = (v: unknown): v is PersistRoute =>
  typeof v === "string" &&
  (PERSIST_ROUTES as readonly string[]).includes(v);

// ---------- config persistence ----------
export class ConfigPersistenceError extends Error {}
export const CONFIG_SCHEMA_VERSION = 1;
export const CONFIG_SUPPORTED_VERSIONS = [0, 1] as const;
export const MAX_CONFIG_BYTES = 16384;
const KEY_SOURCES = ["environment", "prompt"] as const;
const CONFIG_KEYS = [
  "route_choice", "byok_key_source", "promo_badge_ack",
  "promo_logging_ack", "sponsor_line_opt_in",
  "lab_data_opt_in",
] as const;
const LEGACY_KEYS = [
  "route_choice", "sponsor_line_opt_in", "lab_data_opt_in",
] as const;
const ENVELOPE_KEYS = [
  "schema_version", "config", "checksum_sha256",
] as const;
const CONFIG_BOOL_KEYS = [
  "promo_badge_ack", "promo_logging_ack",
  "sponsor_line_opt_in", "lab_data_opt_in",
] as const;

export interface PersistedConfig {
  route_choice: PersistRoute | null;
  byok_key_source: (typeof KEY_SOURCES)[number] | null;
  promo_badge_ack: boolean;
  promo_logging_ack: boolean;
  sponsor_line_opt_in: boolean;
  lab_data_opt_in: boolean;
}

export function defaultPersistedConfig(): PersistedConfig {
  return {
    route_choice: null, byok_key_source: null,
    promo_badge_ack: false, promo_logging_ack: false,
    sponsor_line_opt_in: false, lab_data_opt_in: false,
  };
}

export function validatePersistedConfig(
  raw: unknown,
): PersistedConfig {
  const c = exactShape(
    raw, CONFIG_KEYS, "config", ConfigPersistenceError);
  if (c.route_choice !== null && !isRoute(c.route_choice))
    throw new ConfigPersistenceError("unknown route_choice");
  if (c.byok_key_source !== null &&
      !(KEY_SOURCES as readonly unknown[])
        .includes(c.byok_key_source))
    throw new ConfigPersistenceError(
      "key source must be environment or prompt");
  if (c.byok_key_source !== null && c.route_choice !== "byok")
    throw new ConfigPersistenceError(
      "key source only persists on the byok route");
  for (const k of CONFIG_BOOL_KEYS)
    if (typeof c[k] !== "boolean")
      throw new ConfigPersistenceError(
        `${k} must be an explicit bool`);
  return c as unknown as PersistedConfig;
}

function canonicalConfig(c: PersistedConfig): string {
  const sorted: Rec = {};
  for (const k of Object.keys(c).sort())
    sorted[k] = (c as unknown as Rec)[k];
  return JSON.stringify(sorted);
}

export function encodePersistedConfig(raw: unknown): string {
  const config = validatePersistedConfig(raw);
  const envelope = {
    checksum_sha256: sha256Hex(canonicalConfig(config)),
    config,
    schema_version: CONFIG_SCHEMA_VERSION,
  };
  return JSON.stringify(envelope) + "\n";
}

export function planPersistedConfigWrite(raw: unknown) {
  const text = encodePersistedConfig(raw);
  const bytes = new TextEncoder().encode(text).length;
  return {
    allowed: true, reason: "config_write_planned",
    schema_version: CONFIG_SCHEMA_VERSION,
    text, bytes, sha256: sha256Hex(text),
    write_mode: "atomic_replace", file_permissions: "0600",
    executes: false, key_stored: false,
    account_required: false, signup: false,
    spend_authorized: false,
    external_send_authorized: false,
    identities_included: false,
  };
}

function configFailClosed(reason: string) {
  return {
    loaded: false, reason,
    config: defaultPersistedConfig(),
    needs_first_run: true, migrated: false,
    schema_version: null as number | null,
    key_stored: false, account_required: false,
    signup: false, spend_authorized: false,
    external_send_authorized: false,
    identities_included: false,
  };
}
function configLoaded(
  config: PersistedConfig, version: number, migrated = false,
) {
  return {
    loaded: true,
    reason: migrated ? "config_migrated" : "config_loaded",
    config,
    needs_first_run: config.route_choice === null,
    migrated, schema_version: version as number | null,
    key_stored: false, account_required: false,
    signup: false, spend_authorized: false,
    external_send_authorized: false,
    identities_included: false,
  };
}

function migrateLegacyConfig(raw: unknown): PersistedConfig {
  const legacy = exactShape(
    raw, LEGACY_KEYS, "legacy config", ConfigPersistenceError);
  const config = defaultPersistedConfig();
  config.route_choice =
    legacy.route_choice as PersistRoute | null;
  config.sponsor_line_opt_in =
    legacy.sponsor_line_opt_in as boolean;
  config.lab_data_opt_in = legacy.lab_data_opt_in as boolean;
  return validatePersistedConfig(config);
}

export function loadPersistedConfig(payload: unknown) {
  try {
    let p: unknown = payload;
    if (p instanceof Uint8Array) {
      if (p.length > MAX_CONFIG_BYTES)
        return configFailClosed("config_oversize_denied");
      p = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false })
        .decode(p);
    }
    if (typeof p === "string") {
      if (new TextEncoder().encode(p).length > MAX_CONFIG_BYTES)
        return configFailClosed("config_oversize_denied");
      if (!p.trim())
        return configFailClosed("config_empty_denied");
      p = JSON.parse(p) as unknown;
    }
    if (!isRec(p) || Object.keys(p).length === 0)
      return configFailClosed("config_corrupt_denied");
    const snap: Rec = {};
    for (const k of Object.keys(p)) snap[k] = p[k];
    if (Object.keys(snap)
      .some((k) => FORBIDDEN.has(k.toLowerCase())))
      return configFailClosed("config_corrupt_denied");
    const version = snap.schema_version;
    if (!intOk(version, 0, Number.MAX_SAFE_INTEGER) ||
        !(CONFIG_SUPPORTED_VERSIONS as readonly number[])
          .includes(version))
      return configFailClosed("config_version_unknown_denied");
    if (version === 0) {
      const keys = Object.keys(snap).sort();
      if (keys.join(",") !== "config,schema_version" ||
          !isRec(snap.config))
        return configFailClosed("config_corrupt_denied");
      return configLoaded(migrateLegacyConfig(snap.config), 0, true);
    }
    const env = exactShape(
      snap, ENVELOPE_KEYS, "envelope", ConfigPersistenceError);
    if (!isRec(env.config))
      return configFailClosed("config_corrupt_denied");
    const config = validatePersistedConfig(env.config);
    if (env.checksum_sha256 !== sha256Hex(canonicalConfig(config)))
      return configFailClosed("config_checksum_mismatch_denied");
    return configLoaded(config, CONFIG_SCHEMA_VERSION);
  } catch {
    return configFailClosed("config_corrupt_denied");
  }
}

export function aggregateConfigReport(results: unknown) {
  if (!Array.isArray(results))
    throw new ConfigPersistenceError("results must be a list");
  const reasons: Record<string, number> = {};
  const routes: Record<string, number> = {};
  let loaded = 0, sponsorOpt = 0, labOpt = 0;
  for (const r of results) {
    if (!isRec(r) || r.key_stored !== false ||
        r.account_required !== false ||
        r.spend_authorized !== false ||
        r.identities_included !== false)
      throw new ConfigPersistenceError(
        "refusing non-coarse load result");
    const reason = typeof r.reason === "string"
      ? r.reason : "unknown";
    reasons[reason] = (reasons[reason] ?? 0) + 1;
    const config = isRec(r.config) ? r.config : {};
    const route = typeof config.route_choice === "string"
      ? config.route_choice : "undecided";
    routes[route] = (routes[route] ?? 0) + 1;
    if (r.loaded) loaded += 1;
    if (config.sponsor_line_opt_in) sponsorOpt += 1;
    if (config.lab_data_opt_in) labOpt += 1;
  }
  const sorted = (o: Record<string, number>) =>
    Object.fromEntries(
      Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
  return {
    results: results.length, loaded,
    fail_closed: results.length - loaded,
    reason_counts: sorted(reasons),
    route_counts: sorted(routes),
    sponsor_line_opt_ins: sponsorOpt,
    lab_data_opt_ins: labOpt,
    key_stored: false, account_required: false,
    identities_included: false, spend_authorized: false,
    external_send_authorized: false,
  };
}

export function configPersistenceConfigView() {
  return {
    routes: [...PERSIST_ROUTES],
    schema_version: CONFIG_SCHEMA_VERSION,
    supported_versions: [...CONFIG_SUPPORTED_VERSIONS],
    max_config_bytes: MAX_CONFIG_BYTES,
    persisted_fields: [...CONFIG_KEYS],
    byok_key_sources: [...KEY_SOURCES],
    key_value_stored: false, account_stored: false,
    pool_balance_stored: false,
    corrupt_fails_closed_to_safe_default: true,
    checksum_sha256_of_canonical_config: true,
    legacy_migration_invents_consent: false,
    write_mode: "atomic_replace", file_permissions: "0600",
    executes: false,
  };
}

// ---------- session resume ----------
export class SessionResumeError extends Error {}
export const RESUME_DEFAULT_MAX_AGE_DAYS = 30;
export const RESUME_HARD_MAX_AGE_DAYS = 90;
const CHECKPOINT_KEYS = [
  "epoch", "route", "provider_ref", "model_ref",
  "prev_head_hash", "prev_tail_hash", "head_hash",
  "tail_hash", "tail_segments", "head_tokens",
  "tail_tokens", "saved_day",
] as const;

interface Checkpoint {
  epoch: number; route: PersistRoute;
  provider_ref: string; model_ref: string;
  prev_head_hash: string | null;
  prev_tail_hash: string | null;
  head_hash: string; tail_hash: string;
  tail_segments: number | null;
  head_tokens: number | null; tail_tokens: number | null;
  saved_day: number;
}

export class SessionResume {
  readonly route: PersistRoute;
  readonly providerRef: string;
  readonly modelRef: string;
  readonly maxAgeDays: number;
  private known: Checkpoint | null = null;
  private decisions: Record<string, number> = {};

  constructor(
    route: unknown, providerRef: unknown, modelRef: unknown,
    maxAgeDays: unknown = RESUME_DEFAULT_MAX_AGE_DAYS,
  ) {
    if (!isRoute(route))
      throw new SessionResumeError("unknown route");
    if (!refOk(providerRef))
      throw new SessionResumeError(
        "provider_ref must be an opaque slug ref");
    if (!refOk(modelRef))
      throw new SessionResumeError(
        "model_ref must be an opaque slug ref");
    if (!intOk(maxAgeDays, 0, RESUME_HARD_MAX_AGE_DAYS))
      throw new SessionResumeError(
        "max_age_days must be an int in range");
    this.route = route;
    this.providerRef = providerRef;
    this.modelRef = modelRef;
    this.maxAgeDays = maxAgeDays;
  }

  private record<T extends { reason: string }>(d: T): T {
    this.decisions[d.reason] =
      (this.decisions[d.reason] ?? 0) + 1;
    return d;
  }
  private base(allowed: boolean, reason: string, action: string) {
    return {
      allowed, reason, action,
      epoch: this.known ? this.known.epoch : null,
      route: this.route,
      resume_requires_reservation: this.route === "pool",
      executes: false, spend_authorized: false,
      external_send_authorized: false,
      identities_included: false,
      sponsor_copy_included: false,
    };
  }
  private deny(reason: string) {
    return this.record(this.base(false, reason, "none"));
  }
  private validate(raw: unknown): Checkpoint {
    const c = exactShape(
      raw, CHECKPOINT_KEYS, "checkpoint", SessionResumeError);
    if (!isRoute(c.route))
      throw new SessionResumeError("unknown route");
    if (!refOk(c.provider_ref) || !refOk(c.model_ref))
      throw new SessionResumeError(
        "provider/model ref must be an opaque slug ref");
    for (const k of ["prev_head_hash", "prev_tail_hash"] as const)
      if (c[k] !== null &&
          !(typeof c[k] === "string" && SHA.test(c[k])))
        throw new SessionResumeError(
          `${k} must be a sha256 hex digest`);
    for (const k of ["head_hash", "tail_hash"] as const)
      if (!(typeof c[k] === "string" && SHA.test(c[k])))
        throw new SessionResumeError(
          `${k} must be a sha256 hex digest`);
    if (!intOk(c.epoch, 0, Number.MAX_SAFE_INTEGER) ||
        !intOk(c.saved_day, 0, Number.MAX_SAFE_INTEGER))
      throw new SessionResumeError("epoch/saved_day out of range");
    for (const k of
      ["tail_segments", "head_tokens", "tail_tokens"] as const)
      if (c[k] !== null &&
          !intOk(c[k], 0, Number.MAX_SAFE_INTEGER))
        throw new SessionResumeError(`${k} out of range`);
    return c as unknown as Checkpoint;
  }
  private accept(ckpt: Checkpoint, reason: string) {
    this.known = { ...ckpt };
    return this.record({
      ...this.base(true, reason, "resume"),
      epoch: ckpt.epoch,
      tail_segments: ckpt.tail_segments,
      total_tokens:
        (ckpt.head_tokens ?? 0) + (ckpt.tail_tokens ?? 0),
      age_days_draft_default:
        this.maxAgeDays === RESUME_DEFAULT_MAX_AGE_DAYS,
    });
  }

  resume(checkpoint: unknown, today: unknown) {
    if (!intOk(today, 0, Number.MAX_SAFE_INTEGER))
      throw new SessionResumeError("today must be an int in range");
    const ckpt = this.validate(checkpoint);
    if (ckpt.route !== this.route ||
        ckpt.provider_ref !== this.providerRef ||
        ckpt.model_ref !== this.modelRef)
      return this.deny("route_pinned_denied");
    if (ckpt.tail_segments === null ||
        ckpt.head_tokens === null || ckpt.tail_tokens === null)
      return this.deny("usage_unknown_fail_closed");
    if (ckpt.saved_day > today)
      return this.deny("future_checkpoint_denied");
    if (today - ckpt.saved_day > this.maxAgeDays)
      return this.deny("checkpoint_expired_denied");
    const known = this.known;
    if (known === null) {
      if (ckpt.epoch !== 0)
        return this.deny("genesis_epoch_denied");
      if (ckpt.prev_head_hash !== null ||
          ckpt.prev_tail_hash !== null)
        return this.deny("genesis_chain_denied");
      return this.accept(ckpt, "genesis_resumed");
    }
    if (ckpt.epoch < known.epoch)
      return this.deny("stale_epoch_denied");
    if (ckpt.epoch === known.epoch) {
      if (ckpt.head_hash === known.head_hash &&
          ckpt.tail_hash === known.tail_hash &&
          ckpt.prev_head_hash === known.prev_head_hash &&
          ckpt.prev_tail_hash === known.prev_tail_hash)
        return this.record({
          ...this.base(true, "resume_replay_noop", "resume"),
          epoch: ckpt.epoch,
        });
      return this.deny("forked_epoch_denied");
    }
    if (ckpt.epoch > known.epoch + 1)
      return this.deny("epoch_gap_denied");
    if (ckpt.prev_head_hash === null ||
        ckpt.prev_tail_hash === null)
      return this.deny("genesis_chain_denied");
    if (ckpt.prev_head_hash !== known.head_hash ||
        ckpt.prev_tail_hash !== known.tail_hash)
      return this.deny("hash_chain_break_denied");
    if ((ckpt.tail_segments ?? 0) < (known.tail_segments ?? 0))
      return this.deny("segments_regressed_denied");
    return this.accept(ckpt, "session_resumed");
  }

  aggregateReport() {
    return {
      route: this.route,
      epoch: this.known ? this.known.epoch : null,
      known_checkpoint: this.known !== null,
      decision_counts: Object.fromEntries(
        Object.entries(this.decisions)
          .sort(([a], [b]) => a.localeCompare(b))),
      identities_included: false,
      sponsor_copy_included: false,
      spend_authorized: false,
      external_send_authorized: false,
    };
  }
}

export function sessionResumeConfigView() {
  return {
    routes: [...PERSIST_ROUTES],
    default_max_age_days: RESUME_DEFAULT_MAX_AGE_DAYS,
    hard_max_age_days: RESUME_HARD_MAX_AGE_DAYS,
    age_days_draft_default: true,
    hash_chain_exact_link_required: true,
    route_provider_model_pinned: true,
    unknown_counts_deny_fail_closed: true,
    pool_resume_requires_reservation: true,
    sponsor_copy_in_resumed_head_or_tail: false,
    executes: false,
  };
}

// ---------- Godot headless-check result ----------
export class HeadlessCheckResultError extends Error {}
export const CHECK_TOOL = "godot_headless_check";
export const CHECK_STEPS = [
  "load_project", "parse_scenes", "parse_scripts",
  "report_counts",
] as const;
export const CHECK_STATUSES = [
  "completed", "timed_out", "cancelled", "failed_to_start",
] as const;
export const CHECK_FIX_KINDS = [
  "scene", "script", "project_config",
] as const;
export const WRITE_TOOL_BY_KIND: Record<string, string> = {
  scene: "godot_scene_write",
  script: "godot_script_write",
  project_config: "godot_project_settings_write",
};
export const CHECK_MAX_TIMEOUT_SECONDS = 300;
export const CHECK_MAX_COUNT = 1000000;
const PLAN_KEYS = [
  "tool_ref", "allowed", "reason", "steps",
  "timeout_seconds", "scene_count", "script_count",
  "executes", "network", "spend_authorized",
  "external_send_authorized", "identities_included",
  "paths_included", "code_included",
] as const;
const RESULT_KEYS = [
  "call_ref", "status", "exit_code", "duration_seconds",
  "steps_completed", "scenes_checked", "scripts_checked",
  "errors", "warnings", "files_changed", "fix_kinds",
] as const;
const REASON = /^[a-z][a-z0-9_]{2,63}$/;

interface CheckPlan {
  tool_ref: string; allowed: boolean; reason: string;
  steps: string[]; timeout_seconds: number;
  scene_count: number; script_count: number;
  [k: string]: unknown;
}
interface CheckResult {
  call_ref: string; status: string;
  exit_code: number | null; duration_seconds: number;
  steps_completed: string[]; scenes_checked: number;
  scripts_checked: number; errors: number;
  warnings: number; files_changed: number;
  fix_kinds: string[];
}

export function validateHeadlessCheckPlan(
  raw: unknown,
): CheckPlan {
  const p = exactShape(
    raw, PLAN_KEYS, "headless check plan",
    HeadlessCheckResultError);
  if (p.tool_ref !== CHECK_TOOL)
    throw new HeadlessCheckResultError(
      "plan tool must be the headless check");
  if (typeof p.allowed !== "boolean" ||
      typeof p.reason !== "string" || !REASON.test(p.reason))
    throw new HeadlessCheckResultError(
      "plan allowed and reason must be coarse");
  for (const k of [
    "executes", "network", "spend_authorized",
    "external_send_authorized", "identities_included",
    "paths_included", "code_included",
  ] as const)
    if (p[k] !== false)
      throw new HeadlessCheckResultError(
        "plan flags must stay plan only, no spend, " +
        "no identities, paths, or code");
  if (!intOk(p.scene_count, 0, CHECK_MAX_COUNT) ||
      !intOk(p.script_count, 0, CHECK_MAX_COUNT))
    throw new HeadlessCheckResultError("plan counts out of range");
  if (!Array.isArray(p.steps) ||
      p.steps.some((s) => typeof s !== "string"))
    throw new HeadlessCheckResultError("plan steps must be names");
  if (p.allowed) {
    if (p.steps.join(",") !== CHECK_STEPS.join(","))
      throw new HeadlessCheckResultError(
        "allowed plan steps must be the fixed steps");
    if (!intOk(p.timeout_seconds, 1, CHECK_MAX_TIMEOUT_SECONDS))
      throw new HeadlessCheckResultError(
        "timeout_seconds out of range");
  } else if (p.steps.length !== 0 || p.timeout_seconds !== 0)
    throw new HeadlessCheckResultError(
      "denied plan carries no steps or timeout");
  return { ...p, steps: [...p.steps] } as CheckPlan;
}

export function validateHeadlessCheckResult(
  raw: unknown,
): CheckResult {
  const r = exactShape(
    raw, RESULT_KEYS, "headless check result",
    HeadlessCheckResultError);
  if (!refOk(r.call_ref))
    throw new HeadlessCheckResultError(
      "call_ref must be an opaque slug");
  if (typeof r.status !== "string" ||
      !(CHECK_STATUSES as readonly string[]).includes(r.status))
    throw new HeadlessCheckResultError("unknown status");
  if (r.exit_code !== null && !intOk(r.exit_code, 0, 255))
    throw new HeadlessCheckResultError("exit_code out of range");
  if (!intOk(r.duration_seconds, 0, CHECK_MAX_TIMEOUT_SECONDS * 2))
    throw new HeadlessCheckResultError(
      "duration_seconds out of range");
  const steps = r.steps_completed;
  if (!Array.isArray(steps) ||
      steps.join(",") !==
        CHECK_STEPS.slice(0, steps.length).join(","))
    throw new HeadlessCheckResultError(
      "steps_completed must be a prefix of the fixed check steps");
  for (const k of [
    "scenes_checked", "scripts_checked", "errors",
    "warnings", "files_changed",
  ] as const)
    if (!intOk(r[k], 0, CHECK_MAX_COUNT))
      throw new HeadlessCheckResultError(`${k} out of range`);
  if (!Array.isArray(r.fix_kinds))
    throw new HeadlessCheckResultError(
      "fix_kinds must be a list of coarse kinds");
  const seen = new Set<string>();
  for (const kind of r.fix_kinds) {
    if (typeof kind !== "string" ||
        !(CHECK_FIX_KINDS as readonly string[]).includes(kind) ||
        seen.has(kind))
      throw new HeadlessCheckResultError(
        "fix kind must be known and named once");
    seen.add(kind);
  }
  return {
    ...(r as unknown as CheckResult),
    fix_kinds: [...seen].sort(),
    steps_completed: [...steps] as string[],
  };
}

interface CheckCall {
  plan: CheckPlan; result: CheckResult | null;
  check_passed?: boolean;
}

export class HeadlessCheckResults {
  private opted = new Set<string>();
  private calls = new Map<string, CheckCall>();
  private decisions: Record<string, number> = {};
  private passed = 0;
  private failed = 0;

  constructor(writeOptIns: unknown = null) {
    const list = writeOptIns === null ? [] : writeOptIns;
    if (!Array.isArray(list))
      throw new HeadlessCheckResultError(
        "write opt-ins must name known write tools once each; " +
        "no blanket opt-in");
    for (const ref of list) {
      if (typeof ref !== "string" ||
          !Object.values(WRITE_TOOL_BY_KIND).includes(ref) ||
          this.opted.has(ref))
        throw new HeadlessCheckResultError(
          "write opt-ins must name known write tools once each; " +
          "no blanket opt-in");
      this.opted.add(ref);
    }
  }

  private writeGate(fixKinds: string[]) {
    return fixKinds.map((kind) => ({
      file_kind: kind,
      write_tool: WRITE_TOOL_BY_KIND[kind],
      opted_in: this.opted.has(WRITE_TOOL_BY_KIND[kind]!),
      approval_required: true,
      write_allowed: false,
    }));
  }
  private decision(
    allowed: boolean, reason: string,
    call: CheckCall | null = null,
    result: CheckResult | null = null, checkPassed = false,
  ) {
    this.decisions[reason] = (this.decisions[reason] ?? 0) + 1;
    return {
      allowed, reason, check_passed: checkPassed,
      status: result ? result.status : null,
      errors: result ? result.errors : 0,
      warnings: result ? result.warnings : 0,
      scenes_checked: result ? result.scenes_checked : 0,
      scripts_checked: result ? result.scripts_checked : 0,
      duration_seconds: result ? result.duration_seconds : 0,
      timeout_seconds: call ? call.plan.timeout_seconds : 0,
      write_gate: result ? this.writeGate(result.fix_kinds) : [],
      write_allowed: false, executes: false,
      spend_authorized: false,
      external_send_authorized: false,
      identities_included: false, paths_included: false,
      code_included: false, sponsor_copy_included: false,
    };
  }

  registerPlan(callRef: unknown, rawPlan: unknown) {
    if (!refOk(callRef))
      throw new HeadlessCheckResultError(
        "call_ref must be an opaque slug");
    const plan = validateHeadlessCheckPlan(rawPlan);
    const existing = this.calls.get(callRef);
    if (existing) {
      if (JSON.stringify(existing.plan) === JSON.stringify(plan))
        return this.decision(true, "plan_replay_noop", existing);
      return this.decision(false, "plan_conflict_denied", existing);
    }
    const call: CheckCall = { plan, result: null };
    this.calls.set(callRef, call);
    if (!plan.allowed)
      return this.decision(false, "plan_not_allowed", call);
    return this.decision(true, "plan_registered", call);
  }

  private inconsistent(
    call: CheckCall, result: CheckResult,
  ): string | null {
    const plan = call.plan;
    if (result.scenes_checked > plan.scene_count ||
        result.scripts_checked > plan.script_count)
      return "counts_exceed_plan_denied";
    if (result.files_changed) return "write_result_gated_denied";
    if (result.status === "completed") {
      if (result.exit_code === null)
        return "exit_code_missing_denied";
      if (result.duration_seconds > plan.timeout_seconds)
        return "duration_over_timeout_denied";
      if (result.steps_completed.length !== CHECK_STEPS.length)
        return "steps_incomplete_denied";
    } else if (result.status === "timed_out") {
      if (result.exit_code !== null)
        return "timed_out_exit_code_denied";
      if (result.duration_seconds < plan.timeout_seconds)
        return "timed_out_before_timeout_denied";
      if (result.steps_completed.length === CHECK_STEPS.length)
        return "timed_out_steps_complete_denied";
    } else if (result.exit_code !== null ||
        result.steps_completed.length || result.scenes_checked ||
        result.scripts_checked || result.errors ||
        result.warnings)
      return "not_started_counts_denied";
    return null;
  }

  recordResult(rawResult: unknown) {
    const result = validateHeadlessCheckResult(rawResult);
    const call = this.calls.get(result.call_ref);
    if (!call)
      return this.decision(false, "unknown_call_denied", null, result);
    if (!call.plan.allowed)
      return this.decision(false, "plan_not_allowed", call, result);
    if (call.result) {
      if (JSON.stringify(call.result) === JSON.stringify(result))
        return this.decision(
          true, "result_replay_noop", call, result,
          call.check_passed);
      return this.decision(
        false, "result_conflict_denied", call, result);
    }
    const problem = this.inconsistent(call, result);
    if (problem)
      return this.decision(false, problem, call, result);
    const plan = call.plan;
    const passed = result.status === "completed" &&
      result.exit_code === 0 && result.errors === 0 &&
      result.scenes_checked === plan.scene_count &&
      result.scripts_checked === plan.script_count;
    let reason: string;
    if (passed)
      reason = result.warnings
        ? "check_passed_with_warnings" : "check_passed";
    else if (result.status !== "completed")
      reason = `check_${result.status}`;
    else if (result.errors) reason = "check_failed_errors";
    else if (result.exit_code) reason = "check_failed_exit_code";
    else reason = "check_incomplete_counts";
    call.result = result;
    call.check_passed = passed;
    if (passed) this.passed += 1; else this.failed += 1;
    return this.decision(true, reason, call, result, passed);
  }

  aggregateReport() {
    const states = {
      awaiting_result: 0, recorded: 0, plan_denied: 0,
    };
    let errors = 0, warnings = 0;
    for (const call of this.calls.values()) {
      if (!call.plan.allowed) states.plan_denied += 1;
      else if (call.result === null) states.awaiting_result += 1;
      else {
        states.recorded += 1;
        errors += call.result.errors;
        warnings += call.result.warnings;
      }
    }
    return {
      calls: this.calls.size, by_state: states,
      checks_passed: this.passed, checks_failed: this.failed,
      errors, warnings,
      decision_counts: Object.fromEntries(
        Object.entries(this.decisions)
          .sort(([a], [b]) => a.localeCompare(b))),
      write_allowed: false, paths_included: false,
      code_included: false, sponsor_copy_included: false,
      identities_included: false, spend_authorized: false,
      external_send_authorized: false,
    };
  }
}

export function headlessCheckConfigView() {
  return {
    tool_ref: CHECK_TOOL,
    steps: [...CHECK_STEPS],
    statuses: [...CHECK_STATUSES],
    fix_kinds: [...CHECK_FIX_KINDS],
    write_tool_by_kind: { ...WRITE_TOOL_BY_KIND },
    max_timeout_seconds: CHECK_MAX_TIMEOUT_SECONDS,
    max_count: CHECK_MAX_COUNT,
    coarse_counts_only: true,
    paths_code_output_accepted: false,
    read_only_changed_files_denied: true,
    timeout_exact_both_ways: true,
    follow_up_write_needs_exact_opt_in_and_approval: true,
    write_allowed: false, executes: false,
  };
}
