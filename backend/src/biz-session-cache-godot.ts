// BIZ session/cache/Godot wiring (nordicnode0010@gmail.com):
// session-start 29, cache-prefix 31, Godot tool manifest 31
// checks reported 2026-12-23. Selective repo-native landing:
// peer source arrived as exact chunks in conversation; this
// ports the reported intent into live paths, not verbatim.
//
// Zero-loss invariants:
// - Session start: one validated plan joining Godot context,
//   route decision, footer line and kill gate. Malformed
//   upstream fails closed with a stated reason, never throws.
//   BYOK direct is not kill-gated; promo needs promo_models,
//   pool needs pool_inference, line needs sponsor_line.
//   Promo always carries logging badge; pool reserve only,
//   spent always 0; denied start sanitised (no next action,
//   badge, line, reserve 0).
// - Cache prefix: pinned route/provider/model, frozen head
//   (system/tools/project_context once, in order), append-only
//   tail, sponsor copy never a segment, compaction = new
//   epoch with prev hash chained. Denials never mutate state.
// - Godot tools: read-only default, write tools disabled
//   unless exact per-tool opt-in, no blanket opt-in, coarse
//   target kinds only (no paths/names/code), headless check
//   is a plan that executes nothing.
import { createHash } from "node:crypto";

const REASON = /^[a-z][a-z0-9_]{2,63}$/;
const FORBIDDEN = new Set([
  "user", "user_id", "username", "email", "phone", "full_name",
  "name", "address", "ip", "repo", "repo_ref", "path", "paths",
  "file", "filename", "directory", "node_name", "scene_name",
  "script_name", "project_name", "code", "source", "prompt",
  "trace", "session_id", "api_key", "key", "token", "password",
  "secret", "cookie", "card", "card_number", "account_id",
  "sponsor_ref", "sponsor", "advertiser", "copy", "note",
  "notes", "command", "argv", "shell", "url",
]);
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const exactKeys = (v: Rec, keys: string[]) =>
  Object.keys(v).length === keys.length &&
  keys.every((k) => k in v) &&
  !Object.keys(v).some((k) => FORBIDDEN.has(k.toLowerCase()));
const reasonOk = (v: unknown) => typeof v === "string" && REASON.test(v);
const cleanFlags = (v: Rec) =>
  v.spend_authorized === false &&
  v.external_send_authorized === false &&
  v.identities_included === false;

// ---------- session start ----------
export const SESSION_ROUTES = ["byok", "promo", "pool"] as const;
const KILL_SURFACE: Record<string, string> = {
  promo: "promo_models", pool: "pool_inference",
};
const NEXT_ACTION: Record<string, string> = {
  byok: "inject_auth_at_call_time",
  promo: "render_logging_badge",
  pool: "reserve_pool_estimate",
};
const ALLOWED_TAGS = new Set([
  "godot_3", "godot_4", "has_main_scene", "has_autoloads",
  "has_input_map", "has_editor_plugins", "has_layer_names",
  "has_physics_config", "has_gui_config", "has_debug_config",
  "has_gdscript", "has_csharp", "has_scenes", "has_resources",
  "has_shaders", "language_csharp", "renderer_forward_plus",
  "renderer_mobile", "renderer_compatibility",
]);
const GODOT_KEYS = ["godot_context_enabled", "reason", "engine_major",
  "tags", "file_counts_by_extension", "suggested_waitlist_interest",
  "waitlist_joined", "contextual_topic", "code_included",
  "identities_included", "spend_authorized", "external_send_authorized"];
const ROUTE_KEYS = ["route", "allowed", "reason", "attempts",
  "fallback_used", "next_action", "key_source", "logging_badge",
  "badge_required", "pool_cents_to_reserve", "pool_cents_spent",
  "spend_authorized", "external_send_authorized", "identities_included"];
const LINE_KEYS = ["render", "reason", "line", "label", "kind",
  "spend_authorized", "external_send_authorized", "code_included",
  "identities_included"];
const KILL_KEYS = ["surface", "allowed", "reason", "fail_closed",
  "spend_authorized", "external_send_authorized", "identities_included"];

