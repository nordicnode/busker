import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import {
  CACHE_GATE,
  cacheGate,
  canReusePrefix,
  doctorCacheGate,
  formatCacheGate,
  normalizeRoute,
  pinRoute,
} from "../src/busker/route-pin.mjs";
import { run } from "../src/cli.mjs";

test("normalizeRoute accepts provider/model and objects", () => {
  assert.equal(normalizeRoute("anthropic/claude-x").id, "anthropic/claude-x");
  assert.equal(normalizeRoute({ provider: "DeepSeek", model: "deepseek-chat" }).id, "deepseek/deepseek-chat");
});

test("normalizeRoute rejects malformed and credential-bearing routes", () => {
  for (const bad of ["", "noslash", "/model", "provider/", "a b/model", "provider/mo del", null, 42, {}, { provider: "x" }]) {
    assert.equal(normalizeRoute(bad), null, JSON.stringify(bad));
  }
});

test("first pin starts epoch 1, cold prefix", () => {
  const r = pinRoute(null, "anthropic/claude-x");
  assert.equal(r.ok, true);
  assert.equal(r.state.epoch, 1);
  assert.equal(r.switched, false);
  assert.equal(r.prefixStable, false);
});

test("re-pinning the same route keeps epoch and prefix", () => {
  const first = pinRoute(null, "anthropic/claude-x").state;
  const again = pinRoute(first, { provider: "anthropic", model: "claude-x" });
  assert.equal(again.state, first);
  assert.equal(again.state.epoch, 1);
  assert.equal(again.prefixStable, true);
});

test("switching route starts a new epoch, prefix not inherited", () => {
  const first = pinRoute(null, "anthropic/claude-x").state;
  const switched = pinRoute(first, "deepseek/deepseek-chat");
  assert.equal(switched.switched, true);
  assert.equal(switched.state.epoch, 2);
  assert.equal(switched.prefixStable, false);
  assert.equal(switched.state.route.id, "deepseek/deepseek-chat");
});

test("switching back is another new epoch, never the old prefix", () => {
  let s = pinRoute(null, "anthropic/claude-x").state;
  s = pinRoute(s, "deepseek/deepseek-chat").state;
  const back = pinRoute(s, "anthropic/claude-x");
  assert.equal(back.state.epoch, 3);
  assert.equal(back.prefixStable, false);
});

test("invalid route leaves state unchanged", () => {
  const first = pinRoute(null, "anthropic/claude-x").state;
  const bad = pinRoute(first, "not a route");
  assert.equal(bad.ok, false);
  assert.equal(bad.state, first);
});

test("canReusePrefix only for the exact pinned route", () => {
  const s = pinRoute(null, "anthropic/claude-x").state;
  assert.equal(canReusePrefix(s, "anthropic/claude-x"), true);
  assert.equal(canReusePrefix(s, "anthropic/other"), false);
  assert.equal(canReusePrefix(s, "deepseek/deepseek-chat"), false);
  assert.equal(canReusePrefix(s, "garbage"), false);
  assert.equal(canReusePrefix(null, "anthropic/claude-x"), false);
});

test("cache gate passes at exactly 90/95 with enough turns", () => {
  const g = cacheGate({ cumulative: 0.9, steady: 0.95, turns: 5 });
  assert.equal(g.status, "pass");
  assert.equal(g.pass, true);
});

test("cache gate fails below either threshold", () => {
  assert.equal(cacheGate({ cumulative: 0.899, steady: 0.99, turns: 20 }).status, "fail");
  assert.equal(cacheGate({ cumulative: 0.99, steady: 0.949, turns: 20 }).status, "fail");
});

test("cache gate no-data is never a pass: missing, NaN, short, out of range", () => {
  for (const input of [
    {},
    { cumulative: NaN, steady: 0.99, turns: 20 },
    { cumulative: 0.99, steady: 0.99, turns: CACHE_GATE.minTurns - 1 },
    { cumulative: 1.5, steady: 0.99, turns: 20 },
    { cumulative: 0.99, steady: 0.99, turns: 5.5 },
  ]) {
    const g = cacheGate(input);
    assert.equal(g.status, "no-data", JSON.stringify(input));
    assert.equal(g.pass, false);
  }
});

test("doctorCacheGate reads ratios from env, garbled is no-data", () => {
  assert.equal(
    doctorCacheGate({ BUSKER_CACHE_CUMULATIVE: "0.9216", BUSKER_CACHE_STEADY: "0.9610", BUSKER_CACHE_TURNS: "20" }).status,
    "pass",
  );
  assert.equal(doctorCacheGate({}).status, "no-data");
  assert.equal(doctorCacheGate({ BUSKER_CACHE_CUMULATIVE: "banana" }).status, "no-data");
});

test("doctor reports cache gate no-data, not a pass, and never key values", async () => {
  const lines = [];
  const secret = "sk-test-route-pin-secret";
  const code = await run(["doctor"], {
    env: { OPENAI_API_KEY: secret },
    cwd: tmpdir(),
    out: (s) => lines.push(s),
    err: () => {},
  });
  const text = lines.join("\n");
  assert.equal(code, 0);
  assert.match(text, /Cache gate: no data \(not a pass/);
  assert.ok(!text.includes(secret));
  assert.equal(formatCacheGate({ status: "pass", pass: true, reasons: [] }), "Cache gate: PASS (cumulative >=90%, steady >=95%)");
});
