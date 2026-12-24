import assert from "node:assert/strict";
import test from "node:test";
import {
  CHECK_STEPS,
  ConfigPersistenceError,
  HeadlessCheckResultError,
  MAX_CONFIG_BYTES,
  SessionResume,
  SessionResumeError,
  HeadlessCheckResults,
  aggregateConfigReport,
  configPersistenceConfigView,
  defaultPersistedConfig,
  encodePersistedConfig,
  headlessCheckConfigView,
  loadPersistedConfig,
  planPersistedConfigWrite,
  sessionResumeConfigView,
} from "../src/biz-config-resume-headless.ts";

const cfg = (kw: Record<string, unknown> = {}) => ({
  ...defaultPersistedConfig(), ...kw,
});

test("config round trip: route/opt-ins only, canonical, versioned", () => {
  const c = cfg({
    route_choice: "byok", byok_key_source: "environment",
    sponsor_line_opt_in: true,
  });
  const text = encodePersistedConfig(c);
  assert.equal(JSON.parse(text).schema_version, 1);
  assert.ok(text.endsWith("\n"));
  assert.equal(encodePersistedConfig(c), text);
  const r = loadPersistedConfig(text);
  assert.equal(r.loaded, true);
  assert.deepEqual(r.config, c);
  assert.equal(r.needs_first_run, false);
  assert.equal(r.key_stored, false);
  assert.equal(r.spend_authorized, false);
  assert.equal(
    loadPersistedConfig(new TextEncoder().encode(text)).loaded,
    true);
  assert.equal(r.config.sponsor_line_opt_in, true);
  assert.equal(r.config.lab_data_opt_in, false);
});

test("config promo acks and pool choice persist, balance never", () => {
  const promo = cfg({
    route_choice: "promo", promo_badge_ack: true,
    promo_logging_ack: true, lab_data_opt_in: true,
  });
  const r = loadPersistedConfig(encodePersistedConfig(promo));
  assert.equal(r.loaded, true);
  assert.equal(r.config.promo_logging_ack, true);
  const pool = encodePersistedConfig(cfg({ route_choice: "pool" }));
  assert.ok(!pool.includes("cents"));
  assert.equal(loadPersistedConfig(pool).loaded, true);
  const dflt = loadPersistedConfig(
    encodePersistedConfig(defaultPersistedConfig()));
  assert.equal(dflt.needs_first_run, true);
  assert.equal(dflt.config.route_choice, null);
  const plan = planPersistedConfigWrite(cfg({ route_choice: "pool" }));
  assert.equal(plan.allowed, true);
  assert.equal(plan.write_mode, "atomic_replace");
  assert.equal(plan.file_permissions, "0600");
  assert.equal(plan.executes, false);
  assert.equal(plan.bytes, new TextEncoder().encode(plan.text).length);
});

test("config corrupt fails closed to safe default", () => {
  const safe = defaultPersistedConfig();
  for (const payload of [
    "", "{not json", "[1, 2]", "null",
    "x".repeat(MAX_CONFIG_BYTES + 1),
    new Uint8Array([0xff, 0xfe, 0x7b, 0x7d]),
  ]) {
    const r = loadPersistedConfig(payload);
    assert.equal(r.loaded, false);
    assert.deepEqual(r.config, safe);
    assert.equal(r.needs_first_run, true);
  }
});

test("config tampering and unknown version fail closed", () => {
  const env = JSON.parse(encodePersistedConfig(cfg({
    route_choice: "byok", byok_key_source: "prompt",
  })));
  env.config.lab_data_opt_in = true;
  const r = loadPersistedConfig(JSON.stringify(env));
  assert.equal(r.loaded, false);
  assert.equal(r.reason, "config_checksum_mismatch_denied");
  assert.equal(r.config.lab_data_opt_in, false);
  const env2 = JSON.parse(encodePersistedConfig(cfg()));
  env2.schema_version = 99;
  const r2 = loadPersistedConfig(env2);
  assert.equal(r2.reason, "config_version_unknown_denied");
  assert.deepEqual(r2.config, defaultPersistedConfig());
  env2.schema_version = "1";
  assert.equal(loadPersistedConfig(env2).loaded, false);
});

