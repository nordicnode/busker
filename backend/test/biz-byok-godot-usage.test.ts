import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ByokErrorSurface,
  ByokErrorSurfaceError,
  GodotSceneWritePlanError,
  GodotSceneWritePlans,
  UsageCapMessageError,
  UsageCapMessenger,
  byokErrorConfigView,
  formatDollars,
  godotSceneWriteConfigView,
  usageCapConfigView,
} from "../src/biz-byok-godot-usage.ts";

const err = (kind = "timeout", kw: Record<string, unknown> = {}) => ({
  provider_ref: "provider-a", error_kind: kind,
  key_source: "environment", status_code: null,
  attempt: 1, max_attempts: 3, retry_after_seconds: null,
  fallback_options: [], ...kw,
});

test("byok transient kinds retry same route, bounded wait", () => {
  const s = new ByokErrorSurface();
  for (const [kind, status] of [
    ["timeout", null], ["connection", null],
    ["server_error", 503], ["rate_limited", 429],
  ] as const) {
    const d = s.surface(err(kind, { status_code: status }));
    assert.equal(d.will_retry, true, kind);
    assert.equal(d.action, "retry_same_route");
    assert.equal(d.same_route_only, true);
    assert.equal(d.pool_spend_cents, 0);
    assert.equal(d.key_included, false);
  }
  assert.equal(s.surface(err("timeout", { attempt: 2 }))
    .wait_seconds, 2);
  const capped = s.surface(err("rate_limited", {
    status_code: 429, retry_after_seconds: 900,
  }));
  assert.equal(capped.wait_seconds, 60);
  assert.equal(capped.wait_capped, true);
  assert.equal(s.surface(err("rate_limited", {
    status_code: 429, retry_after_seconds: 9,
  })).wait_seconds, 9);
});

test("byok exhausted fallback is stated choice, never silent", () => {
  const s = new ByokErrorSurface();
  const d = s.surface(err("timeout", {
    attempt: 3, fallback_options: ["promo", "pool"],
  }));
  assert.equal(d.will_retry, false);
  assert.equal(d.action, "choose_fallback_or_stop");
  assert.equal(d.fallback_requires_user_choice, true);
  assert.equal(d.fallback_used, false);
  assert.equal(d.pool_fallback_requires_received_funding, true);
  assert.match(String(d.user_message), /will not switch silently/);
  assert.match(String(d.user_message), /received funding/);
  const stop = s.surface(err("timeout", { attempt: 3 }));
  assert.equal(stop.action, "stop_no_retry");
  assert.equal(stop.attempts_left, 0);
});

test("byok non-retryable kinds never auto-retry", () => {
  const s = new ByokErrorSurface();
  for (const [kind, status] of [
    ["auth_rejected", 401], ["quota_exhausted", 402],
    ["bad_request", 400], ["content_blocked", 403],
    ["model_unavailable", 404], ["unknown", 418],
  ] as const) {
    const d = s.surface(err(kind, { status_code: status }));
    assert.equal(d.will_retry, false, kind);
    assert.equal(d.retryable, false);
    assert.equal(d.wait_seconds, 0);
    assert.equal(d.pool_spend_cents, 0);
  }
});

test("byok key source only, missing-key setup stated", () => {
  const s = new ByokErrorSurface();
  assert.match(String(s.surface(err("auth_rejected", {
    status_code: 403,
  })).user_message), /Key source: environment\./);
  assert.match(String(s.surface(err("auth_rejected", {
    status_code: 401, key_source: "prompt",
  })).user_message), /Key source: prompt\./);
  const missing = s.surface(err("key_missing", {
    key_source: "none",
  }));
  assert.equal(missing.action, "set_key_source");
  assert.match(String(missing.user_message),
    /Key source: none set\./);
  assert.throws(() => s.surface(err("key_missing")),
    ByokErrorSurfaceError);
  assert.throws(() => s.surface(err("timeout", {
    key_source: "none",
  })), ByokErrorSurfaceError);
});