function killAllows(kills: unknown, surface: string): [boolean, string] {
  if (!isRec(kills)) return [false, "kill_state_missing_denied"];
  const d = kills[surface];
  if (!isRec(d) || !exactKeys(d, KILL_KEYS) || d.surface !== surface ||
      d.fail_closed !== true || !cleanFlags(d) ||
      typeof d.allowed !== "boolean" || !reasonOk(d.reason))
    return [false, "kill_decision_invalid_denied"];
  if (!d.allowed) return [false, `kill_switch:${d.reason as string}`];
  return [true, "kill_all_clear"];
}

function godotContext(d: unknown): Rec {
  const off: Rec = { enabled: false, reason: "not_checked",
    engine_major: null, tags: [], file_counts_by_extension: {},
    contextual_topic: null, suggested_waitlist_interest: null,
    waitlist_joined: false };
  if (d == null) return off;
  if (!isRec(d) || !exactKeys(d, GODOT_KEYS) || !cleanFlags(d) ||
      d.code_included !== false || d.waitlist_joined !== false ||
      typeof d.godot_context_enabled !== "boolean" || !reasonOk(d.reason))
    return { ...off, reason: "godot_decision_invalid" };
  if (!d.godot_context_enabled) {
    if (d.engine_major !== null || !Array.isArray(d.tags) ||
        d.tags.length !== 0 || d.contextual_topic !== null ||
        d.suggested_waitlist_interest !== null)
      return { ...off, reason: "godot_decision_invalid" };
    return { ...off, reason: d.reason };
  }
  const tags = d.tags, counts = d.file_counts_by_extension;
  if ((d.engine_major !== 3 && d.engine_major !== 4) ||
      !Array.isArray(tags) ||
      JSON.stringify(tags) !== JSON.stringify([...new Set(tags)].sort()) ||
      !tags.every((t) => typeof t === "string" && ALLOWED_TAGS.has(t)) ||
      !isRec(counts) ||
      !Object.entries(counts).every(([k, v]) =>
        /^\.[a-z0-9]{1,12}$/.test(k) && Number.isInteger(v) && (v as number) >= 0) ||
      d.contextual_topic !== "godot" ||
      d.suggested_waitlist_interest !== "godot")
    return { ...off, reason: "godot_decision_invalid" };
  return { enabled: true, reason: d.reason, engine_major: d.engine_major,
    tags: [...tags],
    file_counts_by_extension: Object.fromEntries(
      Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))),
    contextual_topic: "godot", suggested_waitlist_interest: "godot",
    waitlist_joined: false };
}

function routeCheck(d: unknown): [boolean, string] {
  if (d == null) return [false, "no_route_decision"];
  if (!isRec(d) || !exactKeys(d, ROUTE_KEYS) || !cleanFlags(d) ||
      d.pool_cents_spent !== 0 || typeof d.allowed !== "boolean" ||
      !reasonOk(d.reason) || typeof d.fallback_used !== "boolean" ||
      !Array.isArray(d.attempts) ||
      d.attempts.some((a) => !isRec(a) ||
        !exactKeys(a, ["route", "allowed", "reason"]) ||
        !(SESSION_ROUTES as readonly unknown[]).includes(a.route) ||
        typeof a.allowed !== "boolean" || !reasonOk(a.reason)))
    return [false, "route_decision_invalid_denied"];
  if (!d.allowed) {
    if (d.route !== null || d.next_action !== null ||
        d.pool_cents_to_reserve !== 0 || d.logging_badge !== null)
      return [false, "route_decision_invalid_denied"];
    return [false, d.reason as string];
  }
  const route = d.route, reserve = d.pool_cents_to_reserve,
    badge = d.logging_badge;
  if (typeof route !== "string" ||
      !(SESSION_ROUTES as readonly string[]).includes(route) ||
      d.next_action !== NEXT_ACTION[route] ||
      !Number.isInteger(reserve) || (reserve as number) < 0)
    return [false, "route_decision_invalid_denied"];
  let ok: boolean;
  if (route === "byok")
    ok = (d.key_source === "env" || d.key_source === "prompt") &&
      badge === null && reserve === 0 && d.badge_required === false;
  else if (route === "promo")
    ok = d.key_source === null && reserve === 0 &&
      d.badge_required === true && typeof badge === "string" &&
      badge.trim() !== "" && badge.length <= 120 &&
      badge.toLowerCase().includes("log");
  else
    ok = d.key_source === null && badge === null &&
      d.badge_required === false;
  return ok ? [true, d.reason as string]
    : [false, "route_decision_invalid_denied"];
}

