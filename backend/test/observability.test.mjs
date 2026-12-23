// Ads observability: allowlist-only events, no prompt/code/path
// logging, bounded metrics, zero revenue, placeholder explicit.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ADS_LOG_SCHEMA, ADS_LOG_REASONS, NEVER_LOG_FIELDS, latencyBucket,
  buildAdsLogEvent, formatAdsLogEvent, createAdsObserver,
  createAdsMetrics,
} from "../src/ads/observability.mjs";

const MARKER = "SECRET_MARKER";

describe("allowlist construction", () => {
  test("placeholder decision logs servable 0, revenue zero, no leak", () => {
    const e = buildAdsLogEvent({
      event: "ads_next_decision", surface: "next",
      outcome: "placeholder", reason: "no_approved_creative",
      plan: "free", servable: 0, rejected: 4, capRemaining: 6,
      latencyMs: 0.04, at: "2026-12-23T22:31:12Z",
      prompt: MARKER, code: MARKER, path: `/home/x/${MARKER}`,
      repo: MARKER, destinationUrl: "https://busker.example/waitlist",
      headline: MARKER, installDayHash: MARKER, email: MARKER,
    });
    assert.equal(e.schema, ADS_LOG_SCHEMA);
    assert.equal(e.servable, 0);
    assert.equal(e.revenue.amount, 0);
    assert.equal(e.revenue.credit, 0);
    assert.equal(e.revenue.billable, false);
    assert.equal(e.latencyBucket, "lt_1ms");
    const text = JSON.stringify(e);
    assert.ok(!text.includes(MARKER), "no marker leak");
    assert.ok(!text.includes("busker.example"), "no destination leak");
    for (const f of NEVER_LOG_FIELDS)
      assert.ok(!(f in e), `${f} never logged`);
    assert.ok(Object.isFrozen(e));
  });

  test("never reads forbidden keys (throwing getters safe)", () => {
    const hostile = { event: "ads_impression", outcome: "counted",
      viewable: 1 };
    for (const f of NEVER_LOG_FIELDS)
      Object.defineProperty(hostile, f, {
        get() { throw new Error(`read ${f}`); },
      });
    const e = buildAdsLogEvent(hostile);
    assert.equal(e.viewable, 1);
  });

  test("unknown event drops; junk input drops", () => {
    assert.equal(buildAdsLogEvent({ event: "free_text" }), null);
    assert.equal(buildAdsLogEvent(null), null);
    assert.equal(buildAdsLogEvent("ads_next_decision"), null);
    assert.equal(buildAdsLogEvent({}), null);
  });

  test("unknown reason buckets, never echoes free text", () => {
    const e = buildAdsLogEvent({ event: "ads_next_decision",
      reason: `evil\n${MARKER}`, reasons: ["kill_switch", MARKER,
      "kill_switch"] });
    assert.equal(e.reason, "other_reason");
    assert.deepEqual(e.reasons, ["kill_switch", "other_reason"]);
    assert.ok(!JSON.stringify(e).includes(MARKER));
    assert.ok(ADS_LOG_REASONS.includes("first_turns_suppressed"));
    assert.ok(ADS_LOG_REASONS.includes("plan_not_free_or_guest"));
  });

  test("plan/creative/kind bucketing and clamps", () => {
    const e = buildAdsLogEvent({ event: "ads_next_decision",
      plan: "enterprise", creativeId: `../${MARKER}`,
      creativeKind: "gravity", capRemaining: 999, statusCode: 42,
      served: -1, viewable: 2.5, clicked: 1 });
    assert.equal(e.plan, "other");
    assert.ok(!("creativeId" in e));
    assert.equal(e.creativeKind, "suppressed");
    assert.equal(e.capRemaining, 6);
    assert.ok(!("statusCode" in e));
    assert.ok(!("served" in e) && !("viewable" in e));
    assert.equal(e.clicked, 1);
    const ok = buildAdsLogEvent({ event: "ads_next_decision",
      plan: "Guest", creativeId: "waitlist", creativeKind: "house" });
    assert.equal(ok.plan, "guest");
    assert.equal(ok.creativeId, "waitlist");
    assert.equal(ok.creativeKind, "house");
  });

  test("coarse tags only via closed vocabularies", () => {
    const e = buildAdsLogEvent({ event: "ads_next_decision",
      tags: { lang: "en-US", task: "debug", country: "gb",
        engine: "claude-sonnet-4", prompt: MARKER, path: MARKER } });
    assert.deepEqual(e.tags,
      { lang: "en", engine: "claude", task: "debug", country: "GB" });
    assert.ok(!JSON.stringify(e).includes(MARKER));
  });

  test("latency buckets incl. 300ms budget boundary and junk", () => {
    assert.equal(latencyBucket(0), "lt_1ms");
    assert.equal(latencyBucket(9.9), "1_10ms");
    assert.equal(latencyBucket(299.9), "100_300ms");
    assert.equal(latencyBucket(300), "300ms_plus");
    assert.equal(latencyBucket(NaN), "unknown");
    assert.equal(latencyBucket("5"), "unknown");
    assert.equal(latencyBucket(-1), "unknown");
  });

  test("format is exactly one JSON line", () => {
    const line = formatAdsLogEvent({ event: "ads_usage",
      outcome: "placeholder", servable: 0 });
    assert.ok(!line.includes("\n"));
    assert.equal(JSON.parse(line).servable, 0);
    assert.equal(formatAdsLogEvent({ event: "nope" }), null);
  });
});

