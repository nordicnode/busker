// PASS 312 selective core hardening (nordicnode0012@gmail.com
// Space59 vs main bcb9c95; Space publishes no read/download
// actions, so repo-native landing, not verbatim).
import assert from "node:assert/strict";
import test from "node:test";
import { canonicalJson } from "../src/cache.ts";
import {
  createMockProvider,
  isProviderNotDispatched,
  SessionRoutePins,
} from "../src/provider.ts";

const messages = [{ role: "user", content: "hi" }];

test("mock promo route must name a promo-shaped model", async () => {
  const mock = createMockProvider();
  // A null/absent model returned the paid-shaped default id at
  // $0 on the promo route: logging/training terms were never
  // the bargain for that id, and no badge covers it.
  for (const model of [null, undefined]) {
    await assert.rejects(
      mock.complete({
        sessionId: "s1", route: "r1", mode: "promo", model,
        maxCostUsdMicros: 0, messages,
      }),
      (err: unknown) => isProviderNotDispatched(err),
    );
  }
  const ok = await mock.complete({
    sessionId: "s1", route: "r1", mode: "promo", model: "a/b:free",
    maxCostUsdMicros: 0, messages,
  });
  assert.equal(ok.model, "a/b:free");
  assert.equal(ok.costUsdMicros, 0);
  // Paid with no named model still runs the mock default.
  const paid = await mock.complete({
    sessionId: "s1", route: "r1", mode: "paid", model: null,
    maxCostUsdMicros: 1000, messages,
  });
  assert.equal(paid.model, "mock/mock-1");
});

test("route pins refresh LRU order; active session survives eviction", () => {
  const pins = new SessionRoutePins(2);
  assert.equal(pins.pin("a", "r1"), "r1");
  assert.equal(pins.pin("b", "r2"), "r2");
  // Active session a re-pins (same route wins, unchanged).
  assert.equal(pins.pin("a", "rX"), "r1");
  // Capacity pressure evicts idle b, not active a: a must not
  // be free to re-pin a different route mid-session.
  assert.equal(pins.pin("c", "r3"), "r3");
  assert.equal(pins.pin("a", "rX"), "r1");
  assert.equal(pins.size, 2);
});

test("canonicalJson keeps -0 distinct from 0", () => {
  assert.equal(canonicalJson({ offset: -0 }), '{"offset":-0}');
  assert.notEqual(
    canonicalJson({ offset: -0 }),
    canonicalJson({ offset: 0 }),
  );
  assert.equal(canonicalJson([0, -0]), "[0,-0]");
});