test("byok status must agree, bounds and rejects", () => {
  const s = new ByokErrorSurface();
  assert.throws(() => s.surface(err("auth_rejected", {
    status_code: 500,
  })), ByokErrorSurfaceError);
  assert.throws(() => s.surface(err("connection", {
    status_code: 503,
  })), ByokErrorSurfaceError);
  assert.equal(s.surface(err("timeout", {
    status_code: 504,
  })).will_retry, true);
  assert.throws(() => s.surface(err("timeout", { attempt: 4 })),
    ByokErrorSurfaceError);
  assert.throws(() => s.surface(err("timeout", {
    attempt: 6, max_attempts: 6,
  })), ByokErrorSurfaceError);
  assert.throws(() => s.surface(err("timeout", {
    attempt: true,
  })), ByokErrorSurfaceError);
  assert.throws(() => s.surface(err("timeout", {
    fallback_options: ["cash"],
  })), ByokErrorSurfaceError);
  assert.throws(() => s.surface(err("timeout", {
    fallback_options: ["pool", "pool"],
  })), ByokErrorSurfaceError);
  assert.throws(() => s.surface({
    ...err(), api_key: "sk-secret",
  }), ByokErrorSurfaceError);
  assert.throws(() => s.surface({
    ...err(), provider_message: "raw failure",
  }), ByokErrorSurfaceError);
  assert.throws(() => s.surface({
    ...err(), email: "a@b.example",
  }), ByokErrorSurfaceError);
  assert.throws(() => s.surface({ ...err(), theme: "dark" }),
    ByokErrorSurfaceError);
  assert.throws(() => s.surface(err("timeout", {
    provider_ref: "Provider A",
  })), ByokErrorSurfaceError);
});

test("byok aggregate counts only, config terms", () => {
  const s = new ByokErrorSurface();
  s.surface(err());
  s.surface(err("auth_rejected", { status_code: 401 }));
  const report = s.aggregateReport();
  assert.equal(report.surfaced, 2);
  assert.deepEqual(report.by_kind,
    { auth_rejected: 1, timeout: 1 });
  assert.equal(report.pool_spend_cents, 0);
  assert.equal(report.key_included, false);
  assert.ok(!JSON.stringify(report).includes("provider-a"));
  const view = byokErrorConfigView();
  assert.equal(view.key_value_accepted, false);
  assert.equal(view.spend_authorized, false);
  assert.equal(view.pool_spend_cents, 0);
});

// ---------- Godot write plan ----------
const H1 = "a".repeat(64);
const H2 = "b".repeat(64);
const H3 = "c".repeat(64);
const change = (ref = "chg-1", kind = "scene",
  kw: Record<string, unknown> = {}) => ({
  change_ref: ref, target_kind: kind, change_kind: "modify",
  nodes_added: 2, nodes_removed: 1, lines_added: 10,
  lines_removed: 4, before_sha256: H1, after_sha256: H2, ...kw,
});
const plan = (kw: Record<string, unknown> = {}) => ({
  plan_ref: "plan-1", day: 100, godot_detected: true,
  major_version: 4,
  changes: [change(), change("chg-2", "script")], ...kw,
});
const approval = (kw: Record<string, unknown> = {}) => ({
  plan_ref: "plan-1", approved_kinds: ["scene", "script"],
  day: 100, expires_day: 103, ...kw,
});
const registry = (
  optIns: unknown = ["godot_scene_write", "godot_script_write"],
) => new GodotSceneWritePlans(optIns);
const checkResult = (kw: Record<string, unknown> = {}) => ({
  plan_ref: "plan-1", day: 101, status: "passed",
  scenes_checked: 1, scripts_checked: 1, errors: 0,
  warnings: 0, ...kw,
});