function lineCheck(d: unknown): [boolean, string, string | null,
    string | null, string | null] {
  if (d == null) return [false, "no_line_decision", null, null, null];
  if (!isRec(d) || !exactKeys(d, LINE_KEYS) || !cleanFlags(d) ||
      d.code_included !== false || typeof d.render !== "boolean" ||
      !reasonOk(d.reason))
    return [false, "line_decision_invalid", null, null, null];
  if (!d.render) {
    if (d.line !== null || d.label !== null || d.kind !== null)
      return [false, "line_decision_invalid", null, null, null];
    return [false, d.reason as string, null, null, null];
  }
  const label = d.kind === "house" ? "House"
    : d.kind === "sponsor" ? "Sponsored" : null;
  const line = d.line;
  if (label === null || d.label !== label || typeof line !== "string" ||
      !line.startsWith(`${label}: `) || line !== line.trim() ||
      line.includes("\n") || line.includes("\r") || line.length > 132 ||
      line.toLowerCase().includes("http") || line.includes("`"))
    return [false, "line_decision_invalid", null, null, null];
  return [true, d.reason as string, line, label, d.kind as string];
}

export function planSessionStart(input: {
  godot_decision?: unknown; route_decision?: unknown;
  line_decision?: unknown; kill_decisions?: unknown;
} = {}): Rec {
  const [routeOk, routeReason] = routeCheck(input.route_decision);
  const plan: Rec = {
    start_allowed: false, reason: routeReason, route: null,
    next_action: null, key_source: null, logging_badge: null,
    badge_required: false, pool_cents_to_reserve: 0,
    pool_cents_spent: 0, fallback_used: false, attempts: [],
    godot_context: godotContext(input.godot_decision),
    footer_line: null, line_label: null, line_kind: null,
    line_reason: "session_not_started", kill_reasons: {},
    spend_authorized: false, external_send_authorized: false,
    code_included: false, identities_included: false,
  };
  const rd = input.route_decision;
  if (!routeOk) {
    if (isRec(rd) && Array.isArray(rd.attempts))
      plan.attempts = rd.attempts.filter((a) => isRec(a) &&
        exactKeys(a, ["route", "allowed", "reason"]));
    return plan;
  }
  const route = (rd as Rec).route as string;
  plan.attempts = [...((rd as Rec).attempts as unknown[])];
  plan.fallback_used = (rd as Rec).fallback_used;
  const surface = KILL_SURFACE[route];
  const killReasons = plan.kill_reasons as Rec;
  if (surface) {
    const [allowed, kr] = killAllows(input.kill_decisions, surface);
    killReasons[surface] = kr;
    if (!allowed) { plan.reason = kr; return plan; }
  } else killReasons.byok = "byok_not_kill_gated";
  Object.assign(plan, {
    start_allowed: true, reason: routeReason, route,
    next_action: (rd as Rec).next_action,
    key_source: (rd as Rec).key_source,
    logging_badge: (rd as Rec).logging_badge,
    badge_required: (rd as Rec).badge_required,
    pool_cents_to_reserve: (rd as Rec).pool_cents_to_reserve,
  });
  let [render, lineReason, line, label, kind] =
    lineCheck(input.line_decision);
  if (render) {
    const [allowed, kr] = killAllows(input.kill_decisions, "sponsor_line");
    killReasons.sponsor_line = kr;
    if (!allowed) {
      render = false; lineReason = kr; line = label = kind = null;
    }
  }
  Object.assign(plan, {
    footer_line: render ? line : null,
    line_label: render ? label : null,
    line_kind: render ? kind : null, line_reason: lineReason,
  });
  return plan;
}

// ---------- cache prefix ----------
export class CachePrefixError extends Error {}
const HEAD_KINDS = ["system", "tools", "project_context"];
const TAIL_KINDS = ["user", "assistant", "tool_result", "summary"];
const MAX_SEGMENT = 262144, MAX_HEAD = 524288;
const REF = /^[a-z0-9][a-z0-9._-]{1,63}$/;
type Seg = [string, Buffer];

