// Adapted selective from Space115 cli/test/rate-limit.test.mjs
// (9,557 B sha256 612f6495…): the observability cross-check test
// is dropped here because cli observability lands separately
// (PR #73); everything else verbatim.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  createAdsRateLimiter, DEFAULT_COOLDOWN_MS, DEFAULT_RATE_LIMITS,
  MAX_COOLDOWN_MS, MAX_WINDOW_MS, normalizeRateLimitConfig,
  parseRetryAfterMs, RATE_LIMIT_SURFACES,
} from "../src/busker/rate-limit.mjs";

const MARKER = "SECRET_MARKER_PROMPT_CODE_PATH";
const T0 = 1_700_000_000_000;

test("defaults: surfaces closed, ceilings far above legit cadence", () => {
  assert.deepEqual([...RATE_LIMIT_SURFACES],
    ["next", "impression", "ad_open", "usage"]);
  assert.deepEqual(DEFAULT_RATE_LIMITS.next, { limit: 30, windowMs: 60000 });
  assert.deepEqual(DEFAULT_RATE_LIMITS.impression,
    { limit: 60, windowMs: 60000 });
  assert.deepEqual(DEFAULT_RATE_LIMITS.ad_open,
    { limit: 10, windowMs: 60000 });
  assert.deepEqual(DEFAULT_RATE_LIMITS.usage, { limit: 30, windowMs: 60000 });
  // 60s rotation for a full window never trips the next limit.
  const rl = createAdsRateLimiter();
  for (let i = 0; i < 30; i++)
    assert.equal(rl.tryAcquire("next", T0 + i * 1000).allowed, true);
});

test("sliding window: limit-th allowed, next denied, exact retry", () => {
  const rl = createAdsRateLimiter({ limits: { next: { limit: 3 } } });
  assert.equal(rl.tryAcquire("next", T0).remaining, 2);
  rl.tryAcquire("next", T0 + 1000);
  const third = rl.tryAcquire("next", T0 + 2000);
  assert.equal(third.allowed, true);
  assert.equal(third.remaining, 0);
  const denied = rl.tryAcquire("next", T0 + 3000);
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, "rate_limited");
  assert.equal(denied.retryAfterMs, 57000); // oldest + window - now
  // Denied attempts are not recorded: hammering cannot extend
  // the lockout, recovery is exactly at oldest + window.
  for (let i = 0; i < 50; i++) rl.tryAcquire("next", T0 + 3000 + i);
  assert.equal(rl.tryAcquire("next", T0 + 59999).allowed, false);
  assert.equal(rl.tryAcquire("next", T0 + 60000).allowed, true);
  // Window slides per-stamp, not in fixed blocks.
  assert.equal(rl.tryAcquire("next", T0 + 60001).allowed, false);
  assert.equal(rl.tryAcquire("next", T0 + 61000).allowed, true);
});

test("surfaces are independent buckets", () => {
  const rl = createAdsRateLimiter({ limits: {
    next: { limit: 1 }, impression: { limit: 1 },
    ad_open: { limit: 1 }, usage: { limit: 1 } } });
  for (const s of RATE_LIMIT_SURFACES)
    assert.equal(rl.tryAcquire(s, T0).allowed, true, s);
  for (const s of RATE_LIMIT_SURFACES)
    assert.equal(rl.tryAcquire(s, T0).allowed, false, s);
});

test("check peeks without consuming", () => {
  const rl = createAdsRateLimiter({ limits: { usage: { limit: 1 } } });
  assert.equal(rl.check("usage", T0).allowed, true);
  assert.equal(rl.check("usage", T0).remaining, 1);
  rl.tryAcquire("usage", T0);
  const peek = rl.check("usage", T0);
  assert.equal(peek.allowed, false);
  assert.equal(peek.retryAfterMs, 60000);
});

test("config can only tighten, never lift a default", () => {
  const cfg = normalizeRateLimitConfig({
    next: { limit: 9999, windowMs: 1 },          // lift attempt
    impression: { limit: 5, windowMs: 120000 },  // tighten
    ad_open: { limit: 0 },                       // block outright
    usage: { limit: "30", windowMs: NaN },       // junk -> default
    evil: { limit: 9999 },                       // unknown ignored
  });
  assert.deepEqual(cfg.next, { limit: 30, windowMs: 60000 });
  assert.deepEqual(cfg.impression, { limit: 5, windowMs: 120000 });
  assert.deepEqual(cfg.ad_open, { limit: 0, windowMs: 60000 });
  assert.deepEqual(cfg.usage, { limit: 30, windowMs: 60000 });
  assert.ok(!("evil" in cfg));
  assert.equal(normalizeRateLimitConfig(null).next.limit, 30);
  assert.equal(normalizeRateLimitConfig({
    next: { windowMs: 999999999 } }).next.windowMs, MAX_WINDOW_MS);
  const rl = createAdsRateLimiter({ limits: { ad_open: { limit: 0 } } });
  const v = rl.tryAcquire("ad_open", T0);
  assert.equal(v.allowed, false);
  assert.equal(v.reason, "rate_limited");
  assert.ok(v.retryAfterMs >= 1);
});

test("unknown surface and junk clock fail closed, consume nothing", () => {
  const rl = createAdsRateLimiter({ limits: { next: { limit: 1 } } });
  for (const bad of [MARKER, "Next", "", null, undefined, 42, {}]) {
    const v = rl.tryAcquire(bad, T0);
    assert.equal(v.allowed, false);
    assert.equal(v.reason, "invalid_input");
    assert.equal(v.surface, null);
    assert.ok(!JSON.stringify(v).includes(MARKER));
  }
  for (const badNow of [NaN, Infinity, -1, "now", null, undefined, {}]) {
    const v = rl.tryAcquire("next", badNow);
    assert.equal(v.allowed, false);
    assert.equal(v.reason, "invalid_input");
    assert.equal(v.retryAfterMs, null);
  }
  // Nothing was consumed by the junk calls.
  assert.equal(rl.tryAcquire("next", T0).allowed, true);
});

