// Ads abuse/fraud guard: behavioural signals, no identity
// tracking, fail-closed suppression + cooldown, 403/503 guard.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ABUSE_EVENT_TYPES, ABUSE_SIGNALS, ABUSE_SIGNAL_WEIGHTS,
  ABUSE_REASONS, DEFAULT_ABUSE_CONFIG,
  createAdsAbuseGuard, isAdsAbuseGuard, adsAbuseGuardFor,
  assessAbuseCounters, abuseResponse, withAdsAbuseGuard,
} from "../src/ads/abuse.mjs";
import { handleAdsNextRequest } from "../src/ads/next.mjs";
import { ADS_LOG_REASONS } from "../src/ads/observability.mjs";

const MARKER = "SECRET_MARKER";
const ev = (type, nowMs, extra = {}) =>
  ({ bucketKey: "bucket-a", nowMs, type, ...extra });
// Legit sequence: served, >=1s focused viewable, click.
const legit = (guard, imp, t0, bucketKey = "bucket-a") => {
  assert.equal(guard.check(ev("served", t0,
    { bucketKey, impressionId: imp })).allowed, true);
  assert.equal(guard.check(ev("viewable", t0 + 1000,
    { bucketKey, impressionId: imp, focusedContinuousMs: 1000 }))
    .allowed, true);
  assert.equal(guard.check(ev("clicked", t0 + 2000,
    { bucketKey, impressionId: imp })).allowed, true);
};

describe("legitimate cadence", () => {
  test("served/viewable/clicked and next pass; defaults provisional", () => {
    const guard = createAdsAbuseGuard();
    assert.equal(guard.check(ev("next", 0)).allowed, true);
    legit(guard, "imp-1", 0);
    legit(guard, "imp-2", 60_000);
    const snap = guard.snapshot();
    assert.equal(snap.allowed, 7);
    assert.equal(snap.suppressed, 0);
    assert.equal(snap.cooldowns, 0);
    assert.deepEqual([...ABUSE_EVENT_TYPES],
      ["next", "served", "viewable", "clicked", "receipt",
       "cap_refused", "duplicate"]);
    assert.ok(DEFAULT_ABUSE_CONFIG.scoreThreshold > 0);
    for (const s of ABUSE_SIGNALS)
      assert.ok(ABUSE_SIGNAL_WEIGHTS[s] > 0);
  });

  test("placeholder next behind guard still serves nothing", async () => {
    const guard = createAdsAbuseGuard();
    const guarded = withAdsAbuseGuard(guard, (req, ctx) =>
      handleAdsNextRequest({ ...req, ...ctx.host }));
    const res = await guarded(
      { method: "GET", query: {} },
      { bucketKey: "b", nowMs: 0, type: "next",
        host: { enabled: true, plan: "free", turnCount: 10,
                viewableTodayHouseTotal: 0 } });
    assert.equal(res.status, 200);
    assert.equal(res.body.ad, null);
    assert.equal(res.body.reason, "no_approved_creative");
  });
});

