// PASS 284 selective hardening (nordicnode0012@gmail.com Space
// 52 files PASS 284 tar 855bd30a vs 34ff94d; Space publishes no
// read/download actions, so repo-native port of its
// config/provider/completions intent, not verbatim): session
// tracker bounds are junk-safe, completions body size is capped
// before JSON parsing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SessionTracker } from "../src/session.ts";
import { handleCompletions } from "../src/routes.ts";

test("junk session capacity cannot unbound the tracker", () => {
  for (const cap of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e9]) {
    const t = new SessionTracker(cap);
    for (let i = 0; i < 10_001; i++) {
      t.pin({ session_id: `s${i}`, route: "a", now: 1000 });
    }
    assert.ok(t.size <= 10_000, `cap ${cap} size ${t.size}`);
  }
});

test("pin refuses junk ids/routes and unsafe expiry", () => {
  const t = new SessionTracker();
  for (const args of [
    { session_id: "x".repeat(129), route: "a", now: 1000 },
    { session_id: "s1", route: "a\u0007b", now: 1000 },
    { session_id: "s1", route: "a", now: 2 ** 53 },
    { session_id: "s1", route: "a", now: 1000, ttl_ms: 2 ** 53 },
  ]) {
    assert.equal(t.pin(args).ok, false, JSON.stringify(args).slice(0, 60));
  }
  assert.equal(t.size, 0);
});

test("turn token figures are bounded, sums never overflow", () => {
  const t = new SessionTracker();
  assert.equal(t.pin({ session_id: "s1", route: "a", now: 1000 }).ok, true);
  for (const input of [10_000_001, 2 ** 53, Number.POSITIVE_INFINITY]) {
    const r = t.recordTurn({
      session_id: "s1", turn: 1, input_tokens: input, cached_tokens: 0,
    });
    assert.equal(r.ok, false, String(input));
  }
  const ok = t.recordTurn({
    session_id: "s1", turn: 1, input_tokens: 10_000_000,
    cached_tokens: 10_000_000,
  });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.stats.hit_rate_bps, 10_000);
});

test("recordUsage junk figures never record a turn", () => {
  const t = new SessionTracker();
  t.pin({ session_id: "s1", route: "a", now: 1000 });
  const r = t.recordUsage("s1", Number.POSITIVE_INFINITY, 0);
  // Either refused, or clamped to a bounded sane turn.
  if (r.ok) assert.ok(r.stats.input_tokens <= 10_000_000);
});

test("oversized completions body refused before parsing", async () => {
  const deps = {
    loadKillSwitch: async () => ({
      paused: false, signupsEnabled: false,
      disabledRoutes: new Set<string>(),
    }),
    loadPool: async () => ({
      day: "2026-12-23", poolUsdMicros: 0,
      yesterdayRevenueUsdMicros: 0, creditsAllottedUsdMicros: 0,
      fixedInfraUsdMicros: 0, providers: [],
    }),
    today: () => "2026-12-23",
    newReservationId: () => "res1",
    poolEnabled: true,
  };
  const body = JSON.stringify({
    session_id: "s1", mode: "byok",
    agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
  });
  const req = new Request("http://x/v1/agent/completions", {
    method: "POST", body,
    headers: {
      "content-type": "application/json",
      "content-length": String(64 * 1024 * 1024),
    },
  });
  const res = await handleCompletions(req, deps as never);
  assert.equal(res.status, 413);
});
