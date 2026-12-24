// BIZ settings46/sponsor56/promo41 selective port tests.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GodotSettingsWritePlanError, GodotSettingsWritePlans,
  PromoBadgeSurface, PromoBadgeSurfaceError, SponsorLineRenderError,
  SponsorLineRenderer, validatePromoBadgeText,
  validateSettingsPlan, validateSponsorLineConfig,
} from "../src/biz-settings-sponsor-promo.ts";

const H1 = "a".repeat(64), H2 = "b".repeat(64), H3 = "c".repeat(64);
const change = (over: Record<string, unknown> = {}) => ({
  change_ref: "chg-1", target_kind: "project_config",
  setting_kind: "display", change_kind: "modify",
  settings_added: 1, settings_removed: 0, settings_changed: 1,
  before_sha256: H1, after_sha256: H2, ...over });
const plan = (over: Record<string, unknown> = {}) => ({
  plan_ref: "plan-1", day: 100, godot_detected: true,
  major_version: 4,
  changes: [change(),
    change({ change_ref: "chg-2", setting_kind: "input",
      before_sha256: H2, after_sha256: H3 })], ...over });
const registry = () =>
  new GodotSettingsWritePlans(["godot_project_settings_write"]);
const approval = (over: Record<string, unknown> = {}) => ({
  plan_ref: "plan-1", approved_kinds: ["project_config"],
  day: 100, expires_day: 105, ...over });
const checkResult = (over: Record<string, unknown> = {}) => ({
  plan_ref: "plan-1", day: 101, status: "passed",
  project_checked: true, errors: 0, warnings: 0, ...over });

test("settings: propose/approve/write/check completes", () => {
  const r = registry();
  assert.equal(r.propose(plan()).reason, "approval_required");
  const a = r.approve(approval());
  assert.equal(a.write_allowed, true);
  assert.equal(r.reportWrite({ plan_ref: "plan-1", day: 100,
    files_changed: 1 }).state, "check_required");
  const d = r.recordCheck(checkResult({ warnings: 2 }));
  assert.equal(d.reason, "plan_complete");
  assert.equal(d.warnings, 2);
  assert.equal(d.executes, false);
});

test("settings: gates fail closed, replay/conflict", () => {
  const noOpt = new GodotSettingsWritePlans([]);
  noOpt.propose(plan());
  assert.equal(noOpt.approve(approval()).reason,
    "write_opt_in_required");
  const r = registry();
  r.propose(plan());
  assert.equal(r.propose(plan()).reason, "plan_replay_noop");
  assert.equal(r.propose(plan({ day: 101 })).reason,
    "plan_id_conflict");
  assert.equal(r.reportWrite({ plan_ref: "plan-1", day: 100,
    files_changed: 1 }).reason, "approval_required");
  assert.throws(() => new GodotSettingsWritePlans(["scene_write"]),
    GodotSettingsWritePlanError);
  assert.throws(() => r.approve(approval({ kinds: undefined,
    approved_kinds: ["scene"] })), GodotSettingsWritePlanError);
  assert.throws(() => r.approve(approval({ expires_day: 108 })),
    GodotSettingsWritePlanError);
  assert.equal(r.approve(approval({ plan_ref: "plan-9" })).reason,
    "plan_unknown_denied");
});

test("settings: failed check rollback, coarse rejects", () => {
  const r = registry();
  r.propose(plan()); r.approve(approval());
  r.reportWrite({ plan_ref: "plan-1", day: 100, files_changed: 1 });
  const d = r.recordCheck(checkResult({ status: "failed", errors: 3 }));
  assert.equal(d.reason, "check_failed_rollback_required");
  const rb = d.rollback_plan as Record<string, unknown>;
  assert.equal(rb.executes, false);
  assert.equal((rb.changes as Record<string, unknown>[])[0]!
    .before_sha256, H3);
  for (const bad of [
    plan({ changes: [change({ target_kind: "scene" })] }),
    plan({ changes: [change({ setting_kind: "network" })] }),
    plan({ changes: [change({ settings_added: 0,
      settings_changed: 0 })] }),
    plan({ changes: [change({ change_kind: "create" })] }),
    plan({ changes: [change({ after_sha256: H1 })] }),
    plan({ changes: [change(), change()] }),
    plan({ changes: [{ ...change(), setting_name: "window/size" }] }),
    { ...plan(), path: "project.godot" },
    { ...plan(), sponsor: "Acme" },
    plan({ changes: [change({ settings_added: true })] }),
  ]) assert.throws(() => validateSettingsPlan(bad),
    GodotSettingsWritePlanError);
  assert.ok(validateSettingsPlan(plan({ changes: [
    change({ change_kind: "create", before_sha256: null })] })));
  const report = r.aggregateReport();
  assert.equal(report.plans, 1);
  assert.ok(!JSON.stringify(report).includes("plan-1"));
  assert.ok(!JSON.stringify(report).includes(H1));
});