test("config forbidden fields and structural rejects", () => {
  for (const [field, value] of [
    ["api_key", "sk-secret"], ["account_id", "acct-1"],
    ["email", "a@b.example"], ["pool_available_cents", 4000],
  ] as const) {
    const bad = { ...cfg(), [field]: value };
    assert.throws(
      () => encodePersistedConfig(bad), ConfigPersistenceError);
    const env = {
      schema_version: 1, config: bad,
      checksum_sha256: "0".repeat(64),
    };
    assert.deepEqual(
      loadPersistedConfig(env).config, defaultPersistedConfig());
  }
  assert.throws(() => encodePersistedConfig(
    cfg({ route_choice: "card" })), ConfigPersistenceError);
  assert.throws(() => encodePersistedConfig(cfg({
    route_choice: "pool", byok_key_source: "environment",
  })), ConfigPersistenceError);
  assert.throws(() => encodePersistedConfig(
    cfg({ lab_data_opt_in: "yes" })), ConfigPersistenceError);
  assert.throws(() => encodePersistedConfig(
    { route_choice: null }), ConfigPersistenceError);
  assert.throws(() => encodePersistedConfig(
    { ...cfg(), theme: "dark" }), ConfigPersistenceError);
});

test("config legacy v0 migrates without inventing consent", () => {
  const legacy = {
    schema_version: 0,
    config: {
      route_choice: "pool", sponsor_line_opt_in: true,
      lab_data_opt_in: false,
    },
  };
  const r = loadPersistedConfig(JSON.stringify(legacy));
  assert.equal(r.loaded, true);
  assert.equal(r.migrated, true);
  assert.equal(r.config.route_choice, "pool");
  assert.equal(r.config.promo_badge_ack, false);
  assert.equal(r.config.promo_logging_ack, false);
  assert.equal(r.config.byok_key_source, null);
  const bad = structuredClone(legacy);
  (bad.config as Record<string, unknown>).lab_data_opt_in = "yes";
  assert.deepEqual(
    loadPersistedConfig(bad).config, defaultPersistedConfig());
});

test("config aggregate counts only, no identities or secrets", () => {
  const report = aggregateConfigReport([
    loadPersistedConfig(encodePersistedConfig(cfg({
      route_choice: "byok", byok_key_source: "prompt",
      lab_data_opt_in: true,
    }))),
    loadPersistedConfig("{broken"),
  ]);
  assert.equal(report.results, 2);
  assert.equal(report.loaded, 1);
  assert.equal(report.fail_closed, 1);
  assert.equal(report.lab_data_opt_ins, 1);
  assert.equal(report.key_stored, false);
  assert.ok(!JSON.stringify(report).includes("sk-secret"));
  const view = configPersistenceConfigView();
  assert.equal(view.key_value_stored, false);
  assert.equal(view.pool_balance_stored, false);
  assert.equal(view.corrupt_fails_closed_to_safe_default, true);
});

// ---------- session resume ----------
const H0 = "a".repeat(64), T0 = "b".repeat(64);
const H1 = "c".repeat(64), T1 = "d".repeat(64);
const H2 = "e".repeat(64), T2 = "f".repeat(64);
const ckpt = (kw: Record<string, unknown> = {}) => ({
  epoch: 0, route: "byok", provider_ref: "provider-a",
  model_ref: "model-a", prev_head_hash: null,
  prev_tail_hash: null, head_hash: H0, tail_hash: T0,
  tail_segments: 10, head_tokens: 10000, tail_tokens: 5000,
  saved_day: 100, ...kw,
});
const nextCkpt = (kw: Record<string, unknown> = {}) => ckpt({
  epoch: 1, prev_head_hash: H0, prev_tail_hash: T0,
  head_hash: H1, tail_hash: T1, tail_segments: 25,
  saved_day: 101, ...kw,
});

test("resume genesis, linked next, replay, second genesis forked", () => {
  const r = new SessionResume("byok", "provider-a", "model-a");
  const d = r.resume(ckpt(), 100);
  assert.equal(d.allowed, true);
  assert.equal(d.reason, "genesis_resumed");
  assert.equal(d.epoch, 0);
  assert.equal("total_tokens" in d && d.total_tokens, 15000);
  assert.equal(d.spend_authorized, false);
  const d2 = r.resume(nextCkpt(), 101);
  assert.equal(d2.reason, "session_resumed");
  assert.equal(d2.epoch, 1);
  assert.equal(r.resume(nextCkpt(), 101).reason, "resume_replay_noop");
  assert.equal(r.resume(ckpt(), 101).reason, "stale_epoch_denied");
});

