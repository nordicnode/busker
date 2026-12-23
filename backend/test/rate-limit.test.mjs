// Ads rate limit: fail-closed sliding window per bucket+surface,
// hashed keys, bounded memory, 429 guard, no pass-through mode.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  RATE_LIMIT_SURFACES, RATE_LIMIT_REASONS, DEFAULT_RATE_LIMITS,
  createAdsRateLimiter, isAdsRateLimiter, adsRateLimiterFor,
  rateLimitResponse, withAdsRateLimit,
} from "../src/ads/rate-limit.mjs";
import { handleAdsNextRequest } from "../src/ads/next.mjs";

const MARKER = "SECRET_MARKER";
const small = (limit = 3, windowMs = 10_000) =>
  createAdsRateLimiter({ limits: { next: { limit, windowMs } } });
const at = (nowMs, bucketKey = "bucket-a", surface = "next", cost) =>
  ({ surface, bucketKey, nowMs, ...(cost === undefined ? {} : { cost }) });

describe("sliding window", () => {
  test("allows to limit, then 429-shape denial with exact retry", () => {
    const rl = small(3, 10_000);
    assert.equal(rl.check(at(0)).remaining, 2);
    assert.equal(rl.check(at(1_000)).remaining, 1);
    assert.equal(rl.check(at(2_000)).remaining, 0);
    const denied = rl.check(at(3_000));
    assert.equal(denied.allowed, false);
    assert.equal(denied.reason, "rate_limited");
    assert.equal(denied.retryAfterMs, 7_000); // oldest 0 + window - now
    // Denied requests record nothing: retry shrinks, never extends.
    assert.equal(rl.check(at(9_999)).retryAfterMs, 1);
    // Oldest stamp expires at exactly windowMs: one slot frees.
    assert.equal(rl.check(at(10_000)).allowed, true);
    assert.equal(rl.check(at(10_000)).allowed, false);
    assert.equal(rl.check(at(11_000)).allowed, true);
  });

  test("buckets and surfaces are independent", () => {
    const rl = createAdsRateLimiter({
      limits: { next: { limit: 1, windowMs: 10_000 },
                usage: { limit: 1, windowMs: 10_000 } },
    });
    assert.equal(rl.check(at(0, "a")).allowed, true);
    assert.equal(rl.check(at(0, "a")).allowed, false);
    assert.equal(rl.check(at(0, "b")).allowed, true);
    assert.equal(rl.check(at(0, "a", "usage")).allowed, true);
  });

  test("cost consumes multiple slots; peek records nothing", () => {
    const rl = small(5);
    assert.equal(rl.peek(at(0, "a", "next", 5)).remaining, 0);
    assert.equal(rl.peek(at(0)).allowed, true);
    assert.equal(rl.snapshot().allowed, 0);
    assert.equal(rl.check(at(0, "a", "next", 4)).remaining, 1);
    assert.equal(rl.check(at(0, "a", "next", 2)).allowed, false);
    assert.equal(rl.check(at(0, "a", "next", 1)).remaining, 0);
  });

  test("defaults cover every surface; placeholder still serves nothing", async () => {
    assert.deepEqual([...RATE_LIMIT_SURFACES],
      ["next", "impression", "receipt", "usage"]);
    for (const s of RATE_LIMIT_SURFACES)
      assert.ok(DEFAULT_RATE_LIMITS[s].limit > 0);
    const rl = createAdsRateLimiter();
    const guarded = withAdsRateLimit(rl, (req, ctx) =>
      handleAdsNextRequest({ ...req, ...ctx.host }));
    const res = await guarded(
      { method: "GET", query: {} },
      { surface: "next", bucketKey: "b", nowMs: 0,
        host: { enabled: true, plan: "free", turnCount: 10,
                viewableTodayHouseTotal: 0 } });
    assert.equal(res.status, 200);
    assert.equal(res.body.ad, null);
    assert.equal(res.body.reason, "no_approved_creative");
  });
});