describe("fraud signals suppress the event", () => {
  test("click without viewable; second trips cooldown", () => {
    const guard = createAdsAbuseGuard();
    const first = guard.check(ev("clicked", 0, { impressionId: "i1" }));
    assert.equal(first.allowed, false);
    assert.equal(first.action, "suppress_event");
    assert.deepEqual([...first.signals], ["click_without_viewable"]);
    assert.equal(first.score, 40);
    const second = guard.check(ev("clicked", 1000,
      { impressionId: "i2" }));
    assert.equal(second.action, "suppress_bucket");
    assert.equal(second.score, 80);
    assert.equal(second.retryAfterMs,
      DEFAULT_ABUSE_CONFIG.cooldownMs);
    // Cooldown suppresses even legit events, never extends.
    const during = guard.check(ev("next", 2000));
    assert.equal(during.allowed, false);
    assert.equal(during.retryAfterMs,
      DEFAULT_ABUSE_CONFIG.cooldownMs - 1000);
    assert.equal(guard.check(ev("next",
      1000 + DEFAULT_ABUSE_CONFIG.cooldownMs)).allowed, true);
    assert.equal(guard.snapshot().cooldowns, 1);
  });

  test("viewable without served and sub-second claim stack", () => {
    const guard = createAdsAbuseGuard();
    const v = guard.check(ev("viewable", 0,
      { impressionId: "i1", focusedContinuousMs: 999 }));
    assert.equal(v.allowed, false);
    assert.deepEqual([...v.signals].sort(),
      ["subsecond_viewable_claim", "viewable_without_served"]);
    assert.equal(v.score, 50);
    assert.equal(v.action, "suppress_bucket");
  });

  test("user action viewable is not sub-second; served first ok", () => {
    const guard = createAdsAbuseGuard();
    guard.check(ev("served", 0, { impressionId: "i1" }));
    const v = guard.check(ev("viewable", 500,
      { impressionId: "i1", userAction: true }));
    assert.equal(v.allowed, true);
  });

  test("duplicate storm on 4th repeat of same impression+type", () => {
    const guard = createAdsAbuseGuard();
    for (let i = 0; i < 3; i += 1)
      assert.equal(guard.check(ev("served", i * 1000,
        { impressionId: "i1" })).allowed, true);
    const storm = guard.check(ev("served", 3000,
      { impressionId: "i1" }));
    assert.equal(storm.allowed, false);
    assert.deepEqual([...storm.signals], ["duplicate_storm"]);
  });

  test("impression burst above rotation cadence", () => {
    const guard = createAdsAbuseGuard(
      { config: { burstLimit: 3 } });
    for (let i = 0; i < 3; i += 1)
      assert.equal(guard.check(ev("served", i * 100,
        { impressionId: `i${i}` })).allowed, true);
    const burst = guard.check(ev("served", 300,
      { impressionId: "i3" }));
    assert.deepEqual([...burst.signals], ["impression_burst"]);
    // Other bucket unaffected.
    assert.equal(guard.check(ev("served", 300,
      { bucketKey: "bucket-b", impressionId: "i3" })).allowed, true);
  });

  test("cap probing and receipt replay", () => {
    const guard = createAdsAbuseGuard(
      { config: { capProbeLimit: 3 } });
    assert.equal(guard.check(ev("cap_refused", 0)).allowed, true);
    assert.equal(guard.check(ev("cap_refused", 1000)).allowed, true);
    const probe = guard.check(ev("cap_refused", 2000));
    assert.deepEqual([...probe.signals], ["cap_probing"]);

    const g2 = createAdsAbuseGuard();
    assert.equal(g2.check(ev("receipt", 0,
      { impressionId: "i1", outcome: "counted" })).allowed, true);
    const replay = g2.check(ev("receipt", 1000,
      { impressionId: "i1", outcome: "counted" }));
    assert.deepEqual([...replay.signals], ["receipt_replay"]);
    const g3 = createAdsAbuseGuard();
    assert.deepEqual([...g3.check(ev("receipt", 0,
      { impressionId: "i9", outcome: "duplicate" })).signals],
      ["receipt_replay"]);
  });

  test("impossible click speed and click ratio anomaly", () => {
    const guard = createAdsAbuseGuard();
    guard.check(ev("served", 0, { impressionId: "i1" }));
    guard.check(ev("viewable", 100,
      { impressionId: "i1", userAction: true }));
    const fast = guard.check(ev("clicked", 200,
      { impressionId: "i1" }));
    assert.deepEqual([...fast.signals], ["impossible_click_speed"]);

    const g2 = createAdsAbuseGuard();
    for (let i = 0; i < 4; i += 1) legit(g2, `r${i}`, i * 60_000);
    g2.check(ev("served", 240_000, { impressionId: "r4" }));
    g2.check(ev("viewable", 241_000,
      { impressionId: "r4", focusedContinuousMs: 1000 }));
    // 5 clicks / 5 viewables in window = ratio 1 > 0.8.
    const ratio = g2.check(ev("clicked", 242_000,
      { impressionId: "r4" }));
    assert.deepEqual([...ratio.signals], ["click_ratio_anomaly"]);
  });
});

