import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ABUSE_SIGNALS, createAdsAbuseGuard, DEFAULT_ABUSE_CONFIG,
  normalizeAbuseConfig,
} from "../src/busker/abuse.mjs";
import { sanitizeAdsEvent } from "../src/busker/observability.mjs";

const MARKER = "SECRET_MARKER_PROMPT_CODE_PATH";
const T0 = 1_700_000_000_000;
const served = (id, creativeId = "waitlist") =>
  ({ type: "served", impressionId: id, creativeId });
const viewable = (id, extra = {}) => ({
  type: "viewable", impressionId: id, creativeId: "waitlist",
  focusedContinuousMs: 1000, ...extra,
});

test("clean journey passes: served, viewable >=1000ms, clicked", () => {
  const g = createAdsAbuseGuard();
  assert.equal(g.inspect(served("imp-1"), T0).allowed, true);
  const v = g.inspect(viewable("imp-1"), T0 + 1000);
  assert.equal(v.allowed, true);
  assert.equal(v.reason, "none");
  assert.equal(v.countedViewable, 1);
  assert.equal(v.revenue, 0);
  assert.equal(g.inspect(
    { type: "clicked", impressionId: "imp-1", creativeId: "waitlist" },
    T0 + 2000).allowed, true);
  assert.equal(g.check(T0 + 2000).allowed, true);
  assert.equal(g.snapshot(T0 + 2000).score, 0);
});

test("unknown impression and creative mismatch are impossible shapes", () => {
  const g = createAdsAbuseGuard();
  const u = g.inspect(viewable("never-served"), T0);
  assert.equal(u.allowed, false);
  assert.deepEqual([...u.signals], ["unknown_impression"]);
  assert.equal(u.countedViewable, 0);
  g.inspect(served("imp-1"), T0);
  const m = g.inspect(viewable("imp-1", { creativeId: "github" }),
    T0 + 1000);
  assert.equal(m.allowed, false);
  assert.deepEqual([...m.signals], ["creative_mismatch"]);
  // Id reuse on served with another creative also mismatches.
  const g2 = createAdsAbuseGuard();
  g2.inspect(served("imp-1"), T0);
  assert.deepEqual(
    [...g2.inspect(served("imp-1", "github"), T0 + 1000).signals],
    ["creative_mismatch"]);
});

test("forged focus: claim longer than elapsed wall time denied", () => {
  const g = createAdsAbuseGuard();
  g.inspect(served("imp-1"), T0);
  // Claims 60s continuous focus 1s after serving.
  const f = g.inspect(
    viewable("imp-1", { focusedContinuousMs: 60_000 }), T0 + 1000);
  assert.equal(f.allowed, false);
  assert.deepEqual([...f.signals], ["focus_forged"]);
  assert.equal(f.countedViewable, 0);
  // Within tolerance passes; user action needs no focus claim.
  const g2 = createAdsAbuseGuard();
  g2.inspect(served("imp-1"), T0);
  assert.equal(g2.inspect(
    viewable("imp-1", { focusedContinuousMs: 1200 }), T0 + 1000)
    .allowed, true);
  const g3 = createAdsAbuseGuard();
  g3.inspect(served("imp-1"), T0);
  assert.equal(g3.inspect(viewable("imp-1",
    { focusedContinuousMs: undefined, userAction: true }), T0 + 10)
    .allowed, true);
});

test("viewable below 1000ms and junk focus claims denied", () => {
  for (const extra of [
    { focusedContinuousMs: 999 }, { focusedContinuousMs: "1000" },
    { focusedContinuousMs: NaN }, { focusedContinuousMs: undefined },
    { focusedContinuousMs: 999, userAction: "true" },
  ]) {
    const g = createAdsAbuseGuard();
    g.inspect(served("imp-1"), T0);
    const v = g.inspect(viewable("imp-1", extra), T0 + 5000);
    assert.equal(v.allowed, false, JSON.stringify(extra));
    assert.ok(v.signals.includes("viewable_below_1000ms"));
    assert.equal(v.countedViewable, 0);
  }
});