test("godot plan gated until approval covers every kind", () => {
  const r = registry();
  const d = r.propose(plan());
  assert.equal(d.allowed, true);
  assert.equal(d.reason, "approval_required");
  assert.equal(d.write_allowed, false);
  assert.equal(d.executes, false);
  assert.equal(d.headless_check_required_after, true);
  assert.equal(d.scene_changes, 1);
  assert.equal(d.script_changes, 1);
  assert.equal(r.approve(approval({
    approved_kinds: ["scene"],
  })).reason, "approval_partial_kinds");
  const full = r.approve(approval({
    approved_kinds: ["script"],
  }));
  assert.equal(full.reason, "write_plan_approved");
  assert.equal(full.write_allowed, true);
  assert.equal(r.status("plan-1", 103).write_allowed, true);
  assert.equal(r.status("plan-1", 104).reason,
    "approval_expired");
});

test("godot opt-in gate exact per kind, comes first", () => {
  const r = registry(["godot_scene_write"]);
  assert.equal(r.propose(plan()).reason,
    "write_opt_in_required");
  assert.equal(r.approve(approval()).write_allowed, false);
  assert.throws(() => new GodotSceneWritePlans(["all"]),
    GodotSceneWritePlanError);
  assert.throws(
    () => new GodotSceneWritePlans(["godot_scene_read"]),
    GodotSceneWritePlanError);
  assert.throws(() => registry(
    ["godot_scene_write", "godot_scene_write"]),
  GodotSceneWritePlanError);
});

test("godot fail-closed proposals change no state", () => {
  const r = registry();
  assert.equal(r.propose(plan({ godot_detected: false })).reason,
    "no_godot_project_denied");
  assert.equal(r.propose(plan({ major_version: null })).reason,
    "godot_major_unknown_denied");
  assert.equal(r.propose(plan({ changes: [] })).reason,
    "empty_change_set_denied");
  assert.equal(r.status("plan-1", 100).reason,
    "plan_unknown_denied");
  const many = Array.from({ length: 51 },
    (_, i) => change(`chg-${i}`));
  assert.equal(r.propose(plan({ changes: many })).reason,
    "change_cap_exceeded_denied");
  assert.equal(r.propose(plan({
    changes: [change("chg-1", "scene", { lines_added: 10001 })],
  })).reason, "line_cap_exceeded_denied");
});

test("godot replay noop, changed plan conflict, approval shape", () => {
  const r = registry();
  r.propose(plan());
  assert.equal(r.propose(plan()).reason, "plan_replay_noop");
  assert.equal(r.propose(plan({ changes: [change()] })).reason,
    "plan_id_conflict");
  assert.throws(() => r.approve(approval({
    approved_kinds: ["all"],
  })), GodotSceneWritePlanError);
  assert.throws(() => r.approve(approval({
    approved_kinds: ["project_config"],
  })), GodotSceneWritePlanError);
  assert.throws(() => r.approve(approval({ expires_day: 108 })),
    GodotSceneWritePlanError);
  assert.equal(r.approve(approval({ plan_ref: "plan-9" })).reason,
    "plan_unknown_denied");
});

test("godot write report gated, then check required, completes", () => {
  const r = registry();
  r.propose(plan());
  assert.equal(r.reportWrite({
    plan_ref: "plan-1", day: 100, files_changed: 2,
  }).reason, "approval_required");
  r.approve(approval());
  assert.equal(r.reportWrite({
    plan_ref: "plan-1", day: 100, files_changed: 1,
  }).reason, "files_changed_mismatch_denied");
  const d = r.reportWrite({
    plan_ref: "plan-1", day: 101, files_changed: 2,
  });
  assert.equal(d.reason, "write_reported_check_required");
  assert.equal(d.state, "check_required");
  assert.equal(d.executes, false);
  assert.equal(r.reportWrite({
    plan_ref: "plan-1", day: 101, files_changed: 2,
  }).reason, "plan_not_proposed_denied");
  assert.equal(r.recordCheck(checkResult({
    scripts_checked: 0,
  })).reason, "check_incomplete_counts_denied");
  assert.equal(r.status("plan-1", 101).state, "check_required");
  const done = r.recordCheck(checkResult({ warnings: 2 }));
  assert.equal(done.reason, "plan_complete");
  assert.equal(done.state, "complete");
  assert.equal(done.warnings, 2);
});