describe("fail-closed inputs and config", () => {
  test("junk bucket/type/clock/impression suppressed, unrecorded", () => {
    const guard = createAdsAbuseGuard();
    const cases = [
      null, [], {}, ev("next", 0, { bucketKey: "" }),
      ev("next", 0, { bucketKey: 42 }),
      ev("bogus", 0), ev("next", Number.NaN), ev("next", -1),
      ev("next", "0"), ev("served", 0, { impressionId: "a;b" }),
      ev("served", 0, { impressionId: 7 }),
    ];
    for (const c of cases) {
      const r = guard.check(c);
      assert.equal(r.allowed, false);
      assert.ok(ABUSE_REASONS.includes(r.reason));
    }
    assert.equal(guard.snapshot().keys, 0);
    assert.equal(guard.snapshot().allowed, 0);
  });

  test("rewound clock suppressed; window score decays", () => {
    const guard = createAdsAbuseGuard();
    guard.check(ev("clicked", 5000, { impressionId: "i1" }));
    const rewound = guard.check(ev("next", 4999));
    assert.equal(rewound.reason, "abuse_clock_invalid");
    // After window, old signal no longer scores.
    const later = guard.check(ev("clicked",
      5000 + DEFAULT_ABUSE_CONFIG.windowMs + 1,
      { impressionId: "i2" }));
    assert.equal(later.score, 40);
    assert.equal(later.action, "suppress_event");
  });

  test("invalid config throws; guard cannot be disabled", () => {
    for (const config of [
      { scoreThreshold: 9 }, { scoreThreshold: 101 },
      { cooldownMs: 0 }, { windowMs: 1000 },
      { burstLimit: 1 }, { clickRatioMax: 0 },
      { clickRatioMax: 2 }, { nope: 1 }, { burstLimit: 2.5 },
    ]) assert.throws(() => createAdsAbuseGuard({ config }), TypeError);
    assert.throws(() => createAdsAbuseGuard({ maxKeys: 0 }), TypeError);
    assert.throws(() => createAdsAbuseGuard({ deployment: "x" }),
      TypeError);
  });

  test("multi-isolate memory guard refuses everything", () => {
    for (const opts of [{ deployment: "multi" }, { instances: 2 }]) {
      const guard = createAdsAbuseGuard(opts);
      const r = guard.check(ev("next", 0));
      assert.equal(r.allowed, false);
      assert.equal(r.reason, "abuse_not_distributed");
      assert.equal(guard.snapshot().distributed, false);
    }
  });

  test("capacity suppresses new bucket, never evicts active", () => {
    const guard = createAdsAbuseGuard({ maxKeys: 1 });
    guard.check(ev("clicked", 0, { impressionId: "i1" })); // score 40
    const other = guard.check(ev("next", 1000,
      { bucketKey: "bucket-b" }));
    assert.equal(other.reason, "abuse_capacity");
    // Original bucket retained its score.
    const again = guard.check(ev("clicked", 2000,
      { impressionId: "i2" }));
    assert.equal(again.score, 80);
  });
});

describe("no identity tracking", () => {
  test("raw bucket/impression never stored or echoed; getters safe", () => {
    const guard = createAdsAbuseGuard();
    const hostile = {
      bucketKey: MARKER, nowMs: 0, type: "clicked",
      impressionId: `${MARKER}-imp`, creativeId: "waitlist",
      get prompt() { throw new Error(MARKER); },
      get code() { throw new Error(MARKER); },
      get path() { throw new Error(MARKER); },
      get identity() { throw new Error(MARKER); },
      get installDayHash() { throw new Error(MARKER); },
      get destinationUrl() { throw new Error(MARKER); },
    };
    const r = guard.check(hostile);
    assert.equal(r.allowed, false);
    const blob = JSON.stringify([r, guard.snapshot(),
      abuseResponse(r)]);
    assert.ok(!blob.includes(MARKER));
    assert.ok(!blob.includes("waitlist"));
  });

  test("throwing allowlisted getter fails closed unavailable", () => {
    const guard = createAdsAbuseGuard();
    const r = guard.check({
      get bucketKey() { throw new Error(MARKER); },
      nowMs: 0, type: "next",
    });
    assert.equal(r.reason, "abuse_unavailable");
    assert.ok(!JSON.stringify(r).includes(MARKER));
  });

  test("source scan: no network/clock/env/random", () => {
    const src = readFileSync(
      new URL("../src/ads/abuse.mjs", import.meta.url), "utf8");
    for (const banned of ["fetch(", "Date.now", "process.env",
                          "Math.random", "setTimeout"])
      assert.ok(!src.includes(banned), banned);
  });
});

