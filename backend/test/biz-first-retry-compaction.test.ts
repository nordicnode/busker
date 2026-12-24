import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CompactionTrigger, CompactionTriggerError,
  FirstRunSetupError, ProviderRetryError,
  ProviderRetryPlanner, compactionConfigView,
  decideFirstRunSetup, firstRunAggregateReport,
  firstRunConfigView, providerRetryConfigView, routeOptions,
} from "../src/biz-first-retry-compaction.ts";

const setup = (kw: Record<string, unknown> = {}) => ({
  route_choice: null, byok_key_source: null,
  promo_badge_ack: false, promo_logging_ack: false,
  sponsor_line_opt_in: false, lab_data_opt_in: false,
  pool_available_cents: null, ...kw,
});

test("first-run: undecided lists options, no silent default", () => {
  const plan = decideFirstRunSetup(setup());
  assert.equal(plan.ready, false);
  assert.equal(plan.reason, "route_choice_required");
  assert.equal(plan.route, null);
  assert.equal(plan.account_required, false);
  assert.equal(plan.signup, false);
  const opts = Object.fromEntries(
    plan.options.map((o) => [o.route, o]));
  assert.equal(opts.byok?.available, true);
  assert.equal(opts.promo?.available, true);
  assert.equal(opts.promo?.badge_required, true);
  assert.equal(opts.pool?.available, false);
  assert.equal(routeOptions(4000)
    .find((o) => o.route === "pool")?.available, true);
});

test("first-run: BYOK needs source, key never accepted", () => {
  assert.equal(decideFirstRunSetup(setup({ route_choice: "byok" }))
    .reason, "byok_key_source_required");
  for (const source of ["environment", "prompt"]) {
    const plan = decideFirstRunSetup(setup({
      route_choice: "byok", byok_key_source: source }));
    assert.equal(plan.ready, true);
    assert.equal(plan.key_source, source);
    assert.equal(plan.key_stored, false);
    assert.equal(plan.key_logged, false);
    assert.equal(plan.pool_cents_available, 0);
    assert.equal(plan.badge_required, false);
  }
  assert.throws(() => decideFirstRunSetup(
    { ...setup({ route_choice: "byok" }), api_key: "sk-secret" }),
    FirstRunSetupError);
  assert.throws(() => decideFirstRunSetup(setup({
    route_choice: "byok", byok_key_source: "file" })),
    FirstRunSetupError);
});

test("first-run: promo badge+logging acks separate", () => {
  assert.equal(decideFirstRunSetup(setup({ route_choice: "promo" }))
    .reason, "promo_badge_ack_required");
  assert.equal(decideFirstRunSetup(setup({
    route_choice: "promo", promo_badge_ack: true })).reason,
    "promo_logging_ack_required");
  const plan = decideFirstRunSetup(setup({
    route_choice: "promo", promo_badge_ack: true,
    promo_logging_ack: true }));
  assert.equal(plan.ready, true);
  assert.equal(plan.badge_required, true);
  assert.match(plan.badge_text ?? "", /logged/);
  assert.equal(plan.pool_cents_available, 0);
});

test("first-run: pool zero-loss, opt-ins separate labs-only", () => {
  for (const cents of [null, 0]) {
    const plan = decideFirstRunSetup(setup({
      route_choice: "pool", pool_available_cents: cents }));
    assert.equal(plan.ready, false);
    assert.equal(plan.reason, "pool_unavailable_zero_loss");
  }
  const pool = decideFirstRunSetup(setup({
    route_choice: "pool", pool_available_cents: 4000 }));
  assert.equal(pool.ready, true);
  assert.equal(pool.pool_cents_available, 4000);
  assert.equal(pool.spend_authorized, false);
  const sponsor = decideFirstRunSetup(setup({
    route_choice: "byok", byok_key_source: "prompt",
    sponsor_line_opt_in: true }));
  assert.equal(sponsor.sponsor_line_opt_in, true);
  assert.equal(sponsor.lab_data_opt_in, false);
  assert.equal(sponsor.lab_recipient, null);
  const lab = decideFirstRunSetup(setup({
    route_choice: "byok", byok_key_source: "prompt",
    lab_data_opt_in: true }));
  assert.equal(lab.lab_recipient, "labs_only");
  assert.equal(lab.sponsor_line_opt_in, false);
});