test("godot failed check: coarse rollback, approval again", () => {
  const r = registry();
  r.propose(plan());
  r.approve(approval());
  r.reportWrite({ plan_ref: "plan-1", day: 100, files_changed: 2 });
  assert.equal(r.recordCheck(checkResult({ day: 99 })).reason,
    "check_before_write_denied");
  const d = r.recordCheck(checkResult({
    day: 100, status: "failed", errors: 3,
  }));
  assert.equal(d.reason, "check_failed_rollback_required");
  assert.equal(d.state, "check_failed");
  const rollback = d.rollback_plan as Record<string, unknown>;
  assert.equal(rollback.executes, false);
  assert.equal(rollback.approval_required, true);
  const changes = rollback.changes as Record<string, unknown>[];
  assert.equal(changes[0]?.before_sha256, H2);
  assert.equal(changes[0]?.after_sha256, H1);
  // Check before any write denies, state kept.
  const r2 = registry();
  r2.propose(plan());
  r2.approve(approval());
  assert.equal(r2.recordCheck(checkResult()).reason,
    "check_not_required_denied");
});

test("godot hash consistency, coarse-only rejects, aggregate", () => {
  const r = registry();
  assert.throws(() => r.propose(plan({
    changes: [change("chg-1", "scene", { change_kind: "create" })],
  })), GodotSceneWritePlanError);
  assert.ok(r.propose(plan({
    changes: [change("chg-1", "scene", {
      change_kind: "create", before_sha256: null,
    })],
  })).allowed);
  const r2 = registry();
  assert.throws(() => r2.propose(plan({
    changes: [change("chg-1", "scene", { change_kind: "delete" })],
  })), GodotSceneWritePlanError);
  assert.throws(() => r2.propose(plan({
    changes: [change("chg-1", "scene", { after_sha256: H1 })],
  })), GodotSceneWritePlanError);
  assert.throws(() => r2.propose(plan({
    changes: [change("chg-1", "scene", { after_sha256: "xyz" })],
  })), GodotSceneWritePlanError);
  assert.throws(() => r2.propose(plan({
    changes: [change("chg-1", "project_config")],
  })), GodotSceneWritePlanError);
  assert.throws(() => r2.propose(plan({
    changes: [change(), change()],
  })), GodotSceneWritePlanError);
  assert.throws(() => r2.propose({
    ...plan(), path: "scenes/main.tscn",
  }), GodotSceneWritePlanError);
  assert.throws(() => r2.propose(plan({
    changes: [{ ...change(), scene_name: "Main" }],
  })), GodotSceneWritePlanError);
  assert.throws(() => r2.propose(plan({
    changes: [{ ...change(), code: "extends Node" }],
  })), GodotSceneWritePlanError);
  assert.throws(() => r2.propose({
    ...plan(), sponsor: "Acme",
  }), GodotSceneWritePlanError);
  assert.throws(() => r2.propose(plan({
    changes: [change("chg-1", "scene", { nodes_added: true })],
  })), GodotSceneWritePlanError);
  assert.throws(() => r2.propose(plan({
    changes: [change("chg-1", "scene", { lines_added: 1.5 })],
  })), GodotSceneWritePlanError);
  void H3;
  const r3 = registry();
  r3.propose(plan());
  r3.approve(approval());
  const report = r3.aggregateReport();
  assert.equal(report.plans, 1);
  assert.deepEqual(report.changes_by_kind,
    { scene: 1, script: 1 });
  assert.equal(report.executes, false);
  assert.equal(report.paths_included, false);
  assert.ok(!JSON.stringify(report).includes("plan-1"));
  assert.ok(!JSON.stringify(report).includes(H1));
  const view = godotSceneWriteConfigView();
  assert.equal(view.executes, false);
  assert.equal(view.project_settings_separate_tool, true);
});