const config = (over: Record<string, unknown> = {}) => ({
  sponsor_ref: "sponsor-a", status: "received_cleared",
  flat_cents: 5000, received_cents: 5000, start_day: 100,
  end_day: 107, copy: "Acme tools support Busker this week",
  surface: "cli_footer", targeting: "none", max_per_day: 3,
  opt_in_required: true, static_copy: true, ...over });
const kill = (over: Record<string, unknown> = {}) => ({
  state_known: true, global_killed: false,
  sponsor_line_killed: false, issued_day: 100, ...over });
const request = (ref = "imp-1", day = 100,
  over: Record<string, unknown> = {}) => ({
  impression_ref: ref, day, surface: "cli_footer", opted_in: true,
  is_tty: true, ci: false, quiet: false, machine_output: false,
  env_opt_out: false, kill_switch: kill({ issued_day: day }),
  ...over });

test("sponsor: renders labelled once, cap, replay", () => {
  const r = new SponsorLineRenderer();
  assert.equal(r.register(config()).reason,
    "config_registered_received");
  const d = r.decide(request());
  assert.equal(d.render, true);
  assert.ok((d.rendered_line as string).startsWith("Sponsored: "));
  assert.equal(r.decide(request()).reason, "impression_replay_noop");
  assert.equal(r.decide(request("imp-1", 101)).reason,
    "impression_id_conflict");
  r.decide(request("imp-2")); r.decide(request("imp-3"));
  assert.equal(r.decide(request("imp-4")).reason,
    "frequency_cap_reached_silent");
  assert.equal(r.decide(request("imp-5", 101)).render, true);
});

test("sponsor: gates and kill fail closed silent", () => {
  for (const [over, reason] of [
    [{ opted_in: false }, "opt_in_off_silent"],
    [{ env_opt_out: true }, "env_opt_out_silent"],
    [{ is_tty: false }, "non_tty_silent"],
    [{ ci: true }, "ci_silent"],
    [{ quiet: true }, "quiet_silent"],
    [{ machine_output: true }, "machine_output_silent"],
    [{ surface: "code" }, "surface_not_allowed_silent"],
    [{ surface: "cli_status" }, "surface_mismatch_silent"],
  ] as const) {
    const r = new SponsorLineRenderer(); r.register(config());
    assert.equal(r.decide(request("imp-1", 100, over)).reason, reason);
  }
  for (const [over, reason] of [
    [{ global_killed: true }, "kill_switch_on_silent"],
    [{ state_known: false }, "kill_switch_unknown_silent"],
    [{ issued_day: null }, "kill_switch_unknown_silent"],
    [{ issued_day: 92 }, "kill_switch_stale_silent"],
    [{ issued_day: 101 }, "kill_switch_future_silent"],
  ] as const) {
    const r = new SponsorLineRenderer(); r.register(config());
    assert.equal(r.decide(request("imp-1", 100,
      { kill_switch: kill(over) })).reason, reason);
  }
});

test("sponsor: received only, overlap, structural rejects", () => {
  for (const [status, receivedCents] of [["pending", 0],
    ["pledged", 0], ["received_cleared", 4999], ["refunded", 5000],
    ["charged_back", 5000]] as const) {
    const r = new SponsorLineRenderer();
    r.register(config({ status, received_cents: receivedCents }));
    assert.equal(r.decide(request()).reason,
      "no_received_sponsor_silent");
  }
  const r = new SponsorLineRenderer(); r.register(config());
  assert.equal(r.decide(request("imp-1", 99)).render, false);
  assert.equal(r.decide(request("imp-2", 106)).render, true);
  assert.equal(r.decide(request("imp-3", 107)).render, false);
  assert.equal(r.register(config({ sponsor_ref: "sponsor-b",
    start_day: 106, end_day: 113 })).reason,
    "max_one_sponsor_overlap_denied");
  assert.equal(r.register(config()).reason, "config_replay_noop");
  for (const bad of [config({ flat_cents: 4999 }),
    config({ end_day: 108 }), { ...config(), cpm: 1200 },
    { ...config(), tracking_id: "abc" },
    config({ targeting: "personal" }), config({ max_per_day: 4 }),
    config({ opt_in_required: false }),
    config({ copy: "Visit https://example.com" }),
    config({ copy: "House: not house" }),
    config({ copy: "**Bold** sponsor" })])
    assert.throws(() => validateSponsorLineConfig(bad),
      SponsorLineRenderError);
  const report = r.aggregateReport();
  assert.ok(!JSON.stringify(report).includes("Acme"));
  assert.ok(!JSON.stringify(report).includes("sponsor-a"));
});