test("single duplicate / fast click denies itself, no quarantine", () => {
  const g = createAdsAbuseGuard();
  g.inspect(served("imp-1"), T0);
  const dup = g.inspect(served("imp-1"), T0 + 1000);
  assert.equal(dup.allowed, false);
  assert.deepEqual([...dup.signals], ["duplicate_event"]);
  assert.equal(dup.quarantined, false);
  const click = g.inspect(
    { type: "clicked", impressionId: "imp-1", creativeId: "waitlist" },
    T0 + 2000);
  assert.deepEqual([...click.signals], ["click_without_viewable"]);
  assert.equal(g.check(T0 + 2000).allowed, true);
});

test("replay storm crosses threshold and quarantines; hammering cannot extend", () => {
  const g = createAdsAbuseGuard();
  g.inspect(served("imp-1"), T0);
  let v;
  for (let i = 1; i <= 6; i++)
    v = g.inspect(served("imp-1"), T0 + i * 1000);
  assert.equal(v.reason, "abuse_quarantine");
  assert.equal(v.quarantined, true);
  assert.equal(v.quarantineUntil, T0 + 6000 + DEFAULT_ABUSE_CONFIG.quarantineMs);
  assert.equal(g.check(T0 + 7000).allowed, false);
  // Even clean events denied unrecorded during quarantine.
  const during = g.inspect(served("imp-2"), T0 + 60_000);
  assert.equal(during.allowed, false);
  assert.equal(during.quarantineUntil, v.quarantineUntil);
  for (let i = 0; i < 50; i++) g.inspect(served("imp-1"), T0 + 61_000 + i);
  assert.equal(g.check(T0 + 62_000).retryAfterMs,
    v.quarantineUntil - (T0 + 62_000));
  // Expiry restores with fresh signal history.
  const after = g.inspect(served("imp-3"), v.quarantineUntil);
  assert.equal(after.allowed, true);
  assert.equal(after.score, 0);
});

test("served burst above rotation cadence signals", () => {
  const g = createAdsAbuseGuard({ config: { servedBurstLimit: 3 } });
  for (let i = 0; i < 3; i++)
    assert.equal(g.inspect(served(`imp-${i}`), T0 + i * 1000).allowed, true);
  const burst = g.inspect(served("imp-3"), T0 + 3000);
  assert.equal(burst.allowed, false);
  assert.deepEqual([...burst.signals], ["served_burst"]);
  // After the burst window slides, served passes again.
  assert.equal(g.inspect(served("imp-4"), T0 + 61_000).allowed, true);
});

test("cap busting: viewable attempts past cap 6 signal, tally stays 6", () => {
  const g = createAdsAbuseGuard();
  for (let i = 0; i < 6; i++) {
    g.inspect(served(`imp-${i}`), T0 + i * 61_000);
    assert.equal(g.inspect(viewable(`imp-${i}`), T0 + i * 61_000 + 1000)
      .allowed, true);
  }
  g.inspect(served("imp-6"), T0 + 6 * 61_000);
  const bust = g.inspect(viewable("imp-6"), T0 + 6 * 61_000 + 1000);
  assert.equal(bust.allowed, false);
  assert.deepEqual([...bust.signals], ["cap_busting"]);
  assert.equal(bust.countedViewable, 6);
});

test("negative dwell / backwards clock signals", () => {
  const g = createAdsAbuseGuard();
  g.inspect(served("imp-1"), T0 + 5000);
  const v = g.inspect(viewable("imp-1"), T0);
  assert.equal(v.allowed, false);
  assert.ok(v.signals.includes("negative_dwell"));
});

test("junk events and clocks fail closed, never echoed", () => {
  const g = createAdsAbuseGuard();
  for (const [event, now] of [
    [null, T0], [{}, T0], [served(""), T0],
    [{ type: "served", impressionId: MARKER + ";x", creativeId: "waitlist" }, T0],
    [{ type: "served", impressionId: "imp-1", creativeId: "../etc" }, T0],
    [{ type: "impression", impressionId: "imp-1", creativeId: "waitlist" }, T0],
    [served("imp-1"), NaN], [served("imp-1"), -1],
    [served("imp-1"), "now"], [served("imp-1"), undefined],
  ]) {
    const v = g.inspect(event, now);
    assert.equal(v.allowed, false);
    assert.equal(v.reason, "invalid_input");
    assert.ok(!JSON.stringify(v).includes(MARKER));
  }
  assert.equal(g.check(NaN).allowed, false);
  assert.equal(g.snapshot(T0).impressions, 0);
});