test("resume chain breaks, gaps, forks, regression deny, state kept", () => {
  const r = new SessionResume("byok", "provider-a", "model-a");
  r.resume(ckpt(), 100);
  assert.equal(r.resume(nextCkpt({ prev_head_hash: H2 }), 101).reason,
    "hash_chain_break_denied");
  assert.equal(r.resume(nextCkpt({ prev_tail_hash: T2 }), 101).reason,
    "hash_chain_break_denied");
  assert.equal(r.resume(nextCkpt({ epoch: 2 }), 101).reason,
    "epoch_gap_denied");
  assert.equal(r.resume(nextCkpt({
    prev_head_hash: null, prev_tail_hash: null,
  }), 101).reason, "genesis_chain_denied");
  assert.equal(r.resume(nextCkpt({ tail_segments: 5 }), 101).reason,
    "segments_regressed_denied");
  assert.equal(r.resume(nextCkpt(), 101).allowed, true);
  assert.equal(r.resume(nextCkpt({ head_hash: H2 }), 101).reason,
    "forked_epoch_denied");
});

test("resume genesis guards, route pinned, age bounds", () => {
  const fresh = () => new SessionResume("byok", "provider-a", "model-a");
  assert.equal(fresh().resume(nextCkpt(), 101).reason,
    "genesis_epoch_denied");
  assert.equal(fresh().resume(ckpt({
    prev_head_hash: H1, prev_tail_hash: T1,
  }), 100).reason, "genesis_chain_denied");
  assert.equal(fresh().resume(ckpt({ route: "pool" }), 100).reason,
    "route_pinned_denied");
  assert.equal(fresh().resume(
    ckpt({ provider_ref: "provider-b" }), 100).allowed, false);
  assert.equal(fresh().resume(
    ckpt({ model_ref: "model-b" }), 100).allowed, false);
  assert.equal(fresh().resume(ckpt(), 131).reason,
    "checkpoint_expired_denied");
  assert.equal(fresh().resume(ckpt(), 99).reason,
    "future_checkpoint_denied");
  assert.equal(fresh().resume(ckpt(), 130).allowed, true);
  assert.throws(() => new SessionResume(
    "byok", "provider-a", "model-a", 91), SessionResumeError);
});

test("resume unknown counts fail closed; pool flags reservation", () => {
  const r = new SessionResume("byok", "provider-a", "model-a");
  assert.equal(r.resume(ckpt({ tail_tokens: null }), 100).reason,
    "usage_unknown_fail_closed");
  const pool = new SessionResume("pool", "provider-a", "model-a");
  const d = pool.resume(ckpt({ route: "pool" }), 100);
  assert.equal(d.allowed, true);
  assert.equal(d.resume_requires_reservation, true);
  assert.equal(d.spend_authorized, false);
});

test("resume structural rejects and aggregate counts only", () => {
  const r = new SessionResume("byok", "provider-a", "model-a");
  assert.throws(() => r.resume(
    { ...ckpt(), prompt: "hello" }, 100), SessionResumeError);
  assert.throws(() => r.resume(
    { ...ckpt(), sponsor_ref: "s-a" }, 100), SessionResumeError);
  assert.throws(() => r.resume(
    { ...ckpt(), api_key: "sk-live" }, 100), SessionResumeError);
  assert.throws(() => r.resume(
    ckpt({ head_hash: "xyz" }), 100), SessionResumeError);
  assert.throws(() => r.resume(
    ckpt({ epoch: true }), 100), SessionResumeError);
  assert.throws(() => new SessionResume(
    "card", "provider-a", "model-a"), SessionResumeError);
  r.resume(ckpt(), 100);
  const report = r.aggregateReport();
  assert.equal(report.epoch, 0);
  assert.equal(report.known_checkpoint, true);
  assert.equal(report.spend_authorized, false);
  assert.ok(!JSON.stringify(report).includes(H0));
  assert.ok(!JSON.stringify(report).includes("provider-a"));
  assert.equal(
    sessionResumeConfigView().pool_resume_requires_reservation,
    true);
});

