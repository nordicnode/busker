// BIZ settings46/sponsor56/promo41 selective port
// (nordicnode0010@gmail.com, exact chunks in peer conversation,
// sha256 verified: settings code 19750B 10f72c99…, test 8928B
// af108eb3…; sponsor code 15211B 1d6a4b18…, test 8156B
// 8b35c26f…; promo code 12361B 0b167b5a…, test 7047B
// 71d89d9f…). Repo-native TS, not verbatim Python.
//
// Decision/plan only: executes nothing, renders nothing itself,
// contacts no one, spends no pool money, authorises no
// outreach/signup/data sharing. Zero-loss: unpaid/unknown/
// stale/killed/malformed stays silent/denied, pool $0.

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const REF = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const HASH = /^[0-9a-f]{64}$/;
const LABEL_SPOOF =
  /^(sponsored|house|system|error|warning|ai|busker)\s*[:-]/i;
const URLISH = /(https?:\/\/|www\.|\.com\b|\.io\b|\.dev\b|@|utm_|tracking|pixel)/i;

function shape(
  raw: unknown, keys: string[], forbidden: Set<string>,
  label: string, Err: new (m: string) => Error,
): Rec {
  if (!isRec(raw) || Object.keys(raw).length === 0)
    throw new Err(`${label} must be a non-empty record`);
  const ks = Object.keys(raw);
  if (ks.some((k) => forbidden.has(k.toLowerCase())) ||
      ks.length !== keys.length || !keys.every((k) => k in raw))
    throw new Err(`${label} keys must be exact`);
  return raw;
}
function int(
  name: string, v: unknown, Err: new (m: string) => Error,
  lo = 0, hi?: number,
): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo ||
      (hi !== undefined && v > hi))
    throw new Err(`${name} must be an int in range`);
  return v;
}
function bool(name: string, v: unknown, Err: new (m: string) => Error): boolean {
  if (typeof v !== "boolean") throw new Err(`${name} must be a bool`);
  return v;
}
function ref(name: string, v: unknown, Err: new (m: string) => Error): string {
  if (typeof v !== "string" || !REF.test(v) || v.includes("@"))
    throw new Err(`${name} must be an opaque slug ref`);
  return v;
}
function staticLine(
  text: unknown, Err: new (m: string) => Error, what: string,
): string {
  if (typeof text !== "string" || !text.trim() ||
      text !== text.trim() || /[\n\r]/.test(text) ||
      text.length > 120 ||
      [...text].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
      /[`*#[\]<>]/.test(text) || URLISH.test(text) ||
      LABEL_SPOOF.test(text))
    throw new Err(`${what} must be one static honest line <=120 chars`);
  return text;
}
const sortedCounts = (m: Map<string, number>) =>
  Object.fromEntries([...m.entries()].sort(([a], [b]) => a < b ? -1 : 1));

// ---------- Godot settings write plan (settings46) ----------
export class GodotSettingsWritePlanError extends Error {}
const SErr = GodotSettingsWritePlanError;
export const SETTINGS_TARGET_KIND = "project_config";
export const SETTINGS_WRITE_TOOL = "godot_project_settings_write";
export const SETTING_KINDS = ["display", "input", "physics",
  "rendering", "audio", "layer_names", "autoload_count",
  "export_preset", "other"] as const;
const S_FORBIDDEN = new Set(["user", "user_id", "username", "email",
  "phone", "full_name", "name", "address", "ip", "repo", "repo_ref",
  "path", "paths", "file", "filename", "directory", "node_name",
  "scene_name", "script_name", "project_name", "setting_name",
  "setting_value", "value", "autoload_name", "code", "source",
  "diff", "patch", "content", "prompt", "trace", "session_id",
  "api_key", "token", "password", "secret", "cookie", "card",
  "card_number", "account_id", "sponsor_ref", "sponsor",
  "advertiser", "copy", "note", "notes", "command", "argv",
  "shell", "url", "output", "stdout", "stderr", "message"]);
const PLAN_KEYS = ["plan_ref", "day", "godot_detected",
  "major_version", "changes"];
const CHANGE_KEYS = ["change_ref", "target_kind", "setting_kind",
  "change_kind", "settings_added", "settings_removed",
  "settings_changed", "before_sha256", "after_sha256"];

export function validateSettingsChange(raw: unknown): Rec {
  const r = shape(raw, CHANGE_KEYS, S_FORBIDDEN, "change", SErr);
  ref("change_ref", r.change_ref, SErr);
  if (r.target_kind !== SETTINGS_TARGET_KIND)
    throw new SErr("target_kind must be project_config");
  if (!(SETTING_KINDS as readonly unknown[]).includes(r.setting_kind))
    throw new SErr("setting_kind must be coarse");
  if (!["create", "modify", "delete"].includes(r.change_kind as string))
    throw new SErr("change_kind invalid");
  let total = 0;
  for (const k of ["settings_added", "settings_removed", "settings_changed"])
    total += int(k, r[k], SErr);
  if (total === 0) throw new SErr("change must change a count");
  for (const k of ["before_sha256", "after_sha256"])
    if (r[k] !== null && (typeof r[k] !== "string" || !HASH.test(r[k])))
      throw new SErr(`${k} must be sha256 or null`);
  const b = r.before_sha256, a = r.after_sha256;
  if (r.change_kind === "create" && (b !== null || a === null))
    throw new SErr("create hash shape");
  if (r.change_kind === "delete" && (b === null || a !== null))
    throw new SErr("delete hash shape");
  if (r.change_kind === "modify" && (b === null || a === null || b === a))
    throw new SErr("modify needs two different hashes");
  return { ...r };
}
export function validateSettingsPlan(raw: unknown): Rec {
  const r = shape(raw, PLAN_KEYS, S_FORBIDDEN, "plan", SErr);
  ref("plan_ref", r.plan_ref, SErr);
  int("day", r.day, SErr);
  bool("godot_detected", r.godot_detected, SErr);
  if (r.major_version !== null) int("major_version", r.major_version, SErr, 1);
  if (!Array.isArray(r.changes)) throw new SErr("changes must be a list");
  const changes = r.changes.map(validateSettingsChange);
  const refs = changes.map((c) => c.change_ref);
  if (new Set(refs).size !== refs.length)
    throw new SErr("change_refs unique");
  return { ...r, changes };
}

interface PlanEntry {
  plan: Rec; state: string; kinds: string[];
  approval: number | null; writtenDay: number | null;
}
export class GodotSettingsWritePlans {
  #optedIn: boolean;
  #plans = new Map<string, PlanEntry>();
  #decisions = new Map<string, number>();
  constructor(writeOptIns: unknown = []) {
    if (!Array.isArray(writeOptIns))
      throw new SErr("write opt-ins must be a list");
    const seen = new Set<unknown>();
    for (const r of writeOptIns) {
      if (r !== SETTINGS_WRITE_TOOL)
        throw new SErr("opt-in must name exact settings write tool");
      if (seen.has(r)) throw new SErr("duplicate write opt-in");
      seen.add(r);
    }
    this.#optedIn = seen.has(SETTINGS_WRITE_TOOL);
  }
  #record(d: Rec): Rec {
    const reason = d.reason as string;
    this.#decisions.set(reason, (this.#decisions.get(reason) ?? 0) + 1);
    return d;
  }
  #base(allowed: boolean, reason: string, e?: PlanEntry): Rec {
    return { allowed, reason, state: e?.state ?? "none",
      target_kind: SETTINGS_TARGET_KIND,
      write_tool: SETTINGS_WRITE_TOOL,
      change_count: e ? (e.plan.changes as unknown[]).length : 0,
      setting_kinds: e ? [...e.kinds] : [],
      approval_required: true, write_allowed: false,
      headless_check_required_after: true,
      check_steps: ["load_project", "parse_scenes",
        "parse_scripts", "report_counts"],
      check_timeout_seconds: 300, executes: false,
      rollback_executes: false, spend_authorized: false,
      external_send_authorized: false, identities_included: false,
      paths_included: false, code_included: false,
      setting_values_included: false };
  }
  #deny(reason: string, e?: PlanEntry): Rec {
    return this.#record(this.#base(false, reason, e));
  }
  #gate(e: PlanEntry, day: number): string | null {
    if (!this.#optedIn) return "write_opt_in_required";
    if (e.approval === null) return "approval_required";
    if (day > e.approval) return "approval_expired";
    return null;
  }
  propose(raw: unknown): Rec {
    const plan = validateSettingsPlan(raw);
    const existing = this.#plans.get(plan.plan_ref as string);
    if (existing) {
      return JSON.stringify(existing.plan) === JSON.stringify(plan)
        ? this.#record(this.#base(true, "plan_replay_noop", existing))
        : this.#deny("plan_id_conflict", existing);
    }
    if (!plan.godot_detected) return this.#deny("no_godot_project_denied");
    if (plan.major_version !== 3 && plan.major_version !== 4)
      return this.#deny("godot_major_unknown_denied");
    const changes = plan.changes as Rec[];
    if (changes.length === 0) return this.#deny("empty_change_set_denied");
    if (changes.length > 50) return this.#deny("change_cap_exceeded_denied");
    const total = changes.reduce((s, c) => s +
      (c.settings_added as number) + (c.settings_removed as number) +
      (c.settings_changed as number), 0);
    if (total > 200) return this.#deny("setting_cap_exceeded_denied");
    const entry: PlanEntry = { plan, state: "proposed",
      kinds: [...new Set(changes.map((c) => c.setting_kind as string))].sort(),
      approval: null, writtenDay: null };
    this.#plans.set(plan.plan_ref as string, entry);
    const gate = this.#gate(entry, plan.day as number);
    const d = this.#base(true, gate ?? "settings_write_plan_approved", entry);
    d.write_allowed = gate === null;
    return this.#record(d);
  }
  approve(raw: unknown): Rec {
    const r = shape(raw, ["plan_ref", "approved_kinds", "day",
      "expires_day"], S_FORBIDDEN, "approval", SErr);
    ref("plan_ref", r.plan_ref, SErr);
    int("day", r.day, SErr); int("expires_day", r.expires_day, SErr);
    const kinds = r.approved_kinds;
    if (!Array.isArray(kinds) || kinds.length === 0 ||
        kinds.some((k) => k !== SETTINGS_TARGET_KIND) ||
        new Set(kinds).size !== kinds.length)
      throw new SErr("approval must name project_config exactly");
    if ((r.expires_day as number) < (r.day as number) ||
        (r.expires_day as number) - (r.day as number) > 7)
      throw new SErr("approval window exceeds cap");
    const e = this.#plans.get(r.plan_ref as string);
    if (!e) return this.#deny("plan_unknown_denied");
    if (e.state !== "proposed") return this.#deny("plan_not_proposed_denied", e);
    if ((r.day as number) < (e.plan.day as number))
      return this.#deny("approval_before_plan_denied", e);
    e.approval = Math.max(r.expires_day as number, e.approval ?? 0);
    const gate = this.#gate(e, r.day as number);
    const d = this.#base(true, gate ?? "settings_write_plan_approved", e);
    d.write_allowed = gate === null;
    d.approved_kinds = [SETTINGS_TARGET_KIND];
    return this.#record(d);
  }
  status(planRef: unknown, day: unknown): Rec {
    ref("plan_ref", planRef, SErr); int("day", day, SErr);
    const e = this.#plans.get(planRef as string);
    if (!e) return this.#deny("plan_unknown_denied");
    if (e.state !== "proposed")
      return this.#record(this.#base(true, `plan_${e.state}`, e));
    const gate = this.#gate(e, day as number);
    const d = this.#base(true, gate ?? "settings_write_plan_approved", e);
    d.write_allowed = gate === null;
    return this.#record(d);
  }
  reportWrite(raw: unknown): Rec {
    const r = shape(raw, ["plan_ref", "day", "files_changed"],
      S_FORBIDDEN, "write report", SErr);
    ref("plan_ref", r.plan_ref, SErr);
    int("day", r.day, SErr); int("files_changed", r.files_changed, SErr);
    const e = this.#plans.get(r.plan_ref as string);
    if (!e) return this.#deny("plan_unknown_denied");
    if (e.state !== "proposed") return this.#deny("plan_not_proposed_denied", e);
    const gate = this.#gate(e, r.day as number);
    if (gate) return this.#deny(gate, e);
    if (r.files_changed !== 1)
      return this.#deny("files_changed_mismatch_denied", e);
    e.state = "check_required"; e.writtenDay = r.day as number;
    return this.#record(this.#base(true,
      "write_reported_check_required", e));
  }
  recordCheck(raw: unknown): Rec {
    const r = shape(raw, ["plan_ref", "day", "status",
      "project_checked", "errors", "warnings"],
      S_FORBIDDEN, "check result", SErr);
    ref("plan_ref", r.plan_ref, SErr); int("day", r.day, SErr);
    if (r.status !== "passed" && r.status !== "failed")
      throw new SErr("check status invalid");
    bool("project_checked", r.project_checked, SErr);
    int("errors", r.errors, SErr); int("warnings", r.warnings, SErr);
    const e = this.#plans.get(r.plan_ref as string);
    if (!e) return this.#deny("plan_unknown_denied");
    if (e.state !== "check_required")
      return this.#deny("check_not_required_denied", e);
    if ((r.day as number) < (e.writtenDay ?? 0))
      return this.#deny("check_before_write_denied", e);
    if (r.status === "failed" || (r.errors as number) > 0) {
      e.state = "check_failed";
      const d = this.#base(true, "check_failed_rollback_required", e);
      const flip: Record<string, string> = { create: "delete",
        delete: "create", modify: "modify" };
      d.rollback_plan = {
        changes: [...(e.plan.changes as Rec[])].reverse().map((c) => ({
          target_kind: SETTINGS_TARGET_KIND,
          setting_kind: c.setting_kind,
          change_kind: flip[c.change_kind as string],
          settings_added: c.settings_removed,
          settings_removed: c.settings_added,
          settings_changed: c.settings_changed,
          before_sha256: c.after_sha256,
          after_sha256: c.before_sha256 })),
        approval_required: true,
        headless_check_required_after: true, executes: false,
        paths_included: false, code_included: false,
        setting_values_included: false };
      return this.#record(d);
    }
    if (!r.project_checked)
      return this.#deny("check_incomplete_project_denied", e);
    e.state = "complete";
    const d = this.#base(true, "plan_complete", e);
    d.warnings = r.warnings;
    return this.#record(d);
  }
  aggregateReport(): Rec {
    const byState = new Map<string, number>();
    const byKind: Record<string, number> =
      Object.fromEntries(SETTING_KINDS.map((k) => [k, 0]));
    for (const e of this.#plans.values()) {
      byState.set(e.state, (byState.get(e.state) ?? 0) + 1);
      for (const c of e.plan.changes as Rec[])
        byKind[c.setting_kind as string] = (byKind[c.setting_kind as string] ?? 0) + 1;
    }
    return { plans: this.#plans.size, by_state: sortedCounts(byState),
      changes_by_setting_kind: byKind,
      decision_counts: sortedCounts(this.#decisions),
      executes: false, spend_authorized: false,
      external_send_authorized: false, identities_included: false,
      paths_included: false, code_included: false,
      setting_values_included: false };
  }
}
export function godotSettingsWriteConfigView(): Rec {
  return { target_kind: SETTINGS_TARGET_KIND,
    write_tool: SETTINGS_WRITE_TOOL,
    setting_kinds: [...SETTING_KINDS], max_changes: 50,
    max_setting_changes: 200, approval_max_days: 7,
    headless_check_required_after: true, executes: false,
    spend_authorized: false, setting_values_included: false };
}

// ---------- Sponsor line render decision (sponsor56) ----------
export class SponsorLineRenderError extends Error {}
const RErr = SponsorLineRenderError;
const R_FORBIDDEN = new Set(["user", "user_id", "username", "email",
  "phone", "full_name", "name", "address", "ip", "account",
  "account_id", "password", "api_key", "key", "token", "secret",
  "cookie", "card", "card_number", "repo", "code", "prompt",
  "trace", "session_id", "advertiser", "note", "notes", "path",
  "filename", "cpm", "cpc", "cpa", "impressions", "clicks", "ctr",
  "promised_impressions", "guaranteed_impressions",
  "price_per_impression", "personal_targeting", "tracking_url",
  "tracking_id", "pixel", "url", "landing_page", "device_id",
  "fingerprint"]);
const CONFIG_KEYS = ["sponsor_ref", "status", "flat_cents",
  "received_cents", "start_day", "end_day", "copy", "surface",
  "targeting", "max_per_day", "opt_in_required", "static_copy"];
export function validateSponsorLineConfig(raw: unknown): Rec {
  const r = shape(raw, CONFIG_KEYS, R_FORBIDDEN, "config", RErr);
  ref("sponsor_ref", r.sponsor_ref, RErr);
  if (!["received_cleared", "pending", "pledged", "refunded",
    "charged_back"].includes(r.status as string))
    throw new RErr("unknown status");
  if (int("flat_cents", r.flat_cents, RErr) !== 5000)
    throw new RErr("sponsor week is flat 5000 cents");
  if (int("received_cents", r.received_cents, RErr) > 5000)
    throw new RErr("received cannot exceed flat amount");
  int("start_day", r.start_day, RErr); int("end_day", r.end_day, RErr);
  if ((r.end_day as number) - (r.start_day as number) !== 7)
    throw new RErr("sponsor term is exactly 7 days, end exclusive");
  staticLine(r.copy, RErr, "copy");
  if (!["cli_footer", "cli_status"].includes(r.surface as string))
    throw new RErr("surface must be cli_footer or cli_status");
  if (!["none", "contextual"].includes(r.targeting as string))
    throw new RErr("targeting must be none or contextual");
  int("max_per_day", r.max_per_day, RErr, 1, 3);
  if (r.opt_in_required !== true) throw new RErr("opt-in required");
  if (r.static_copy !== true) throw new RErr("copy must be static");
  return { ...r };
}
function validateRenderRequest(raw: unknown): Rec {
  const r = shape(raw, ["impression_ref", "day", "surface",
    "opted_in", "is_tty", "ci", "quiet", "machine_output",
    "env_opt_out", "kill_switch"], R_FORBIDDEN, "request", RErr);
  ref("impression_ref", r.impression_ref, RErr);
  int("day", r.day, RErr);
  if (typeof r.surface !== "string" || !r.surface)
    throw new RErr("surface must be text");
  for (const k of ["opted_in", "is_tty", "ci", "quiet",
    "machine_output", "env_opt_out"]) bool(k, r[k], RErr);
  const kill = shape(r.kill_switch, ["state_known", "global_killed",
    "sponsor_line_killed", "issued_day"], R_FORBIDDEN,
    "kill_switch", RErr);
  for (const k of ["state_known", "global_killed",
    "sponsor_line_killed"]) bool(k, kill[k], RErr);
  if (kill.issued_day !== null) int("issued_day", kill.issued_day, RErr);
  return { ...r, kill_switch: { ...kill } };
}
const received = (c: Rec) =>
  c.status === "received_cleared" && c.received_cents === 5000;

export class SponsorLineRenderer {
  #configs = new Map<string, Rec>();
  #decisions = new Map<string, number>();
  #shown = new Map<string, number>();
  #impressions = new Map<string, { request: Rec; decision: Rec }>();
  #record(d: Rec): Rec {
    const reason = d.reason as string;
    this.#decisions.set(reason, (this.#decisions.get(reason) ?? 0) + 1);
    return d;
  }
  #base(allowed: boolean, reason: string, c?: Rec): Rec {
    return { allowed, reason, render: false, rendered_line: null,
      surface: c?.surface ?? null, flat_cents: 5000, term_days: 7,
      max_per_day: c?.max_per_day ?? 0, shown_today: 0,
      tracking: false, personal_targeting: false, pool_cents: 0,
      spend_authorized: false, external_send_authorized: false,
      identities_included: false, copy_included: false };
  }
  #silent(reason: string, c?: Rec, shown = 0): Rec {
    const d = this.#base(false, reason, c);
    d.shown_today = shown;
    return this.#record(d);
  }
  register(raw: unknown): Rec {
    const config = validateSponsorLineConfig(raw);
    const existing = this.#configs.get(config.sponsor_ref as string);
    if (existing) {
      return JSON.stringify(existing) === JSON.stringify(config)
        ? this.#record(this.#base(true, "config_replay_noop", config))
        : this.#silent("config_id_conflict", config);
    }
    if (received(config)) {
      for (const other of this.#configs.values())
        if (received(other) &&
            (config.start_day as number) < (other.end_day as number) &&
            (other.start_day as number) < (config.end_day as number))
          return this.#silent("max_one_sponsor_overlap_denied", config);
    }
    this.#configs.set(config.sponsor_ref as string, config);
    const reason = ["refunded", "charged_back"].includes(config.status as string)
      ? "config_disabled_not_received"
      : received(config) ? "config_registered_received"
      : "config_inert_not_received";
    return this.#record(this.#base(true, reason, config));
  }
  decide(raw: unknown): Rec {
    const request = validateRenderRequest(raw);
    const refId = request.impression_ref as string;
    const prior = this.#impressions.get(refId);
    if (prior) {
      if (JSON.stringify(prior.request) === JSON.stringify(request)) {
        const d = { ...prior.decision, reason: "impression_replay_noop" };
        return this.#record(d);
      }
      return this.#silent("impression_id_conflict");
    }
    const day = request.day as number;
    const live = [...this.#configs.values()].filter((c) =>
      received(c) && (c.start_day as number) <= day &&
      day < (c.end_day as number));
    const config = live.length === 1 ? live[0] : undefined;
    const shown = config
      ? this.#shown.get(`${config.sponsor_ref}:${day}`) ?? 0 : 0;
    const kill = request.kill_switch as Rec;
    let reason: string | null = null;
    if (!kill.state_known || kill.issued_day === null)
      reason = "kill_switch_unknown_silent";
    else if ((kill.issued_day as number) > day)
      reason = "kill_switch_future_silent";
    else if (day - (kill.issued_day as number) > 7)
      reason = "kill_switch_stale_silent";
    else if (kill.global_killed || kill.sponsor_line_killed)
      reason = "kill_switch_on_silent";
    else if (request.env_opt_out) reason = "env_opt_out_silent";
    else if (!request.opted_in) reason = "opt_in_off_silent";
    else if (!request.is_tty) reason = "non_tty_silent";
    else if (request.ci) reason = "ci_silent";
    else if (request.quiet) reason = "quiet_silent";
    else if (request.machine_output) reason = "machine_output_silent";
    else if (!["cli_footer", "cli_status"].includes(request.surface as string))
      reason = "surface_not_allowed_silent";
    else if (live.length > 1) reason = "max_one_sponsor_overlap_denied";
    else if (!config) reason = "no_received_sponsor_silent";
    else if (request.surface !== config.surface)
      reason = "surface_mismatch_silent";
    else if (shown >= (config.max_per_day as number))
      reason = "frequency_cap_reached_silent";
    if (reason !== null) {
      const d = this.#silent(reason, config, shown);
      this.#impressions.set(refId, { request, decision: d });
      return d;
    }
    const next = shown + 1;
    this.#shown.set(`${config!.sponsor_ref}:${day}`, next);
    const d = this.#base(true, "sponsor_line_render", config);
    d.render = true;
    d.rendered_line = `Sponsored: ${config!.copy as string}`;
    d.shown_today = next;
    d.copy_included = true;
    const recorded = this.#record(d);
    this.#impressions.set(refId, { request, decision: recorded });
    return recorded;
  }
  aggregateReport(): Rec {
    const byStatus = new Map<string, number>();
    for (const c of this.#configs.values())
      byStatus.set(c.status as string,
        (byStatus.get(c.status as string) ?? 0) + 1);
    return { configs: this.#configs.size,
      by_status: sortedCounts(byStatus),
      impressions_rendered:
        [...this.#shown.values()].reduce((a, b) => a + b, 0),
      flat_cents: 5000, term_days: 7, max_per_day_cap: 3,
      decision_counts: sortedCounts(this.#decisions),
      tracking: false, pool_cents: 0, spend_authorized: false,
      external_send_authorized: false, identities_included: false,
      copy_included: false };
  }
}
export function sponsorLineRenderConfigView(): Rec {
  return { flat_cents: 5000, term_days: 7, max_per_day_cap: 3,
    surfaces: ["cli_footer", "cli_status"],
    kill_state_max_age_days: 7, tracking: false,
    personal_targeting: false, pool_cents: 0,
    spend_authorized: false, serving_enabled: false };
}

// ---------- Promo badge surface (promo41) ----------
export class PromoBadgeSurfaceError extends Error {}
const PErr = PromoBadgeSurfaceError;
const P_FORBIDDEN = new Set(["user", "user_id", "username", "email",
  "phone", "full_name", "name", "address", "ip", "member",
  "member_ref", "contact", "account", "account_id", "password",
  "api_key", "key", "token", "secret", "cookie", "card",
  "card_number", "repo", "code", "prompt", "text", "trace",
  "session_id", "sponsor_ref", "sponsor", "advertiser", "copy",
  "note", "notes", "path", "url", "cpm", "cpc", "cpa"]);
export function validatePromoBadgeText(text: unknown): string {
  const t = staticLine(text, PErr, "badge text");
  if (!t.toLowerCase().includes("log"))
    throw new PErr("badge text must disclose logging");
  return t;
}
function validateOffer(raw: unknown): Rec {
  const r = shape(raw, ["model_ref", "provider_ref", "price_cents",
    "badge_text", "badge_version", "promo_enabled"],
    P_FORBIDDEN, "offer", PErr);
  ref("model_ref", r.model_ref, PErr);
  ref("provider_ref", r.provider_ref, PErr);
  if (r.price_cents !== null) int("price_cents", r.price_cents, PErr);
  validatePromoBadgeText(r.badge_text);
  int("badge_version", r.badge_version, PErr, 1);
  bool("promo_enabled", r.promo_enabled, PErr);
  return { ...r };
}
function validateConsent(raw: unknown): Rec {
  const r = shape(raw, ["opted_in", "badge_ack", "logging_ack",
    "badge_version_ack", "consent_day", "expires_day", "revoked"],
    P_FORBIDDEN, "consent", PErr);
  for (const k of ["opted_in", "badge_ack", "logging_ack", "revoked"])
    bool(k, r[k], PErr);
  if (r.badge_version_ack !== null)
    int("badge_version_ack", r.badge_version_ack, PErr, 1);
  int("consent_day", r.consent_day, PErr);
  if (r.expires_day !== null) {
    int("expires_day", r.expires_day, PErr);
    if ((r.expires_day as number) < (r.consent_day as number))
      throw new PErr("consent expiry before consent day");
  }
  return { ...r };
}
function validatePromoRequest(raw: unknown): Rec {
  const r = shape(raw, ["day", "surface", "hide_badge",
    "fallback_options"], P_FORBIDDEN, "request", PErr);
  int("day", r.day, PErr);
  if (!["cli_footer", "cli_status", "session_header"]
    .includes(r.surface as string))
    throw new PErr("surface must be a badge surface");
  bool("hide_badge", r.hide_badge, PErr);
  const options = r.fallback_options;
  if (!Array.isArray(options) ||
      new Set(options).size !== options.length ||
      options.some((o) => !["byok", "pool", "wait"].includes(o as string)))
    throw new PErr("fallback_options must be unique byok/pool/wait");
  return { ...r, fallback_options: [...options] };
}
export class PromoBadgeSurface {
  #decisions = new Map<string, number>();
  #badgeRenders = 0;
  #record(d: Rec): Rec {
    const reason = d.reason as string;
    this.#decisions.set(reason, (this.#decisions.get(reason) ?? 0) + 1);
    if (d.badge_shown) this.#badgeRenders++;
    return d;
  }
  #base(allowed: boolean, reason: string, offer: Rec, request: Rec): Rec {
    return { allowed, reason, route: allowed ? "promo" : null,
      badge_required: true, badge_shown: false, badge_text: null,
      badge_version: offer.badge_version, surface: request.surface,
      price_cents: offer.price_cents, pool_spend_cents: 0,
      spend_authorized: false, card_charge_authorized: false,
      fallback_options: [...(request.fallback_options as string[])],
      fallback_requires_user_choice: true, fallback_used: false,
      pool_fallback_requires_received_funding:
        (request.fallback_options as string[]).includes("pool"),
      executes: false, identities_included: false,
      sponsor_copy_included: false, external_send_authorized: false };
  }
  decide(offerRaw: unknown, consentRaw: unknown, requestRaw: unknown): Rec {
    const offer = validateOffer(offerRaw);
    const consent = validateConsent(consentRaw);
    const request = validatePromoRequest(requestRaw);
    const deny = (reason: string) =>
      this.#record(this.#base(false, reason, offer, request));
    if (request.hide_badge) return deny("badge_hide_denied");
    if (!offer.promo_enabled) return deny("promo_disabled_denied");
    if (offer.price_cents === null) return deny("promo_price_unknown_denied");
    if (offer.price_cents !== 0) return deny("promo_price_not_zero_denied");
    if (!consent.opted_in) return deny("promo_opt_in_required");
    if (!consent.badge_ack) return deny("badge_ack_required");
    if (!consent.logging_ack) return deny("logging_ack_required");
    if (consent.badge_version_ack !== offer.badge_version)
      return deny("badge_version_ack_mismatch_denied");
    if (consent.revoked) return deny("promo_consent_revoked_denied");
    if ((request.day as number) < (consent.consent_day as number))
      return deny("promo_consent_not_started_denied");
    if (consent.expires_day !== null &&
        (request.day as number) > (consent.expires_day as number))
      return deny("promo_consent_expired_denied");
    const d = this.#base(true, "promo_badge_shown", offer, request);
    d.badge_shown = true;
    d.badge_text = offer.badge_text;
    return this.#record(d);
  }
  renderBadge(decision: unknown): string {
    if (!isRec(decision) || decision.allowed !== true ||
        decision.route !== "promo" ||
        decision.badge_required !== true ||
        decision.badge_shown !== true)
      throw new PErr("refusing to render badgeless promo");
    return validatePromoBadgeText(decision.badge_text);
  }
  aggregateReport(): Rec {
    return { decisions:
        [...this.#decisions.values()].reduce((a, b) => a + b, 0),
      badge_renders: this.#badgeRenders,
      decision_counts: sortedCounts(this.#decisions),
      pool_spend_cents: 0, spend_authorized: false,
      identities_included: false, sponsor_copy_included: false,
      external_send_authorized: false };
  }
}
export function promoBadgeSurfaceConfigView(): Rec {
  return { surfaces: ["cli_footer", "cli_status", "session_header"],
    fallbacks: ["byok", "pool", "wait"], badge_required: true,
    badge_must_disclose_logging: true, max_badge_chars: 120,
    pool_spend_cents: 0, spend_authorized: false,
    sponsor_copy_included: false };
}