test("privacy: non-allowlist fields never read, ids never echoed", () => {
  const g = createAdsAbuseGuard();
  const event = served("imp-secret-1");
  for (const field of ["prompt", "code", "path", "repo", "remote",
    "destination", "headline", "identity", "installDayHash", "email"])
    Object.defineProperty(event, field, {
      enumerable: true,
      get() { throw new Error(`read ${field}`); },
    });
  const v = g.inspect(event, T0);
  assert.equal(v.allowed, true);
  assert.ok(!JSON.stringify(v).includes("imp-secret-1"));
  assert.ok(!JSON.stringify(g.snapshot(T0)).includes("imp-secret-1"));
});

test("config can only tighten defaults", () => {
  const loose = normalizeAbuseConfig({
    threshold: 100, windowMs: 1, quarantineMs: 1,
    servedBurstLimit: 1000, servedBurstWindowMs: 1,
    focusToleranceMs: 60_000, maxImpressions: 100_000,
    impressionTtlMs: 999_999_999,
  });
  assert.deepEqual(loose, DEFAULT_ABUSE_CONFIG);
  const tight = normalizeAbuseConfig({
    threshold: 2, quarantineMs: 3_600_000, servedBurstLimit: 1,
    focusToleranceMs: 0,
  });
  assert.equal(tight.threshold, 2);
  assert.equal(tight.quarantineMs, 3_600_000);
  assert.equal(tight.servedBurstLimit, 1);
  assert.equal(tight.focusToleranceMs, 0);
  assert.deepEqual(normalizeAbuseConfig("junk"), DEFAULT_ABUSE_CONFIG);
  assert.deepEqual(normalizeAbuseConfig({ threshold: 0 }),
    DEFAULT_ABUSE_CONFIG);
});

test("capacity denies rather than evicting active impressions", () => {
  const g = createAdsAbuseGuard({ config: { maxImpressions: 2 } });
  g.inspect(served("imp-1"), T0);
  g.inspect(served("imp-2"), T0 + 61_000);
  const full = g.inspect(served("imp-3"), T0 + 122_000);
  assert.equal(full.allowed, false);
  assert.equal(full.reason, "abuse_capacity");
  // Replay of a retained impression still reads as duplicate.
  assert.deepEqual(
    [...g.inspect(served("imp-1"), T0 + 123_000).signals],
    ["duplicate_event"]);
  // TTL prune frees capacity.
  assert.equal(g.inspect(served("imp-3"),
    T0 + DEFAULT_ABUSE_CONFIG.impressionTtlMs + 1).allowed, true);
});

test("signals decay out of the window", () => {
  const g = createAdsAbuseGuard();
  for (let i = 0; i < 5; i++) g.inspect(viewable(`ghost-${i}`), T0 + i);
  assert.equal(g.snapshot(T0).score, 6); // quarantine stops recording
  assert.equal(g.check(T0).allowed, false); // quarantined at >=6
  const later = T0 + 1 + DEFAULT_ABUSE_CONFIG.quarantineMs;
  assert.equal(g.inspect(served("imp-1"), later).allowed, true);
  assert.equal(g.snapshot(later).score, 0);
});

test("signal taxonomy closed, weights pinned, reason logs verbatim", () => {
  assert.deepEqual({ ...ABUSE_SIGNALS }, {
    duplicate_event: 1, click_without_viewable: 1,
    viewable_below_1000ms: 2, negative_dwell: 2, served_burst: 2,
    cap_busting: 2, unknown_impression: 3, creative_mismatch: 3,
    focus_forged: 3,
  });
  const logged = sanitizeAdsEvent({
    type: "suppressed", outcome: "refused", reason: "abuse_quarantine",
  });
  assert.equal(logged.reason, "abuse_quarantine");
});

test("source scan: no network/storage/env/clock/identity surface", () => {
  const src = readFileSync(
    new URL("../src/busker/abuse.mjs", import.meta.url), "utf8");
  for (const banned of ["fetch(", "http", "WebSocket", "process.env",
    "Date.now", "Math.random", "installDayHash", "localStorage"])
    assert.ok(!src.includes(banned), banned);
});