test("backwards clock expires nothing early", () => {
  const rl = createAdsRateLimiter({ limits: { next: { limit: 1 } } });
  rl.tryAcquire("next", T0 + 60000);
  const v = rl.tryAcquire("next", T0); // clock rewound a minute
  assert.equal(v.allowed, false);
  assert.equal(v.retryAfterMs, 120000);
  assert.equal(rl.tryAcquire("next", T0 + 120000).allowed, true);
});

test("guard runs fn only when allowed; throw does not refund", () => {
  const rl = createAdsRateLimiter({ limits: { next: { limit: 2 } } });
  let calls = 0;
  const ok = rl.guard("next", T0, () => { calls++; return "row"; });
  assert.equal(ok.allowed, true);
  assert.equal(ok.result, "row");
  assert.throws(() => rl.guard("next", T0, () => {
    calls++; throw new Error("boom");
  }));
  const denied = rl.guard("next", T0, () => { calls++; return "row"; });
  assert.equal(denied.allowed, false);
  assert.equal(denied.result, null);
  assert.equal(calls, 2); // denied fn never ran; throw consumed
  const junk = rl.guard("next", T0 + 60000, null);
  assert.equal(junk.allowed, false);
  assert.equal(junk.reason, "invalid_input");
});

test("server 429 cooldown: honoured, extend-only, clamped", () => {
  const rl = createAdsRateLimiter();
  assert.equal(rl.tryAcquire("next", T0).allowed, true);
  const note = rl.noteServerRateLimited("next", 30000, T0);
  assert.equal(note.cooldownMs, 30000);
  const v = rl.tryAcquire("next", T0 + 1000);
  assert.equal(v.allowed, false);
  assert.equal(v.reason, "rate_limited");
  assert.equal(v.retryAfterMs, 29000);
  // A shorter later note never shrinks the cooldown.
  rl.noteServerRateLimited("next", 1000, T0 + 1000);
  assert.equal(rl.tryAcquire("next", T0 + 2000).retryAfterMs, 28000);
  // Other surfaces unaffected; recovery at cooldown end.
  assert.equal(rl.tryAcquire("usage", T0 + 2000).allowed, true);
  assert.equal(rl.tryAcquire("next", T0 + 30000).allowed, true);
  // Junk retry value fails closed to the default cooldown.
  const rl2 = createAdsRateLimiter();
  for (const junk of [NaN, "30", -5, null, {}]) {
    const r = createAdsRateLimiter();
    assert.equal(r.noteServerRateLimited("next", junk, T0).cooldownMs,
      DEFAULT_COOLDOWN_MS);
  }
  assert.equal(rl2.noteServerRateLimited("next",
    999999999, T0).cooldownMs, MAX_COOLDOWN_MS);
  assert.equal(rl2.noteServerRateLimited(MARKER, 1000, T0), null);
  assert.equal(rl2.noteServerRateLimited("next", 1000, NaN), null);
});

test("parseRetryAfterMs: delta-seconds only, junk fails closed", () => {
  assert.equal(parseRetryAfterMs(30), 30000);
  assert.equal(parseRetryAfterMs("30"), 30000);
  assert.equal(parseRetryAfterMs(" 5 "), 5000);
  assert.equal(parseRetryAfterMs(0), 0);
  assert.equal(parseRetryAfterMs(999999), MAX_COOLDOWN_MS);
  for (const junk of ["Wed, 21 Oct 2015 07:28:00 GMT", "-5", "1.5",
    "", null, undefined, NaN, {}, []])
    assert.equal(parseRetryAfterMs(junk), DEFAULT_COOLDOWN_MS, String(junk));
});

test("snapshot: counts/cooldowns only, no identity or stamps", () => {
  const rl = createAdsRateLimiter({ limits: { next: { limit: 2 } } });
  rl.tryAcquire("next", T0);
  rl.noteServerRateLimited("usage", 5000, T0);
  const s = rl.snapshot(T0 + 1000);
  assert.deepEqual(s.next, { limit: 2, windowMs: 60000, used: 1,
    remaining: 1, cooldownMs: 0 });
  assert.equal(s.usage.remaining, 0);
  assert.equal(s.usage.cooldownMs, 4000);
  assert.ok(!JSON.stringify(s).includes(String(T0)));
  const junk = rl.snapshot(NaN);
  assert.equal(junk.next.remaining, 0);
  assert.equal(junk.next.cooldownMs, null);
});

test("memory bounded by limit; concurrent acquires count exactly", async () => {
  const rl = createAdsRateLimiter({ limits: { impression: { limit: 6 } } });
  const results = await Promise.all(Array.from({ length: 60 },
    async () => rl.tryAcquire("impression", T0)));
  assert.equal(results.filter((r) => r.allowed).length, 6);
  assert.equal(rl.snapshot(T0).impression.used, 6);
});

test("no network/storage/env/clock surface in source", () => {
  const src = readFileSync(new URL(
    "../src/busker/rate-limit.mjs", import.meta.url), "utf8");
  for (const banned of ["fetch(", "http", "WebSocket", "process.env",
    "Date.now", "Math.random", "readFile", "writeFile"])
    assert.ok(!src.includes(banned), banned);
});