// ---------- headless check ----------
const plan = (kw: Record<string, unknown> = {}) => ({
  tool_ref: "godot_headless_check", allowed: true,
  reason: "check_plan_ready", steps: [...CHECK_STEPS],
  timeout_seconds: 60, scene_count: 12, script_count: 30,
  executes: false, network: false, spend_authorized: false,
  external_send_authorized: false, identities_included: false,
  paths_included: false, code_included: false, ...kw,
});
const result = (ref = "call-1", kw: Record<string, unknown> = {}) => ({
  call_ref: ref, status: "completed", exit_code: 0,
  duration_seconds: 9, steps_completed: [...CHECK_STEPS],
  scenes_checked: 12, scripts_checked: 30, errors: 0,
  warnings: 0, files_changed: 0, fix_kinds: [], ...kw,
});
const tracker = (
  ref = "call-1", optIns: unknown = null,
  planKw: Record<string, unknown> = {},
) => {
  const t = new HeadlessCheckResults(optIns);
  t.registerPlan(ref, plan(planKw));
  return t;
};

test("headless pass with warnings, replay noop, conflict denied", () => {
  const t = tracker();
  const d = t.recordResult(result("call-1", { warnings: 2 }));
  assert.equal(d.allowed, true);
  assert.equal(d.check_passed, true);
  assert.equal(d.reason, "check_passed_with_warnings");
  assert.equal(d.warnings, 2);
  assert.equal(d.write_allowed, false);
  assert.equal(d.paths_included, false);
  assert.equal(t.recordResult(result("call-1", { warnings: 2 })).reason,
    "result_replay_noop");
  assert.equal(t.recordResult(result()).reason,
    "result_conflict_denied");
});

test("headless errors fail; fix kinds gate writes, never allowed", () => {
  const t = tracker("call-1", ["godot_script_write"]);
  const d = t.recordResult(result("call-1", {
    exit_code: 1, errors: 3, fix_kinds: ["script", "scene"],
  }));
  assert.equal(d.allowed, true);
  assert.equal(d.check_passed, false);
  assert.equal(d.reason, "check_failed_errors");
  const gate = Object.fromEntries(
    d.write_gate.map((g) => [g.file_kind, g]));
  assert.equal(gate.script!.opted_in, true);
  assert.equal(gate.script!.write_tool, "godot_script_write");
  assert.equal(gate.scene!.opted_in, false);
  assert.ok(d.write_gate.every(
    (g) => g.approval_required && g.write_allowed === false));
  assert.throws(() => new HeadlessCheckResults(["write"]),
    HeadlessCheckResultError);
});

test("headless incomplete counts and nonzero exit never pass", () => {
  assert.equal(tracker().recordResult(
    result("call-1", { scenes_checked: 11 })).reason,
  "check_incomplete_counts");
  assert.equal(tracker().recordResult(
    result("call-1", { exit_code: 2 })).reason,
  "check_failed_exit_code");
});

test("headless timeout exact both ways; timed out never passes", () => {
  const t = tracker();
  const d = t.recordResult(result("call-1", {
    status: "timed_out", exit_code: null, duration_seconds: 60,
    steps_completed: ["load_project", "parse_scenes"],
    scenes_checked: 12, scripts_checked: 4,
  }));
  assert.equal(d.allowed, true);
  assert.equal(d.check_passed, false);
  assert.equal(d.reason, "check_timed_out");
  assert.equal(d.timeout_seconds, 60);
  assert.equal(tracker().recordResult(
    result("call-1", { duration_seconds: 61 })).reason,
  "duration_over_timeout_denied");
  assert.equal(tracker().recordResult(result("call-1", {
    status: "timed_out", exit_code: null, duration_seconds: 59,
    steps_completed: [], scenes_checked: 0, scripts_checked: 0,
  })).reason, "timed_out_before_timeout_denied");
  assert.equal(tracker().recordResult(result("call-1", {
    status: "timed_out", exit_code: null, duration_seconds: 60,
  })).reason, "timed_out_steps_complete_denied");
});