// ---------- usage cap ----------
const state = (kw: Record<string, unknown> = {}) => ({
  funding_known: true, pool_available_cents: 2500,
  out_of_pocket_cents: 200, month_cap_cents: 1000,
  byok_available: true, byok_key_source: "environment",
  promo_available: true, promo_opted_in: true, ...kw,
});

test("usage dollars exact, healthy pool no message", () => {
  assert.equal(formatDollars(1000), "$10.00");
  assert.equal(formatDollars(5), "$0.05");
  assert.equal(formatDollars(12345), "$123.45");
  assert.throws(() => formatDollars(true),
    UsageCapMessageError);
  const msg = new UsageCapMessenger();
  const d = msg.decide(state());
  assert.equal(d.allowed, true);
  assert.equal(d.reason, "pool_available_no_cap_message");
  assert.equal(d.message, null);
  assert.equal(d.pool_cents, 2500);
  assert.equal(d.spend_authorized, false);
  assert.equal(d.card_charge_authorized, false);
  assert.deepEqual(d.fallback_options,
    ["byok", "promo", "wait_for_sponsor_pool"]);
  assert.equal(d.promo_badge_required, true);
  assert.equal(d.byok_key_source, "environment");
});

test("usage unknown funding fails closed at pool zero", () => {
  const msg = new UsageCapMessenger();
  const d = msg.decide(state({
    funding_known: false, pool_available_cents: 0,
  }));
  assert.equal(d.allowed, false);
  assert.equal(d.reason, "funding_unknown_pool_zero");
  assert.equal(d.pool_cents, 0);
  assert.match(String(d.message), /\$0\.00/);
  assert.match(String(d.message), /own provider key/);
  assert.match(String(d.message), /logging badge/);
  assert.match(String(d.message), /charged to a card/);
  assert.throws(() => msg.decide(state({
    funding_known: false, pool_available_cents: 1,
  })), UsageCapMessageError);
});

test("usage dollar cap named exactly, breach flagged", () => {
  const msg = new UsageCapMessenger();
  const d = msg.decide(state({ out_of_pocket_cents: 1000 }));
  assert.equal(d.allowed, false);
  assert.equal(d.reason, "dollar_cap_reached");
  assert.equal(d.message_kind, "cap_reached");
  assert.match(String(d.message), /\$10\.00/);
  assert.equal(d.month_cap_dollars, "$10.00");
  assert.equal(d.cap_breach_flagged, false);
  assert.equal(msg.decide(state({ out_of_pocket_cents: 1001 }))
    .cap_breach_flagged, true);
  const lower = msg.decide(state({
    out_of_pocket_cents: 500, month_cap_cents: 500,
  }));
  assert.match(String(lower.message), /\$5\.00/);
  assert.throws(() => msg.decide(state({ month_cap_cents: 1001 })),
    UsageCapMessageError);
  assert.throws(() => msg.decide(state({ month_cap_cents: 0 })),
    UsageCapMessageError);
});

test("usage pool empty pauses, low pool warns lowerable only", () => {
  const msg = new UsageCapMessenger();
  const d = msg.decide(state({ pool_available_cents: 0 }));
  assert.equal(d.allowed, false);
  assert.equal(d.reason, "pool_empty");
  assert.match(String(d.message), /pool is empty/);
  assert.match(String(d.message), /sponsor funds are received/);
  assert.deepEqual(d.fallback_options,
    ["byok", "promo", "wait_for_sponsor_pool"]);
  const low = msg.decide(state({ pool_available_cents: 100 }));
  assert.equal(low.allowed, true);
  assert.equal(low.reason, "pool_low_warning");
  assert.match(String(low.message), /\$1\.00/);
  assert.equal(msg.decide(state({ pool_available_cents: 101 }))
    .message, null);
  const quiet = new UsageCapMessenger(0);
  assert.equal(quiet.decide(state({ pool_available_cents: 50 }))
    .message, null);
  assert.throws(() => new UsageCapMessenger(101),
    UsageCapMessageError);
});

