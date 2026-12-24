// PASS 309 selective core hardening (nordicnode0012@gmail.com
// Space 57 files PASS 309 tar 9da0f42f vs 829ad4e, main 5966d83;
// Space publishes no read/download actions, so repo-native port
// of its provider/waitlist/cache intent, not verbatim): a
// promo-shaped model returned on the paid route is refused even
// when the client named no model, waitlist state/signups must
// agree with waitlistView, an active session's same-route pin
// extends its lease so cache stats survive, junk cache figures
// refuse instead of clamping into fake turns, and cache usage
// is single-read snapshotted so hit rate stays within [0, 1].
// PASS255-307 not duplicated. No real provider, promo off,
// pool $0 fail-closed, waitlist joins nobody.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleCompletions } from "../src/routes.ts";
import { cacheHitRate, evaluateCacheGate } from "../src/cache.ts";
import { SessionTracker } from "../src/session.ts";
import { waitlistJoinFlow, BizCoreError } from "../src/biz-core-flow.ts";

const req = (body: unknown) =>
  new Request("http://x/v1/agent/completions", {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });

function makeDeps(resultModel: string, over: Record<string, unknown> = {}) {
  const settled: number[] = [];
  const deps = {
    loadKillSwitch: async () => ({
      paused: false, signupsEnabled: false, disabledRoutes: new Set<string>(),
    }),
    loadPool: async () => ({
      day: "2026-12-23", poolUsdMicros: 1_000_000,
      yesterdayRevenueUsdMicros: 0, creditsAllottedUsdMicros: 0,
      fixedInfraUsdMicros: 0, providers: [],
    }),
    budget: {
      reserve: async () => ({ allowed: true, reservationId: "res1" }),
      settle: async (_id: string, amount: number) => { settled.push(amount); },
    },
    today: () => "2026-12-23",
    newReservationId: () => "res1",
    provider: {
      complete: async () => ({
        text: "done", model: resultModel, provider: "mock",
        costUsdMicros: 500, cachedTokens: 0, inputTokens: 10,
        outputTokens: 5,
      }),
    },
    poolEnabled: true,
    ...over,
  };
  return { deps: deps as never, settled };
}

const paidBody = {
  session_id: "s1", mode: "paid", max_cost_usd_micros: 10_000,
  agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
};

test("paid result naming a promo model is refused, real cost settled", async () => {
  // Client named no model; provider returned a promo-shaped one:
  // logging/training terms with no badge/opt-in never echo, but
  // the validated spend still settles so the pool is not
  // undercounted (Mikey PR #91 mismatch rule).
  for (const model of ["acme/model:free", "acme/promo/model"]) {
    const { deps, settled } = makeDeps(model);
    const res = await handleCompletions(req(paidBody), deps);
    assert.equal(res.status, 502, model);
    assert.deepEqual(settled, [500], model);
  }
  const ok = makeDeps("acme/model-1");
  const res = await handleCompletions(req(paidBody), ok.deps);
  assert.equal(res.status, 200);
  assert.deepEqual(ok.settled, [500]);
});

test("plus result naming a promo model is refused", async () => {
  const { deps } = makeDeps("acme/model:free", {
    authenticate: async () => ({
      sub: "user-1", tier: "plus",
    }),
  });
  const res = await handleCompletions(req(paidBody), deps);
  assert.equal(res.status, 502);
});

test("waitlist state/signups incoherence refuses, coherent previews", () => {
  const join = (over: Record<string, unknown> = {}) => ({
    state: "waitlist", signups_available: false, consent: true,
    github_age_days: 90, queue_length: 41, ...over,
  });
  for (const over of [
    { state: "open", signups_available: false },
    { state: "waitlist", signups_available: true },
    { state: "paused", signups_available: true },
  ]) {
    assert.throws(() => waitlistJoinFlow(join(over)), BizCoreError,
      JSON.stringify(over));
  }
  assert.equal(waitlistJoinFlow(join()).position_preview, 42);
  assert.equal(
    waitlistJoinFlow(join({ state: "open", signups_available: true })).outcome,
    "ready_to_join_but_inert",
  );
  assert.equal(
    waitlistJoinFlow(join({ state: "paused" })).outcome, "paused_no_join",
  );
});

test("active session pin extends lease, cache stats survive", () => {
  const t = new SessionTracker();
  t.pin({ session_id: "s1", route: "a", now: 1000, ttl_ms: 1000 });
  assert.equal(t.recordUsage("s1", 100, 90).ok, true);
  const again = t.pin({ session_id: "s1", route: "a", now: 1900, ttl_ms: 1000 });
  assert.equal(again.ok && again.pin.expires_at_ms, 2900);
  // Past the original expiry the session is still the same one.
  const later = t.pin({ session_id: "s1", route: "a", now: 2100, ttl_ms: 1000 });
  assert.equal(later.ok && later.pin.epoch, 1);
  assert.equal(t.statsFor("s1")?.turns, 1);
  assert.equal(t.statsFor("s1")?.cached_tokens, 90);
});

test("recordUsage junk figures refuse, never clamp into a turn", () => {
  const t = new SessionTracker();
  t.pin({ session_id: "s1", route: "a", now: 1000 });
  for (const [input, cached] of [
    [Number.NaN, 0], [Number.POSITIVE_INFINITY, 0], [0, 0],
    [10.9, 9], [100, 101], [100, -1], [10_000_001, 0],
  ] as [number, number][]) {
    assert.equal(t.recordUsage("s1", input, cached).ok, false,
      `${input}/${cached}`);
  }
  assert.equal(t.statsFor("s1")?.turns, 0);
  assert.equal(t.recordUsage("s1", 100, 90).ok, true);
  assert.equal(t.statsFor("s1")?.hit_rate_bps, 9000);
});

test("cache usage single-read: flipping getter cannot break [0,1]", () => {
  const seq = [90, 90, 0, 90];
  let i = 0;
  const flipping = {
    get hitTokens() { return seq[Math.min(i++, seq.length - 1)] ?? 0; },
    missTokens: 10,
  };
  const rate = cacheHitRate(flipping);
  assert.ok(rate !== null && rate >= 0 && rate <= 1, String(rate));
  assert.equal(cacheHitRate({ hitTokens: 95, missTokens: 5 }), 0.95);
  // Beyond the per-turn token bound is garbled, not a rate.
  assert.equal(
    cacheHitRate({ hitTokens: 10_000_001, missTokens: 0 }), null,
  );
});

test("cache gate bounds turns and per-turn tokens", () => {
  const good = Array.from({ length: 20 }, (_, i) => ({
    hitTokens: i === 0 ? 0 : 100, missTokens: i === 0 ? 100 : 0,
  }));
  assert.equal(evaluateCacheGate(good).pass, true);
  const huge = Array.from({ length: 10_001 }, () => ({
    hitTokens: 1, missTokens: 0,
  }));
  assert.equal(evaluateCacheGate(huge).pass, false);
  const garbled = [...good];
  garbled[3] = { hitTokens: 10_000_001, missTokens: 0 };
  assert.equal(evaluateCacheGate(garbled).pass, false);
});