test("first-run: structural rejects + aggregate counts only", () => {
  assert.throws(() => decideFirstRunSetup(
    { ...setup(), account_id: "acct-1" }), FirstRunSetupError);
  assert.throws(() => decideFirstRunSetup(
    { ...setup(), email: "a@b.example" }), FirstRunSetupError);
  const missing = setup() as Record<string, unknown>;
  delete missing.lab_data_opt_in;
  assert.throws(() => decideFirstRunSetup(missing),
    FirstRunSetupError);
  assert.throws(() => decideFirstRunSetup(setup({
    sponsor_line_opt_in: "yes" })), FirstRunSetupError);
  assert.throws(() => decideFirstRunSetup(setup({
    pool_available_cents: true })), FirstRunSetupError);
  assert.throws(() => decideFirstRunSetup(setup({
    pool_available_cents: 1.5 })), FirstRunSetupError);
  assert.throws(() => decideFirstRunSetup(setup({
    route_choice: "card" })), FirstRunSetupError);
  const report = firstRunAggregateReport([
    decideFirstRunSetup(setup()),
    decideFirstRunSetup(setup({
      route_choice: "promo", promo_badge_ack: true,
      promo_logging_ack: true, lab_data_opt_in: true })),
  ]);
  assert.equal(report.plans, 2);
  assert.equal(report.ready, 1);
  assert.equal(report.lab_data_opt_ins, 1);
  assert.equal(report.account_required, false);
  assert.equal(report.key_stored, false);
  assert.ok(!JSON.stringify(report).includes("sk-secret"));
  assert.equal(firstRunConfigView().silent_default_route, false);
});

const failure = (kw: Record<string, unknown> = {}) => ({
  call_ref: "call-1", route: "pool", error_kind: "timeout",
  status_code: 504, retry_after_seconds: null,
  pool_hold_cents: 60, ...kw,
});

test("retry: transient same route, hold kept, then released", () => {
  const p = new ProviderRetryPlanner();
  let d = p.recordFailure(failure());
  assert.equal(d.allowed, true);
  assert.equal(d.reason, "retry_same_route");
  assert.equal(d.wait_seconds, 2);
  assert.equal(d.pool_hold_kept_cents, 60);
  assert.equal(d.pool_cents_released, 0);
  assert.equal(d.pool_cents_settled, 0);
  assert.equal(d.key_included, false);
  assert.equal(d.prompt_included, false);
  d = p.recordFailure(failure({
    error_kind: "server_error", status_code: 503 }));
  assert.equal(d.wait_seconds, 4);
  assert.equal(d.attempts_failed, 2);
  assert.equal(d.attempts_remaining, 1);
  assert.equal(d.pool_hold_kept_cents, 60);
  d = p.recordFailure(failure());
  assert.equal(d.allowed, false);
  assert.equal(d.reason, "max_attempts_hold_released");
  assert.equal(d.pool_cents_released, 60);
  assert.equal(d.pool_hold_kept_cents, 0);
  assert.equal(p.recordFailure(failure()).reason, "call_terminal");
  assert.equal(p.releaseHold("call-1", "user_cancelled")
    .pool_cents_released, 0);
});

test("retry: retry-after honoured but capped; budget ends it", () => {
  let d = new ProviderRetryPlanner().recordFailure(failure({
    error_kind: "rate_limited", status_code: 429,
    retry_after_seconds: 10 }));
  assert.equal(d.wait_seconds, 10);
  assert.equal(d.wait_capped, false);
  d = new ProviderRetryPlanner().recordFailure(failure({
    error_kind: "rate_limited", status_code: 429,
    retry_after_seconds: 3600 }));
  assert.equal(d.wait_seconds, 30);
  assert.equal(d.wait_capped, true);
  const p = new ProviderRetryPlanner({
    maxAttempts: 5, baseBackoffSeconds: 10,
    maxBackoffSeconds: 30, maxTotalBackoffSeconds: 30 });
  assert.equal(p.recordFailure(failure()).wait_seconds, 10);
  assert.equal(p.recordFailure(failure()).wait_seconds, 20);
  d = p.recordFailure(failure());
  assert.equal(d.reason, "backoff_budget_hold_released");
  assert.equal(d.pool_cents_released, 60);
});