function validateSegment(raw: unknown, zone: "head" | "tail"): Seg {
  if (!isRec(raw) || !exactKeys(raw, ["kind", "text"]))
    throw new CachePrefixError("segment keys must be exact kind+text");
  const kind = raw.kind;
  if (kind === "sponsor" || kind === "house_ad" || kind === "advertiser")
    throw new CachePrefixError("sponsor copy is never a prompt segment");
  const allowed = zone === "head" ? HEAD_KINDS : TAIL_KINDS;
  if (typeof kind !== "string" || !allowed.includes(kind))
    throw new CachePrefixError(`${String(kind)} cannot enter the ${zone}`);
  if (typeof raw.text !== "string" || raw.text === "" ||
      raw.text.includes("\0"))
    throw new CachePrefixError("segment text must be non-empty, no NUL");
  const data = Buffer.from(raw.text, "utf8");
  if (data.length > MAX_SEGMENT)
    throw new CachePrefixError("segment too large");
  return [kind, data];
}
const frame = ([k, d]: Seg) =>
  Buffer.concat([Buffer.from(`${k}:${d.length}:`), d]);
const hashParts = (parts: Buffer[]) => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest("hex");
};

export class CachePrefixSession {
  route: string; provider_ref: string; model_ref: string;
  epoch = 0;
  #head: Seg[] = []; #headHash: string | null = null;
  #prevHeadHash: string | null = null;
  #tail: Seg[] = []; #tailHash: string | null = null;
  #denials: Record<string, number> = {};
  constructor(route: string, providerRef: string, modelRef: string) {
    if (!(SESSION_ROUTES as readonly string[]).includes(route))
      throw new CachePrefixError("unknown route");
    for (const [n, v] of [["provider_ref", providerRef],
        ["model_ref", modelRef]] as const)
      if (typeof v !== "string" || !REF.test(v))
        throw new CachePrefixError(`${n} must be an opaque ref`);
    this.route = route; this.provider_ref = providerRef;
    this.model_ref = modelRef;
  }
  #deny(reason: string): Rec {
    this.#denials[reason] = (this.#denials[reason] ?? 0) + 1;
    return { allowed: false, reason, epoch: this.epoch,
      route: this.route, head_hash: this.#headHash,
      tail_hash: this.#tailHash, spend_authorized: false,
      external_send_authorized: false, identities_included: false };
  }
  #plan(reason: string): Rec {
    const headBytes = this.#head.reduce((n, [, d]) => n + d.length, 0);
    const tailBytes = this.#tail.reduce((n, [, d]) => n + d.length, 0);
    return { allowed: true, reason, epoch: this.epoch,
      route: this.route, head_hash: this.#headHash,
      prev_head_hash: this.#prevHeadHash, tail_hash: this.#tailHash,
      cache_breakpoint_bytes: headBytes, tail_bytes: tailBytes,
      total_bytes: headBytes + tailBytes,
      tail_segments: this.#tail.length, spend_authorized: false,
      external_send_authorized: false, identities_included: false };
  }
  freezeHead(segments: unknown): Rec {
    if (this.#headHash !== null) return this.#deny("head_already_frozen");
    return this.#installHead(segments, "head_frozen");
  }
  #installHead(segments: unknown, reason: string): Rec {
    if (!Array.isArray(segments) || segments.length === 0)
      throw new CachePrefixError("head needs at least one segment");
    const head = segments.map((s) => validateSegment(s, "head"));
    const order = head.map(([k]) => HEAD_KINDS.indexOf(k));
    if (JSON.stringify(order) !== JSON.stringify([...order].sort((a, b) => a - b)) ||
        new Set(head.map(([k]) => k)).size !== head.length)
      throw new CachePrefixError("head kinds once each, system/tools/context");
    if (head.reduce((n, [, d]) => n + d.length, 0) > MAX_HEAD)
      throw new CachePrefixError("head too large");
    this.#prevHeadHash = this.#headHash;
    this.#head = head;
    const seed = Buffer.from(this.#prevHeadHash ?? "genesis");
    this.#headHash = hashParts([seed, ...head.map(frame)]);
    this.#tail = []; this.#tailHash = this.#headHash;
    return this.#plan(reason);
  }
  appendTail(segment: unknown, epoch?: number): Rec {
    if (this.#headHash === null) return this.#deny("head_not_frozen");
    if (epoch !== undefined && epoch !== this.epoch)
      return this.#deny("stale_epoch_denied");
    const seg = validateSegment(segment, "tail");
    this.#tailHash = hashParts([Buffer.from(this.#tailHash as string),
      Buffer.from(String(this.#tail.length)), frame(seg)]);
    this.#tail.push(seg);
    return this.#plan("tail_appended");
  }
  requestRouteChange(route: string, providerRef?: string,
      modelRef?: string): Rec {
    if (route === this.route &&
        (providerRef === undefined || providerRef === this.provider_ref) &&
        (modelRef === undefined || modelRef === this.model_ref))
      return this.#plan("route_unchanged");
    return this.#deny("route_pinned_denied");
  }
  checkCandidate(headSegments: unknown, tailSegments: unknown,
      opts: { epoch?: number; route?: string } = {}): Rec {
    if (opts.route !== undefined && opts.route !== this.route)
      return this.#deny("route_pinned_denied");
    if (opts.epoch !== undefined && opts.epoch !== this.epoch)
      return this.#deny("stale_epoch_denied");
    if (this.#headHash === null) return this.#deny("head_not_frozen");
    if (!Array.isArray(headSegments) || !Array.isArray(tailSegments))
      throw new CachePrefixError("candidate segments must be lists");
    const head = headSegments.map((s) => validateSegment(s, "head"));
    const tail = tailSegments.map((s) => validateSegment(s, "tail"));
    const eq = (a: Seg[], b: Seg[]) => a.length === b.length &&
      a.every(([k, d], i) => { const o = b[i]; return o !== undefined && k === o[0] && d.equals(o[1]); });
    const sortedEq = (a: Seg[], b: Seg[]) => eq(
      [...a].sort((x, y) => frame(x).compare(frame(y))),
      [...b].sort((x, y) => frame(x).compare(frame(y))));
    if (!eq(head, this.#head))
      return this.#deny(sortedEq(head, this.#head)
        ? "head_reorder_denied" : "head_mutation_denied");
    if (tail.length < this.#tail.length)
      return this.#deny("tail_truncation_denied");
    if (!eq(tail.slice(0, this.#tail.length), this.#tail))
      return this.#deny(sortedEq(tail.slice(0, this.#tail.length), this.#tail)
        ? "tail_reorder_denied" : "tail_mutation_denied");
    const plan = this.#plan("append_only_extension");
    plan.extension_segments = tail.length - this.#tail.length;
    return plan;
  }
  compact(headSegments: unknown, summaryText?: string): Rec {
    if (this.#headHash === null) return this.#deny("head_not_frozen");
    const summary = summaryText === undefined ? null
      : validateSegment({ kind: "summary", text: summaryText }, "tail");
    const plan = this.#installHead(headSegments, "compacted");
    this.epoch += 1; plan.epoch = this.epoch;
    if (summary) {
      this.#tailHash = hashParts([Buffer.from(this.#tailHash as string),
        Buffer.from("0"), frame(summary)]);
      this.#tail.push(summary);
      Object.assign(plan, this.#plan("compacted"));
      plan.epoch = this.epoch;
    }
    return plan;
  }
  assemble(): Rec {
    if (this.#headHash === null) return this.#deny("head_not_frozen");
    const seed = Buffer.from(this.#prevHeadHash ?? "genesis");
    if (hashParts([seed, ...this.#head.map(frame)]) !== this.#headHash)
      return this.#deny("head_mutation_denied");
    const plan = this.#plan("assembled");
    plan.prompt_bytes = Buffer.concat(
      [...this.#head, ...this.#tail].map(([, d]) => d));
    return plan;
  }
  aggregateReport(): Rec {
    return { route: this.route, epoch: this.epoch,
      head_hash: this.#headHash, prev_head_hash: this.#prevHeadHash,
      tail_hash: this.#tailHash, head_segments: this.#head.length,
      tail_segments: this.#tail.length,
      denial_counts: Object.fromEntries(
        Object.entries(this.#denials).sort(([a], [b]) => a.localeCompare(b))),
      identities_included: false, spend_authorized: false,
      external_send_authorized: false };
  }
}

// ---------- Godot tool manifest ----------
export class GodotToolManifestError extends Error {}
const READ_TOOLS: [string, string][] = [
  ["godot_project_read", "project_config"],
  ["godot_scene_read", "scene"],
  ["godot_script_read", "script"],
];
const WRITE_TOOLS: [string, string][] = [
  ["godot_scene_write", "scene"],
  ["godot_script_write", "script"],
  ["godot_project_settings_write", "project_config"],
];
const CHECK_TOOL: [string, string] = ["godot_headless_check", "project"];
const TOOL_TARGET = new Map([...READ_TOOLS, CHECK_TOOL, ...WRITE_TOOLS]);
const WRITE_REFS = WRITE_TOOLS.map(([r]) => r);
export const MAX_TIMEOUT_SECONDS = 300;
const CHECK_STEPS = ["load_project", "parse_scenes",
  "parse_scripts", "report_counts"];
const MANIFEST_KEYS = ["tools", "read_only_default",
  "write_tools_enabled", "spend_authorized",
  "external_send_authorized", "identities_included",
  "paths_included", "code_included"];
const TOOL_KEYS = ["tool_ref", "kind", "target_kind", "access",
  "requires_opt_in", "enabled", "reason", "input_fields"];

function validateOptIns(optIns?: unknown): string[] {
  if (optIns === undefined || optIns === null) return [];
  if (!Array.isArray(optIns))
    throw new GodotToolManifestError("write opt-ins must be a list of tool_refs");
  const seen = new Set<string>();
  for (const ref of optIns) {
    if (typeof ref !== "string" || !WRITE_REFS.includes(ref))
      throw new GodotToolManifestError(
        "write opt-in must name a known write tool; no blanket write opt-in");
    if (seen.has(ref))
      throw new GodotToolManifestError("duplicate write opt-in");
    seen.add(ref);
  }
  return [...optIns] as string[];
}
const toolDef = (ref: string, target: string, kind: string,
    enabled: boolean, reason: string): Rec => ({
  tool_ref: ref, kind, target_kind: target,
  access: kind === "write" ? "write" : "read_only",
  requires_opt_in: kind === "write", enabled, reason,
  input_fields: kind === "headless_check"
    ? ["timeout_seconds"] : ["target_kind"],
});

export function buildGodotToolManifest(writeOptIns?: unknown): Rec {
  const opted = new Set(validateOptIns(writeOptIns));
  const tools = [
    ...READ_TOOLS.map(([r, t]) =>
      toolDef(r, t, "read", true, "read_only_default")),
    toolDef(CHECK_TOOL[0], CHECK_TOOL[1], "headless_check", true,
      "plan_only_read_only"),
    ...WRITE_TOOLS.map(([r, t]) => opted.has(r)
      ? toolDef(r, t, "write", true, "explicit_write_opt_in")
      : toolDef(r, t, "write", false, "write_opt_in_required")),
  ];
  return { tools, read_only_default: true,
    write_tools_enabled: [...opted].sort(), spend_authorized: false,
    external_send_authorized: false, identities_included: false,
    paths_included: false, code_included: false };
}

export function validateGodotToolManifest(raw: unknown,
    writeOptIns?: unknown): Rec {
  const opted = new Set(validateOptIns(writeOptIns));
  if (!isRec(raw) || !exactKeys(raw, MANIFEST_KEYS))
    throw new GodotToolManifestError("manifest keys must be exact");
  if (raw.read_only_default !== true || raw.spend_authorized !== false ||
      raw.external_send_authorized !== false ||
      raw.identities_included !== false || raw.paths_included !== false ||
      raw.code_included !== false)
    throw new GodotToolManifestError(
      "manifest flags must stay read-only, no spend, no identities, paths, or code");
  if (JSON.stringify([...opted].sort()) !==
        JSON.stringify(raw.write_tools_enabled) ||
      !Array.isArray(raw.tools))
    throw new GodotToolManifestError(
      "write_tools_enabled must match exact opt-ins");
  const seen = new Set<string>();
  for (const tool of raw.tools) {
    if (!isRec(tool) || !exactKeys(tool, TOOL_KEYS))
      throw new GodotToolManifestError("tool definition keys must be exact");
    const ref = tool.tool_ref;
    if (typeof ref !== "string" || !TOOL_TARGET.has(ref) || seen.has(ref))
      throw new GodotToolManifestError("unknown or duplicate tool_ref");
    seen.add(ref);
    const kind = WRITE_REFS.includes(ref) ? "write"
      : ref === CHECK_TOOL[0] ? "headless_check" : "read";
    if (tool.kind !== kind || tool.target_kind !== TOOL_TARGET.get(ref) ||
        tool.access !== (kind === "write" ? "write" : "read_only") ||
        tool.requires_opt_in !== (kind === "write") ||
        typeof tool.enabled !== "boolean" || !reasonOk(tool.reason) ||
        JSON.stringify(tool.input_fields) !== JSON.stringify(
          kind === "headless_check" ? ["timeout_seconds"] : ["target_kind"]))
      throw new GodotToolManifestError(
        "tool definition does not match coarse shape");
    if (kind === "write" && tool.enabled && !opted.has(ref))
      throw new GodotToolManifestError(
        "write tool enabled without explicit opt-in");
    if (kind !== "write" && !tool.enabled)
      throw new GodotToolManifestError("read/check tool must stay enabled");
  }
  if (seen.size !== TOOL_TARGET.size)
    throw new GodotToolManifestError("manifest must name exactly the known tools");
  return raw;
}

export function planGodotHeadlessCheck(context: unknown): Rec {
  const keys = ["godot_detected", "major_version", "scene_count",
    "script_count", "timeout_seconds"];
  if (!isRec(context) || !exactKeys(context, keys))
    throw new GodotToolManifestError("check context keys must be exact");
  if (typeof context.godot_detected !== "boolean")
    throw new GodotToolManifestError("godot_detected must be a bool");
  const int = (n: string, v: unknown, lo = 0) => {
    if (!Number.isInteger(v) || (v as number) < lo)
      throw new GodotToolManifestError(`${n} must be an int >= ${lo}`);
  };
  if (context.major_version !== null) int("major_version", context.major_version, 1);
  int("scene_count", context.scene_count);
  int("script_count", context.script_count);
  int("timeout_seconds", context.timeout_seconds, 1);
  const base: Rec = { tool_ref: CHECK_TOOL[0], executes: false,
    network: false, spend_authorized: false,
    external_send_authorized: false, identities_included: false,
    paths_included: false, code_included: false };
  if (!context.godot_detected)
    return { ...base, allowed: false, reason: "no_godot_project_detected",
      steps: [], timeout_seconds: 0, scene_count: 0, script_count: 0 };
  if (context.major_version === null)
    return { ...base, allowed: false, reason: "godot_version_unknown_denied",
      steps: [], timeout_seconds: 0, scene_count: 0, script_count: 0 };
  return { ...base, allowed: true, reason: "check_plan_ready",
    steps: [...CHECK_STEPS],
    timeout_seconds: Math.min(context.timeout_seconds as number,
      MAX_TIMEOUT_SECONDS),
    scene_count: context.scene_count, script_count: context.script_count };
}

// ---------- /v1/config views ----------
export function sessionStartConfigView(): Rec {
  return { routes: [...SESSION_ROUTES],
    next_actions: { ...NEXT_ACTION },
    kill_surfaces: { ...KILL_SURFACE, sponsor_line: "sponsor_line" },
    byok_kill_gated: false, promo_badge_required: true,
    pool_spent_at_start_cents: 0, denied_start_sanitised: true,
    spend_authorized: false };
}
export function cachePrefixConfigView(): Rec {
  return { head_kinds: [...HEAD_KINDS], tail_kinds: [...TAIL_KINDS],
    route_pinned: true, append_only_tail: true,
    sponsor_copy_in_prompt: false,
    compaction: "new_epoch_prev_hash_chained",
    max_head_bytes: MAX_HEAD, max_segment_bytes: MAX_SEGMENT };
}
export function godotToolsConfigView(): Rec {
  return buildGodotToolManifest();
}