describe("observer", () => {
  test("emits formatted lines; sink failure swallowed + counted", () => {
    const lines = [];
    const obs = createAdsObserver({ sink: (l) => lines.push(l) });
    obs.emit({ event: "ads_next_decision", outcome: "placeholder",
      servable: 0, prompt: MARKER });
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].includes(MARKER));
    const bad = createAdsObserver({
      sink: () => { throw new Error("sink down"); } });
    assert.ok(bad.emit({ event: "ads_usage" }) !== null);
    assert.deepEqual(bad.stats(),
      { seen: 1, emitted: 0, dropped: 1, sampledOut: 0 });
  });

  test("deterministic sampling every Nth", () => {
    const lines = [];
    const obs = createAdsObserver({
      sink: (l) => lines.push(l), sampleEvery: 3 });
    for (let i = 0; i < 9; i++) obs.emit({ event: "ads_usage" });
    assert.equal(lines.length, 3);
    assert.deepEqual(obs.stats(),
      { seen: 9, emitted: 3, dropped: 0, sampledOut: 6 });
  });
});

describe("metrics", () => {
  test("counters separate, reasons/latency counted, revenue zero", () => {
    const m = createAdsMetrics();
    m.record({ event: "ads_impression", outcome: "counted",
      creativeId: "waitlist", creativeKind: "house",
      served: 1, viewable: 1, clicked: 0, latencyMs: 5 });
    m.record({ event: "ads_impression", outcome: "duplicate",
      creativeId: "waitlist", creativeKind: "house", latencyMs: 500 });
    m.record({ event: "ads_next_decision", outcome: "suppressed",
      reason: "daily_cap_reached" });
    m.record({ event: "junk", prompt: MARKER });
    const s = m.snapshot();
    assert.equal(s.total, 3);
    assert.equal(s.dropped, 1);
    assert.deepEqual(s.byCreative.waitlist,
      { served: 1, viewable: 1, clicked: 0 });
    assert.equal(s.byReason.daily_cap_reached, 1);
    assert.equal(s.byLatencyBucket["300ms_plus"], 1);
    assert.equal(s.cap, 6);
    assert.equal(s.revenue.amount, 0);
    assert.ok(!JSON.stringify(s).includes(MARKER));
  });

  test("creative cardinality bounded, overflow folds to other", () => {
    const m = createAdsMetrics();
    for (let i = 0; i < 200; i++)
      m.record({ event: "ads_impression", outcome: "counted",
        creativeId: `c${i}`, served: 1 });
    const s = m.snapshot();
    assert.ok(Object.keys(s.byCreative).length <= 65);
    assert.ok(s.byCreative.other.served > 0);
  });
});

test("no network/clock/env surface in source", () => {
  const src = readFileSync(
    new URL("../src/ads/observability.mjs", import.meta.url), "utf8");
  for (const bad of ["fetch(", "http", "WebSocket", "Date.now",
                     "Math.random", "process.env"])
    assert.ok(!src.includes(bad), `no ${bad}`);
});