describe("fail-closed inputs", () => {
  test("junk key/surface/clock/cost denied, nothing recorded", () => {
    const rl = small();
    const cases = [
      [at(0, ""), "rate_limit_key_invalid"],
      [at(0, null), "rate_limit_key_invalid"],
      [at(0, 42), "rate_limit_key_invalid"],
      [at(0, "x".repeat(257)), "rate_limit_key_invalid"],
      [at(0, "a\nb"), "rate_limit_key_invalid"],
      [at(0, "a", "admin"), "rate_limit_surface_invalid"],
      [at(0, "a", null), "rate_limit_surface_invalid"],
      [at(NaN), "rate_limit_clock_invalid"],
      [at(-1), "rate_limit_clock_invalid"],
      [at("0"), "rate_limit_clock_invalid"],
      [at(Infinity), "rate_limit_clock_invalid"],
      [at(0, "a", "next", 0), "rate_limit_cost_invalid"],
      [at(0, "a", "next", 1.5), "rate_limit_cost_invalid"],
      [at(0, "a", "next", 4), "rate_limit_cost_invalid"], // cost > limit
      [null, "rate_limit_surface_invalid"],
      ["junk", "rate_limit_surface_invalid"],
    ];
    for (const [input, reason] of cases) {
      const v = rl.check(input);
      assert.equal(v.allowed, false, JSON.stringify(input));
      assert.equal(v.reason, reason, JSON.stringify(input));
    }
    assert.equal(rl.snapshot().keys, 0);
    assert.equal(rl.snapshot().allowed, 0);
    // Junk attempts did not spend the real bucket's allowance.
    assert.equal(rl.check(at(0)).allowed, true);
  });

  test("rewound clock denied and does not reset the window", () => {
    const rl = small(1, 10_000);
    assert.equal(rl.check(at(5_000)).allowed, true);
    const v = rl.check(at(4_999));
    assert.equal(v.reason, "rate_limit_clock_invalid");
    assert.equal(rl.check(at(5_000)).reason, "rate_limited");
    assert.equal(rl.check(at(15_000)).allowed, true);
  });

  test("throwing getters deny unavailable, never throw", () => {
    const rl = small();
    const hostile = {};
    Object.defineProperty(hostile, "surface", {
      get() { throw new Error(MARKER); },
    });
    const v = rl.check(hostile);
    assert.equal(v.allowed, false);
    assert.equal(v.reason, "rate_limit_unavailable");
    assert.ok(!JSON.stringify(v).includes(MARKER));
  });

  test("invalid config throws at wiring; ceilings cannot disable", () => {
    for (const cfg of [
      { limits: { next: { limit: 0 } } },
      { limits: { next: { limit: 10_001 } } },
      { limits: { next: { limit: 1.5 } } },
      { limits: { next: { windowMs: 999 } } },
      { limits: { next: { windowMs: 86_400_001 } } },
      { limits: { next: { limit: 3, enabled: false } } },
      { limits: { admin: { limit: 3 } } },
      { limits: "off" },
      { maxKeys: 0 },
      { deployment: "sometimes" },
      { instances: 0 },
    ]) assert.throws(() => createAdsRateLimiter(cfg), TypeError);
  });

  test("multi-isolate memory refuses rather than multiplying", () => {
    for (const cfg of [{ deployment: "multi" }, { instances: 2 }]) {
      const rl = createAdsRateLimiter(cfg);
      const v = rl.check(at(0));
      assert.equal(v.allowed, false);
      assert.equal(v.reason, "rate_limit_not_distributed");
      assert.equal(rl.snapshot().keys, 0);
    }
    assert.equal(createAdsRateLimiter({ instances: 1 })
      .check(at(0)).allowed, true);
  });
});

describe("bounded memory + privacy", () => {
  test("capacity denies new keys, never evicts active ones", () => {
    const rl = createAdsRateLimiter({
      limits: { next: { limit: 1, windowMs: 10_000 } }, maxKeys: 2,
    });
    assert.equal(rl.check(at(0, "a")).allowed, true);
    assert.equal(rl.check(at(0, "b")).allowed, true);
    const v = rl.check(at(1_000, "c"));
    assert.equal(v.reason, "rate_limit_capacity");
    // Active keys keep their (spent) limit: no reset by eviction.
    assert.equal(rl.check(at(1_000, "a")).reason, "rate_limited");
    // After expiry, capacity recovers.
    assert.equal(rl.check(at(10_000, "c")).allowed, true);
    assert.ok(rl.snapshot().keys <= 2);
  });

  test("raw bucket key never stored in snapshot or verdicts", () => {
    const rl = small(1);
    rl.check(at(0, MARKER));
    const denied = rl.check(at(0, MARKER));
    for (const text of [JSON.stringify(rl.snapshot()),
                        JSON.stringify(denied),
                        JSON.stringify(rateLimitResponse(denied))])
      assert.ok(!text.includes(MARKER), "no key leak");
    const snap = rl.snapshot();
    assert.equal(snap.allowed, 1);
    assert.equal(snap.denied, 1);
    assert.equal(snap.byReason.rate_limited, 1);
    assert.equal(snap.bySurface.next, 2);
    assert.equal(snap.distributed, false);
  });

  test("named limiter is shared; reconfigure throws", () => {
    const a = adsRateLimiterFor("test-shared",
      { limits: { next: { limit: 1, windowMs: 10_000 } } });
    const b = adsRateLimiterFor("test-shared");
    assert.equal(a, b);
    assert.equal(a.check(at(0)).allowed, true);
    assert.equal(b.check(at(0)).allowed, false); // one bound, not two
    assert.throws(() => adsRateLimiterFor("test-shared", {}), TypeError);
    assert.throws(() => adsRateLimiterFor(""), TypeError);
    assert.ok(isAdsRateLimiter(a));
    assert.ok(!isAdsRateLimiter({ check: () => ({ allowed: true }) }));
  });
});