test("retry: nonretryable kinds never retry, release at once", () => {
  const cases: [string, number | null, string][] = [
    ["auth_rejected", 401, "check_key_locally"],
    ["bad_request", 400, "fix_request"],
    ["content_blocked", 422, "revise_request"],
    ["quota_exhausted", 402, "wait_or_choose_route_explicitly"],
    ["unknown", null, "stop_and_report_coarse_kind"],
  ];
  for (const [kind, status, action] of cases) {
    const d = new ProviderRetryPlanner().recordFailure(
      failure({ error_kind: kind, status_code: status }));
    assert.equal(d.allowed, false, kind);
    assert.equal(d.reason, "nonretryable_error_hold_released");
    assert.equal(d.wait_seconds, 0);
    assert.equal(d.pool_cents_released, 60);
    assert.equal(d.next_action, action);
  }
});

test("retry: BYOK/promo hold 0, route switch conflicts", () => {
  const p = new ProviderRetryPlanner();
  const d = p.recordFailure(failure({ route: "byok",
    pool_hold_cents: 0 }));
  assert.equal(d.allowed, true);
  assert.equal(d.route, "byok");
  assert.equal(d.pool_hold_kept_cents, 0);
  assert.throws(() => new ProviderRetryPlanner().recordFailure(
    failure({ route: "promo", pool_hold_cents: 5 })),
    ProviderRetryError);
  assert.equal(p.recordFailure(failure({ route: "pool",
    pool_hold_cents: 0 })).reason, "call_route_or_hold_conflict");
});

test("retry: success keeps hold; abandon releases whole", () => {
  const p = new ProviderRetryPlanner();
  p.recordFailure(failure());
  const d = p.recordSuccess("call-1", "pool");
  assert.equal(d.reason, "succeeded_settle_usage");
  assert.equal(d.pool_hold_kept_cents, 60);
  assert.equal(d.pool_cents_released, 0);
  assert.equal(d.next_action, "settle_usage_accounting");
  assert.equal(p.recordSuccess("call-1", "pool").reason,
    "succeeded_replay_noop");
  assert.equal(p.releaseHold("call-1", "session_ended").reason,
    "settle_required_not_release");
  assert.equal(new ProviderRetryPlanner()
    .recordSuccess("call-9", "byok").allowed, true);
  const p2 = new ProviderRetryPlanner();
  p2.recordFailure(failure());
  const rel = p2.releaseHold("call-1", "user_cancelled");
  assert.equal(rel.pool_cents_released, 60);
  assert.equal(rel.pool_cents_settled, 0);
  assert.equal(p2.releaseHold("call-x", "user_cancelled").reason,
    "unknown_call");
  assert.throws(() => p2.releaseHold("call-1", "whatever"),
    ProviderRetryError);
});

test("retry: caps, coarse-only rejects, aggregate only", () => {
  assert.throws(() => new ProviderRetryPlanner({ maxAttempts: 6 }),
    ProviderRetryError);
  assert.throws(() => new ProviderRetryPlanner(
    { maxAttempts: true }), ProviderRetryError);
  assert.throws(() => new ProviderRetryPlanner(
    { maxBackoffSeconds: 61 }), ProviderRetryError);
  const p = new ProviderRetryPlanner();
  for (const extra of [
    { provider_message: "key sk-live leaked" },
    { message: "boom" }, { api_key: "sk-live" },
    { prompt: "secret code" }, { sponsor_ref: "sponsor-a" },
  ]) assert.throws(() => p.recordFailure(
    { ...failure(), ...extra }), ProviderRetryError);
  assert.throws(() => p.recordFailure(failure({
    error_kind: "rate_limited", status_code: 500 })),
    ProviderRetryError);
  assert.throws(() => p.recordFailure(failure({
    pool_hold_cents: true })), ProviderRetryError);
  assert.throws(() => p.recordFailure(failure({
    retry_after_seconds: 1.5 })), ProviderRetryError);
  assert.throws(() => p.recordFailure(failure({
    error_kind: "exploded", status_code: null })),
    ProviderRetryError);
  assert.throws(() => p.recordFailure(failure({
    route: "card", pool_hold_cents: 0 })), ProviderRetryError);
  const p2 = new ProviderRetryPlanner();
  p2.recordFailure(failure());
  p2.recordFailure(failure({ call_ref: "call-2",
    error_kind: "auth_rejected", status_code: 403 }));
  const report = p2.aggregateReport();
  assert.equal(report.calls, 2);
  assert.equal(report.pool_cents_released, 60);
  assert.equal(report.pool_cents_settled, 0);
  assert.equal(report.by_error_kind.auth_rejected, 1);
  assert.ok(!JSON.stringify(report).includes("call-1"));
  assert.ok(!JSON.stringify(report).includes("sk-live"));
  assert.equal(providerRetryConfigView().same_route_only, true);
});