describe("aggregate counters, named guard, wrapper", () => {
  test("assessAbuseCounters impossible shapes", () => {
    assert.equal(assessAbuseCounters(
      { served: 10, viewable: 6, clicked: 1 }).suppress, false);
    assert.deepEqual([...assessAbuseCounters(
      { served: 1, viewable: 2, clicked: 3 }).signals],
      ["viewable_without_served", "click_without_viewable"]);
    assert.equal(assessAbuseCounters(
      { served: 5, viewable: 5, clicked: 5 }).signals
      .includes("click_ratio_anomaly"), true);
    assert.equal(assessAbuseCounters({ duplicates: 4 }).suppress, true);
    assert.equal(assessAbuseCounters({ capRefused: 5 }).suppress, true);
    for (const junk of [null, [], { served: -1 }, { clicked: 1.5 },
                        { viewable: "6" }]) {
      const r = assessAbuseCounters(junk);
      assert.equal(r.suppress, true);
      assert.equal(r.reason, "abuse_input_invalid");
    }
  });

  test("named guard shared; reconfigure throws; brand check", () => {
    const a = adsAbuseGuardFor("abuse-test-a");
    assert.equal(adsAbuseGuardFor("abuse-test-a"), a);
    assert.throws(() => adsAbuseGuardFor("abuse-test-a", {}),
      TypeError);
    assert.equal(isAdsAbuseGuard(a), true);
    assert.equal(isAdsAbuseGuard({ check: () => ({}) }), false);
    assert.equal(isAdsAbuseGuard(null), false);
  });

  test("wrapper: suppressed 403 handler uncalled; missing 503", async () => {
    const guard = createAdsAbuseGuard();
    let calls = 0;
    const guarded = withAdsAbuseGuard(guard, () => {
      calls += 1;
      return { status: 200, body: { ok: true } };
    });
    const bad = await guarded({}, {
      bucketKey: "b", nowMs: 0, type: "clicked", impressionId: "i1",
      // Client-supplied fields in request must not matter.
    });
    assert.equal(bad.status, 403);
    assert.equal(bad.body.reason, "abuse_suppressed");
    assert.deepEqual(bad.body.signals, ["click_without_viewable"]);
    assert.equal(calls, 0);
    const ok = await guarded({}, {
      bucketKey: "b2", nowMs: 0, type: "next" });
    assert.equal(ok.status, 200);
    assert.equal(calls, 1);
    for (const missing of [null, undefined, { check: () => ({}) }]) {
      const res = await withAdsAbuseGuard(missing, () => {
        calls += 1;
      })({}, { bucketKey: "b", nowMs: 0, type: "next" });
      assert.equal(res.status, 503);
      assert.equal(res.body.reason, "abuse_unavailable");
    }
    assert.equal(calls, 1);
    assert.throws(() => withAdsAbuseGuard(guard, null), TypeError);
  });

  test("handler errors propagate; observability taxonomy includes", async () => {
    const guard = createAdsAbuseGuard();
    const guarded = withAdsAbuseGuard(guard, () => {
      throw new Error("boom");
    });
    await assert.rejects(
      guarded({}, { bucketKey: "b", nowMs: 0, type: "next" }),
      /boom/);
    for (const reason of ABUSE_REASONS)
      assert.ok(ADS_LOG_REASONS.includes(reason), reason);
    const res = abuseResponse({ reason: MARKER, signals: [MARKER] });
    assert.equal(res.status, 503);
    assert.ok(!JSON.stringify(res).includes(MARKER));
  });
});