describe("guard wrapper", () => {
  test("429 with retry-after; handler not called when denied", async () => {
    const rl = small(1, 10_000);
    let calls = 0;
    const guarded = withAdsRateLimit(rl, () => {
      calls += 1;
      return { status: 200, headers: {}, body: { ad: null } };
    });
    const ctx = { surface: "next", bucketKey: "a", nowMs: 0 };
    assert.equal((await guarded({}, ctx)).status, 200);
    const res = await guarded({}, { ...ctx, nowMs: 1_500 });
    assert.equal(calls, 1);
    assert.equal(res.status, 429);
    assert.equal(res.headers["retry-after"], "9"); // ceil(8500/1000)
    assert.equal(res.headers["x-ratelimit-limit"], "1");
    assert.equal(res.headers["x-ratelimit-remaining"], "0");
    assert.equal(res.body.ad, null);
    assert.equal(res.body.reason, "rate_limited");
    assert.equal(res.body.retryAfterMs, 8_500);
  });

  test("missing/forged limiter fails closed 503, no pass-through", async () => {
    let calls = 0;
    const handler = () => { calls += 1; return { status: 200 }; };
    for (const fake of [null, undefined, {}, { check: () => ({ allowed: true }) }]) {
      const res = await withAdsRateLimit(fake, handler)({}, {});
      assert.equal(res.status, 503);
      assert.equal(res.body.reason, "rate_limit_unavailable");
    }
    assert.equal(calls, 0);
    assert.throws(() => withAdsRateLimit(small(), null), TypeError);
  });

  test("client fields cannot supply bucket/surface/clock", async () => {
    // Guard reads only host context; a request stuffed with
    // rotating keys/clocks still hits the host bucket's bound.
    const rl = small(1, 10_000);
    const guarded = withAdsRateLimit(rl, () => ({ status: 200 }));
    const ctx = { surface: "next", bucketKey: "host", nowMs: 0 };
    assert.equal((await guarded(
      { query: { bucketKey: "x", nowMs: 999_999 } }, ctx)).status, 200);
    assert.equal((await guarded(
      { query: { bucketKey: "y", nowMs: 999_999 } },
      { ...ctx, nowMs: 1 })).status, 429);
  });

  test("handler errors propagate; stamp stands", async () => {
    const rl = small(1, 10_000);
    const guarded = withAdsRateLimit(rl, () => { throw new Error("boom"); });
    await assert.rejects(
      guarded({}, { surface: "next", bucketKey: "bucket-a", nowMs: 0 }), /boom/);
    assert.equal(rl.check(at(1)).reason, "rate_limited");
  });

  test("reasons taxonomy frozen; response sanitizes junk verdicts", () => {
    assert.ok(Object.isFrozen(RATE_LIMIT_REASONS));
    const res = rateLimitResponse({ reason: `evil${MARKER}`,
      retryAfterMs: "x", limit: "x" });
    assert.equal(res.status, 503);
    assert.equal(res.body.reason, "rate_limit_unavailable");
    assert.ok(!JSON.stringify(res).includes(MARKER));
  });

  test("no network/clock/env in source", () => {
    const src = readFileSync(
      new URL("../src/ads/rate-limit.mjs", import.meta.url), "utf8");
    for (const bad of ["fetch(", "Date.now", "new Date", "process.env",
                       "Math.random", "setTimeout", "setInterval"])
      assert.ok(!src.includes(bad), `source must not contain ${bad}`);
  });
});