const HEAD = "a".repeat(64), TAIL = "b".repeat(64),
  SUM = "c".repeat(64);
const trigger = (route = "byok", kw = {}) =>
  new CompactionTrigger(route, "provider-a", "model-a", 100000, kw);
const snap = (kw: Record<string, unknown> = {}) => ({
  epoch: 0, route: "byok", provider_ref: "provider-a",
  model_ref: "model-a", head_hash: HEAD, tail_hash: TAIL,
  head_tokens: 10000, tail_tokens: 10000, tail_segments: 10,
  cache_read_tokens: 9000, cache_write_tokens: 10000, ...kw,
});
const summary = (kw: Record<string, unknown> = {}) => ({
  source_epoch: 0, source_tail_hash: TAIL, summary_sha256: SUM,
  summary_tokens: 1000, summary_bytes: 4000,
  retained_tail_tokens: 2000, contains_sponsor_copy: false,
  contains_personal_data: false, ...kw,
});

test("compaction: soft/hard exact boundaries, draft flagged", () => {
  const t = trigger();
  let d = t.evaluate(snap());
  assert.equal(d.action, "none");
  assert.equal(d.reason, "below_threshold");
  assert.equal("utilisation_bps" in d && d.utilisation_bps, 2000);
  assert.equal(d.spend_authorized, false);
  d = t.evaluate(snap({ tail_tokens: 60000 }));
  assert.equal(d.action, "compact_recommended");
  assert.equal(d.reason, "soft_threshold_reached");
  assert.equal(t.evaluate(snap({ tail_tokens: 59999 })).action,
    "none");
  d = t.evaluate(snap({ tail_tokens: 75000 }));
  assert.equal(d.action, "compact_required");
  assert.equal(d.reason, "hard_threshold_reached");
  assert.equal(t.evaluate(snap({ tail_segments: 200 })).action,
    "compact_required");
  d = t.evaluate(snap({ tail_segments: 120 }));
  assert.equal(d.action, "compact_recommended");
  assert.equal("thresholds_draft_default" in d &&
    d.thresholds_draft_default, true);
  assert.throws(() => trigger("byok", { hardBps: 9600 }),
    CompactionTriggerError);
  assert.throws(() => trigger("byok", { softBps: 9000 }),
    CompactionTriggerError);
  assert.throws(() => new CompactionTrigger(
    "byok", "provider-a", "model-a", true),
    CompactionTriggerError);
});

test("compaction: pinning, stale epoch, unknown fail-closed", () => {
  const t = trigger();
  assert.equal(t.evaluate(snap({ route: "pool" })).reason,
    "route_pinned_denied");
  assert.equal(t.evaluate(snap({ model_ref: "model-b" })).allowed,
    false);
  assert.equal(t.evaluate(snap({ epoch: 1 })).reason,
    "stale_epoch_denied");
  assert.equal(t.evaluate(snap({ tail_tokens: null })).reason,
    "usage_unknown_fail_closed");
  const d = t.evaluate(snap({ cache_read_tokens: null }));
  assert.equal("cache_read_known" in d && d.cache_read_known, false);
  assert.throws(() => t.evaluate(snap({ cache_read_tokens: 999999 })),
    CompactionTriggerError);
  assert.throws(() => t.evaluate({ ...snap(), prompt: "hello" }),
    CompactionTriggerError);
  assert.throws(() => t.evaluate({ ...snap(), sponsor_ref: "s-a" }),
    CompactionTriggerError);
});

