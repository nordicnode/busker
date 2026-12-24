// PASS 316 selective core hardening (nordicnode0012@gmail.com
// Space59 vs main 4e3d83f; Space publishes no read/download
// actions, so repo-native landing, not verbatim).
import assert from "node:assert/strict";
import test from "node:test";
import {
  createMockProvider,
  isPromoShapedModel,
  parsePromoConfig,
} from "../src/provider.ts";
import { SessionTracker } from "../src/session.ts";

const messages = [{ role: "user", content: "hi" }];

test("leading promo segment is promo-shaped", async () => {
  for (const model of ["promo/model-x", "promo-x", "promo"]) {
    assert.equal(isPromoShapedModel(model), true, model);
  }
  // Segment boundary still: substrings are ordinary paid models.
  for (const model of ["promotional/model", "vendor/promotional-1"]) {
    assert.equal(isPromoShapedModel(model), false, model);
  }
  // It can now be allowlisted for the $0 route instead of only
  // ever running on the paid route with no badge/opt-in.
  assert.deepEqual(parsePromoConfig("promo/model-x").models, [
    "promo/model-x",
  ]);
  const mock = createMockProvider();
  await assert.rejects(
    mock.complete({
      sessionId: "s1", route: "r1", mode: "paid",
      model: "promo/model-x", maxCostUsdMicros: 100, messages,
    }),
  );
  const ok = await mock.complete({
    sessionId: "s1", route: "r1", mode: "promo",
    model: "promo/model-x", maxCostUsdMicros: 0, messages,
  });
  assert.equal(ok.model, "promo/model-x");
  assert.equal(ok.costUsdMicros, 0);
});

test("promo-shaped mock default never returns on paid route", async () => {
  const mock = createMockProvider("acme/promo-x");
  const ok = await mock.complete({
    sessionId: "s1", route: "r1", mode: "paid", model: null,
    maxCostUsdMicros: 100, messages,
  });
  assert.equal(isPromoShapedModel(ok.model), false);
  assert.equal(ok.model, "mock/mock-1");
});

test("recording a turn refreshes session LRU order", () => {
  const t = new SessionTracker(2);
  t.pin({ session_id: "a", route: "r", now: 1000 });
  t.pin({ session_id: "b", route: "r", now: 1000 });
  const rec = t.recordTurn({
    session_id: "a", turn: 1, input_tokens: 10,
    cached_tokens: 5, now: 1001,
  });
  assert.equal(rec.ok, true);
  // Capacity pressure evicts idle b, not active a.
  t.pin({ session_id: "c", route: "r", now: 1002 });
  assert.notEqual(t.statsFor("a", undefined, 1003), null);
  assert.equal(t.statsFor("a", undefined, 1003)?.turns, 1);
  assert.equal(t.statsFor("b", undefined, 1003), null);
});