const BADGE = "Promo model: provider may log prompts";
const offer = (over: Record<string, unknown> = {}) => ({
  model_ref: "promo-model-a", provider_ref: "provider-a",
  price_cents: 0, badge_text: BADGE, badge_version: 2,
  promo_enabled: true, ...over });
const consent = (over: Record<string, unknown> = {}) => ({
  opted_in: true, badge_ack: true, logging_ack: true,
  badge_version_ack: 2, consent_day: 100, expires_day: 130,
  revoked: false, ...over });
const prequest = (over: Record<string, unknown> = {}) => ({
  day: 110, surface: "cli_footer", hide_badge: false,
  fallback_options: ["byok", "pool", "wait"], ...over });

test("promo: badge always shown, hide denies stated fallback", () => {
  const s = new PromoBadgeSurface();
  const d = s.decide(offer(), consent(), prequest());
  assert.equal(d.allowed, true);
  assert.equal(d.badge_shown, true);
  assert.equal(s.renderBadge(d), BADGE);
  assert.equal(d.pool_spend_cents, 0);
  const hidden = s.decide(offer(), consent(),
    prequest({ hide_badge: true }));
  assert.equal(hidden.reason, "badge_hide_denied");
  assert.deepEqual(hidden.fallback_options, ["byok", "pool", "wait"]);
  assert.equal(hidden.fallback_used, false);
  assert.throws(() => s.renderBadge(hidden), PromoBadgeSurfaceError);
  for (const surface of ["code", "error"])
    assert.throws(() => s.decide(offer(), consent(),
      prequest({ surface })), PromoBadgeSurfaceError);
});

test("promo: consent, price, badge copy gates", () => {
  const s = new PromoBadgeSurface();
  for (const [over, reason] of [
    [{ opted_in: false }, "promo_opt_in_required"],
    [{ badge_ack: false }, "badge_ack_required"],
    [{ logging_ack: false }, "logging_ack_required"],
    [{ badge_version_ack: 1 }, "badge_version_ack_mismatch_denied"],
    [{ revoked: true }, "promo_consent_revoked_denied"],
  ] as const)
    assert.equal(s.decide(offer(), consent(over), prequest()).reason,
      reason);
  assert.equal(s.decide(offer(), consent(),
    prequest({ day: 99 })).reason,
    "promo_consent_not_started_denied");
  assert.equal(s.decide(offer(), consent(),
    prequest({ day: 131 })).reason, "promo_consent_expired_denied");
  assert.equal(s.decide(offer({ price_cents: 1 }), consent(),
    prequest()).reason, "promo_price_not_zero_denied");
  assert.equal(s.decide(offer({ price_cents: null }), consent(),
    prequest()).reason, "promo_price_unknown_denied");
  assert.equal(s.decide(offer({ promo_enabled: false }), consent(),
    prequest()).reason, "promo_disabled_denied");
  for (const bad of ["Promo model: free this week",
    "Promo log at https://example.com", "**Promo** may log prompts",
    "Sponsored: promo may log prompts", "Promo may log\nprompts",
    "log " + "x".repeat(117)])
    assert.throws(() => validatePromoBadgeText(bad),
      PromoBadgeSurfaceError);
  assert.ok(validatePromoBadgeText("log " + "x".repeat(116)));
});

test("promo: structural rejects, aggregate counts only", () => {
  const s = new PromoBadgeSurface();
  assert.throws(() => s.decide(offer(), consent(),
    prequest({ fallback_options: ["cash"] })), PromoBadgeSurfaceError);
  assert.throws(() => s.decide({ ...offer(), email: "a@b.example" },
    consent(), prequest()), PromoBadgeSurfaceError);
  assert.throws(() => s.decide({ ...offer(), sponsor: "Acme" },
    consent(), prequest()), PromoBadgeSurfaceError);
  assert.throws(() => s.decide(offer({ price_cents: true }),
    consent(), prequest()), PromoBadgeSurfaceError);
  s.decide(offer(), consent(), prequest());
  s.decide(offer(), consent({ opted_in: false }), prequest());
  const report = s.aggregateReport();
  assert.equal(report.decisions, 2);
  assert.equal(report.badge_renders, 1);
  assert.ok(!JSON.stringify(report).includes("promo-model-a"));
  assert.ok(!JSON.stringify(report).includes(BADGE));
});