test("compaction: plan binds epoch/hash, completes once", () => {
  const t = trigger();
  const p = t.plan(snap({ tail_tokens: 75000, tail_segments: 50 }),
    summary());
  assert.equal(p.allowed, true);
  assert.equal(p.reason, "compaction_planned");
  assert.equal("from_epoch" in p && p.from_epoch, 0);
  assert.equal("next_epoch" in p && p.next_epoch, 1);
  assert.equal("summary_tail_index" in p && p.summary_tail_index, 0);
  assert.equal("keep_recent_segments" in p &&
    p.keep_recent_segments, 8);
  assert.equal("dropped_segments" in p && p.dropped_segments, 42);
  assert.equal("tokens_before" in p && p.tokens_before, 85000);
  assert.equal("tokens_after_estimate" in p &&
    p.tokens_after_estimate, 13000);
  assert.equal("prev_head_hash" in p && p.prev_head_hash, HEAD);
  assert.equal("executes" in p && p.executes, false);
  assert.equal(t.plan(snap({ tail_tokens: 75000 }), summary())
    .reason, "plan_already_pending");
  assert.equal(t.complete(2).reason, "stale_epoch_denied");
  const done = t.complete(1);
  assert.equal(done.allowed, true);
  assert.equal(done.epoch, 1);
  assert.equal(t.complete(1).reason, "no_plan_pending");
  assert.equal(t.evaluate(snap({ tail_tokens: 75000 })).reason,
    "stale_epoch_denied");
});

test("compaction: untriggered denies, force plans, guards", () => {
  const t = trigger();
  assert.equal(t.plan(snap(), summary()).reason,
    "compaction_not_triggered");
  const p = t.plan(snap(), summary(), true);
  assert.equal(p.allowed, true);
  assert.equal(p.action, "compact_forced");
  const hot = snap({ tail_tokens: 75000, tail_segments: 50 });
  const t2 = trigger();
  assert.equal(t2.plan(hot, summary({ source_tail_hash: HEAD }))
    .reason, "stale_tail_hash_denied");
  assert.equal(t2.plan(hot, summary({ contains_sponsor_copy: true }))
    .reason, "sponsor_copy_denied");
  assert.equal(t2.plan(hot, summary({ contains_personal_data: true }))
    .reason, "personal_data_denied");
  assert.equal(t2.plan(hot, summary({ summary_tokens: 2001 }))
    .reason, "summary_too_large_denied");
  assert.equal(t2.plan(hot, summary({ retained_tail_tokens: 75001 }))
    .reason, "retained_exceeds_tail_denied");
  assert.equal(trigger().plan(
    snap({ tail_tokens: 3000, tail_segments: 130 }),
    summary({ retained_tail_tokens: 2500 })).reason,
    "compaction_no_gain_denied");
  assert.equal(trigger().plan(
    snap({ head_tokens: 80000, tail_tokens: 10000,
      tail_segments: 50 }),
    summary({ retained_tail_tokens: 8000 })).reason,
    "compaction_insufficient_denied");
  assert.throws(() => t2.plan(hot,
    { ...summary(), summary_text: "words" }),
    CompactionTriggerError);
  assert.throws(() => t2.plan(hot,
    summary({ summary_sha256: "xyz" })), CompactionTriggerError);
});

test("compaction: pool reservation, cooldown, aggregate", () => {
  const t = trigger("pool");
  const p = t.plan(snap({ route: "pool", tail_tokens: 75000,
    tail_segments: 50 }), summary());
  assert.equal(p.allowed, true);
  assert.equal("summary_route" in p && p.summary_route, "pool");
  assert.equal("summary_requires_reservation" in p &&
    p.summary_requires_reservation, true);
  assert.equal(p.spend_authorized, false);
  const t2 = trigger();
  t2.plan(snap({ tail_tokens: 75000, tail_segments: 50 }), summary());
  t2.complete(1);
  let d = t2.evaluate(snap({ epoch: 1, tail_tokens: 60000,
    tail_segments: 55 }));
  assert.equal(d.action, "none");
  assert.equal(d.reason, "soft_trigger_cooldown");
  d = t2.evaluate(snap({ epoch: 1, tail_tokens: 75000,
    tail_segments: 55 }));
  assert.equal(d.action, "compact_required");
  d = t2.evaluate(snap({ epoch: 1, tail_tokens: 60000,
    tail_segments: 75 }));
  assert.equal(d.action, "compact_recommended");
  const report = t2.aggregateReport();
  assert.equal(report.epoch, 1);
  assert.equal(report.spend_authorized, false);
  assert.equal(report.sponsor_copy_included, false);
  assert.ok(!JSON.stringify(report).includes(HEAD));
  assert.ok(!JSON.stringify(report).includes("provider-a"));
  assert.equal(compactionConfigView().executes, false);
});