test("headless cancelled/failed carry no invented counts", () => {
  for (const status of ["cancelled", "failed_to_start"]) {
    const d = tracker().recordResult(result("call-1", {
      status, exit_code: null, duration_seconds: 1,
      steps_completed: [], scenes_checked: 0, scripts_checked: 0,
    }));
    assert.equal(d.allowed, true);
    assert.equal(d.check_passed, false);
    assert.equal(d.reason, `check_${status}`);
  }
  assert.equal(tracker().recordResult(result("call-1", {
    status: "cancelled", exit_code: null, steps_completed: [],
    scenes_checked: 1, scripts_checked: 0,
  })).reason, "not_started_counts_denied");
});

test("headless write result gated, honest result after deny records", () => {
  const t = tracker();
  const d = t.recordResult(result("call-1", { files_changed: 1 }));
  assert.equal(d.allowed, false);
  assert.equal(d.reason, "write_result_gated_denied");
  assert.equal(d.check_passed, false);
  assert.equal(t.recordResult(result()).check_passed, true);
});

test("headless plan gating: denied, unknown, tampered", () => {
  const t = new HeadlessCheckResults();
  const d = t.registerPlan("call-1", plan({
    allowed: false, reason: "no_godot_project_detected",
    steps: [], timeout_seconds: 0, scene_count: 0,
    script_count: 0,
  }));
  assert.equal(d.allowed, false);
  assert.equal(d.reason, "plan_not_allowed");
  assert.equal(t.recordResult(result()).reason, "plan_not_allowed");
  assert.equal(new HeadlessCheckResults()
    .recordResult(result()).reason, "unknown_call_denied");
  assert.throws(() => tracker("call-1", null, { executes: true }),
    HeadlessCheckResultError);
  assert.throws(() => tracker("call-1", null,
    { timeout_seconds: 301 }), HeadlessCheckResultError);
  assert.throws(() => tracker("call-1", null,
    { steps: ["load_project"] }), HeadlessCheckResultError);
});

test("headless consistency and coarse-only structural rejects", () => {
  assert.equal(tracker().recordResult(
    result("call-1", { scenes_checked: 13 })).reason,
  "counts_exceed_plan_denied");
  assert.equal(tracker().recordResult(result("call-1", {
    steps_completed: ["load_project"],
  })).reason, "steps_incomplete_denied");
  assert.equal(tracker().recordResult(
    result("call-1", { exit_code: null })).reason,
  "exit_code_missing_denied");
  const t = tracker();
  assert.throws(() => t.recordResult(
    { ...result(), path: "scenes/main.tscn" }),
  HeadlessCheckResultError);
  assert.throws(() => t.recordResult(
    { ...result(), stderr: "parse error in main.gd" }),
  HeadlessCheckResultError);
  assert.throws(() => t.recordResult(
    { ...result(), code: "extends Node" }),
  HeadlessCheckResultError);
  assert.throws(() => t.recordResult(
    { ...result(), sponsor_ref: "sponsor-a" }),
  HeadlessCheckResultError);
  assert.throws(() => t.recordResult(result("call-1", {
    steps_completed: ["parse_scenes"],
  })), HeadlessCheckResultError);
  assert.throws(() => t.recordResult(
    result("call-1", { errors: true })), HeadlessCheckResultError);
  assert.throws(() => t.recordResult(
    result("call-1", { duration_seconds: 1.5 })),
  HeadlessCheckResultError);
  assert.throws(() => t.recordResult(
    result("call-1", { fix_kinds: ["binary"] })),
  HeadlessCheckResultError);
  assert.throws(() => t.recordResult(
    result("call-1", { status: "exploded" })),
  HeadlessCheckResultError);
});

test("headless aggregate counts only, no refs, paths, or output", () => {
  const t = tracker();
  t.recordResult(result("call-1", { warnings: 1 }));
  t.registerPlan("call-2", plan());
  const report = t.aggregateReport();
  assert.equal(report.calls, 2);
  assert.equal(report.checks_passed, 1);
  assert.equal(report.by_state.awaiting_result, 1);
  assert.equal(report.warnings, 1);
  assert.equal(report.write_allowed, false);
  assert.equal(report.spend_authorized, false);
  assert.ok(!JSON.stringify(report).includes("call-1"));
  assert.ok(!JSON.stringify(report).includes("main.tscn"));
  const view = headlessCheckConfigView();
  assert.equal(view.paths_code_output_accepted, false);
  assert.equal(view.write_allowed, false);
});
