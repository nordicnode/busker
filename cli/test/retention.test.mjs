// Retention / purge contract for Busker CLI house ads.
//
// Adapted from nordicnode009@gmail.com Space130
// cli/test/retention.test.mjs (15,514 B, sha256 11023a27…):
// the Space harness also pins abuse/aggregate/ads/impression/
// rotation-store modules, which are not on main yet, so this
// landing keeps the sections for the stateful modules main
// has (observability, rate-limit, unlock) plus the
// no-deletion source scan over all of cli/src/busker. The
// remaining sections land with their modules.
//
// HAL scope: retention/purge, NO deletions. The CLI therefore
// has no purge/delete surface at all: local ads state is
// bounded in-memory session state that expires by
// TTL/window/ring eviction. Nothing here deletes user files,
// history, or records. Placeholder creatives serve nothing;
// revenue stays 0.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import * as observabilityModule from "../src/busker/observability.mjs";
import {
  createAdsObserver, DEFAULT_MAX_EVENTS, MAX_CREATIVE_IDS,
} from "../src/busker/observability.mjs";
import * as rateLimitModule from "../src/busker/rate-limit.mjs";
import {
  createAdsRateLimiter, DEFAULT_RATE_LIMITS,
} from "../src/busker/rate-limit.mjs";
import * as unlockModule from "../src/busker/unlock.mjs";
import { evaluateUnlock } from "../src/busker/unlock.mjs";

const T0 = 1_700_000_000_000;
const DAY = "2026-12-23";
const NEXT_DAY = "2026-12-24";

// --- Observability: bounded ring, aggregates only -------------

test("observer ring evicts oldest exactly at maxEvents", () => {
  const o = createAdsObserver({ maxEvents: 3 });
  for (let i = 0; i < 5; i++)
    o.record({ type: "decision", reason: "kill_switch",
      creativeId: `c${i}`, atMs: T0 + i * 60_000 });
  const s = o.snapshot();
  assert.equal(s.recorded, 5);
  assert.equal(s.buffered, 3);
  assert.equal(s.evicted, 2);
  assert.equal(s.maxEvents, 3);
  assert.equal(s.revenue, 0);
  // Oldest two gone; retained window is the newest three.
  assert.deepEqual(o.events().map((e) => e.creativeId),
    ["c2", "c3", "c4"]);
  // Aggregates are counts, retained without the raw events.
  assert.equal(s.byType.decision, 5);
});

test("observer retention cap cannot be widened by junk config", () => {
  for (const bad of [undefined, null, 0, -1, 1.5, "10", NaN, Infinity])
    assert.equal(createAdsObserver({ maxEvents: bad })
      .snapshot().maxEvents, DEFAULT_MAX_EVENTS);
  assert.equal(createAdsObserver({ maxEvents: 10 ** 9 })
    .snapshot().maxEvents, 100_000);
});

test("observer timestamps retained only to the minute", () => {
  const o = createAdsObserver();
  const e = o.record({ type: "served", atMs: T0 + 59_999 });
  assert.equal(e.atMinute % 60_000, 0);
  assert.ok(e.atMinute <= T0 + 59_999);
  assert.ok(!("atMs" in e));
});

test("observer creative cardinality folds past the cap", () => {
  const o = createAdsObserver();
  for (let i = 0; i < MAX_CREATIVE_IDS + 5; i++)
    o.record({ type: "served", creativeId: `creative-${i}` });
  const byCreative = o.snapshot().byCreative;
  assert.equal(Object.keys(byCreative).length, MAX_CREATIVE_IDS + 1);
  assert.equal(byCreative.other, 5);
});

test("observer events() copy cannot mutate retained state", () => {
  const o = createAdsObserver();
  o.record({ type: "served", creativeId: "waitlist" });
  const copy = o.events();
  assert.ok(Object.isFrozen(copy));
  assert.ok(Object.isFrozen(copy[0]));
  assert.equal(o.snapshot().buffered, 1);
});

// --- Rate limiter: stamps expire, denials not retained --------

test("rate-limit stamps expire exactly one window after use", () => {
  const { limit, windowMs } = DEFAULT_RATE_LIMITS.ad_open;
  const rl = createAdsRateLimiter();
  for (let i = 0; i < limit; i++)
    assert.equal(rl.tryAcquire("ad_open", T0).allowed, true);
  assert.equal(rl.tryAcquire("ad_open", T0).allowed, false);
  assert.equal(rl.snapshot(T0).ad_open.used, limit);
  assert.equal(rl.tryAcquire("ad_open", T0 + windowMs - 1).allowed,
    false);
  // Denied attempts were not retained, so recovery is exact.
  assert.equal(rl.tryAcquire("ad_open", T0 + windowMs).allowed, true);
  assert.equal(rl.snapshot(T0 + windowMs).ad_open.used, 1);
});

test("rate-limit backwards clock retains stamps (no early expiry)", () => {
  const rl = createAdsRateLimiter();
  rl.tryAcquire("usage", T0 + 60_000);
  const s = rl.snapshot(T0);
  assert.equal(s.usage.used, 1);
  assert.equal(rl.check("usage", T0).remaining,
    DEFAULT_RATE_LIMITS.usage.limit - 1);
});

test("rate-limit server cooldown expires and only extends", () => {
  const rl = createAdsRateLimiter();
  rl.noteServerRateLimited("next", 30_000, T0);
  rl.noteServerRateLimited("next", 1_000, T0); // cannot shrink
  assert.equal(rl.check("next", T0 + 29_999).allowed, false);
  assert.equal(rl.check("next", T0 + 30_000).allowed, true);
  assert.equal(rl.snapshot(T0 + 30_000).next.cooldownMs, 0);
});

// --- Expiry surfaces: credits ---------------------------------

test("expired credits are excluded, expiry day still counts", () => {
  const base = {
    settledCashMinor: 0, spentMinor: 0, committedMinor: 0,
    reconciledOn: DAY, varianceMinor: 0, unverifiedEntries: 0,
    outOfPocketMinor: 0, currency: "USD", credits: [{
      provider: "prov-a", amountMinor: 20_000,
      expiresOn: DAY, status: "granted",
    }],
  };
  assert.equal(evaluateUnlock(base,
    { asOf: DAY, provider: "prov-a" }).poolMinor, 20_000);
  const after = evaluateUnlock(base,
    { asOf: NEXT_DAY, provider: "prov-a" });
  assert.equal(after.poolMinor, 0);
  assert.equal(after.creditsExcludedMinor, 20_000);
});

// --- No deletions, no purge surface ---------------------------

test("no module exports a purge/delete/clear surface", () => {
  const modules = {
    observabilityModule, rateLimitModule, unlockModule,
  };
  for (const [name, mod] of Object.entries(modules))
    for (const key of Object.keys(mod))
      assert.ok(!/purge|delete|clear|wipe|erase|destroy/i.test(key),
        `${name} exports ${key}`);
});

test("source scan: no file deletion in cli/src/busker", () => {
  const srcDir = new URL("../src/busker/", import.meta.url);
  for (const file of readdirSync(srcDir)) {
    const source = readFileSync(new URL(file, srcDir), "utf8");
    assert.ok(!/\brmSync\b|\brmdirSync\b|\btruncateSync\b|\bfs\.rm\b/
      .test(source), `${file} must not delete/truncate files`);
    assert.ok(!source.includes("unlink"),
      `${file} must not unlink anything`);
  }
});