test("usage fallback honesty: opt-in stated, never silent", () => {
  const msg = new UsageCapMessenger();
  const d = msg.decide(state({
    pool_available_cents: 0, promo_opted_in: false,
  }));
  assert.deepEqual(d.fallback_options,
    ["byok", "promo_opt_in_required", "wait_for_sponsor_pool"]);
  assert.equal(d.promo_badge_required, false);
  assert.match(String(d.message),
    /opt in to the free promo model/);
  const wait = msg.decide(state({
    pool_available_cents: 0, byok_available: false,
    byok_key_source: null, promo_available: false,
    promo_opted_in: false,
  }));
  assert.deepEqual(wait.fallback_options,
    ["wait_for_sponsor_pool"]);
  assert.match(String(wait.message),
    /wait for the sponsor-funded pool/);
  assert.ok(!String(wait.message).includes("provider key"));
  const prompt = msg.decide(state({
    pool_available_cents: 0, byok_key_source: "prompt",
  }));
  assert.match(String(prompt.message), /key from prompt/);
  assert.equal(prompt.byok_key_source, "prompt");
  assert.throws(() => msg.decide(state({ byok_key_source: null })),
    UsageCapMessageError);
  assert.throws(() => msg.decide(state({
    byok_key_source: "sk-live-example",
  })), UsageCapMessageError);
  assert.throws(() => msg.decide(state({
    promo_available: false,
  })), UsageCapMessageError);
});

test("usage structural rejects and aggregate", () => {
  const msg = new UsageCapMessenger();
  assert.throws(() => msg.decide({
    ...state(), email: "a@b.example",
  }), UsageCapMessageError);
  assert.throws(() => msg.decide({
    ...state(), sponsor: "Acme",
  }), UsageCapMessageError);
  assert.throws(() => msg.decide({
    ...state(), copy: "Buy Acme",
  }), UsageCapMessageError);
  assert.throws(() => msg.decide({ ...state(), theme: "dark" }),
    UsageCapMessageError);
  assert.throws(() => msg.decide({ funding_known: true }),
    UsageCapMessageError);
  assert.throws(() => msg.decide(state({
    pool_available_cents: true,
  })), UsageCapMessageError);
  assert.throws(() => msg.decide(state({
    pool_available_cents: 1.5,
  })), UsageCapMessageError);
  assert.throws(() => msg.decide(state({
    out_of_pocket_cents: -1,
  })), UsageCapMessageError);
  for (let i = 0; i < 10; i++) msg.decide(state());
  const report = msg.aggregateReport();
  assert.ok((report.decisions as number) >= 10);
  assert.equal(report.month_cap_cents, 1000);
  assert.equal(report.identities_included, false);
  assert.equal(report.sponsor_copy_included, false);
  assert.ok(!JSON.stringify(report).includes("a@b.example"));
  assert.ok(!JSON.stringify(report).includes("Acme"));
  const view = usageCapConfigView();
  assert.equal(view.month_cap_cents, 1000);
  assert.equal(view.unknown_funding_pool_cents, 0);
  assert.equal(view.spend_authorized, false);
});

test("index wires byok_error/godot_scene_write/usage_cap", () => {
  const src = readFileSync("src/index.ts", "utf8");
  assert.match(src, /byok_error: byokErrorConfigView\(\)/);
  assert.match(src,
    /godot_scene_write: godotSceneWriteConfigView\(\)/);
  assert.match(src, /usage_cap: usageCapConfigView\(\)/);
});
