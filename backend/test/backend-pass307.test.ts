// PASS 307 selective hardening (nordicnode0012@gmail.com Space
// 54 files PASS 307 tar da729e42 vs de2c0f5; Space publishes no
// read/download actions, so repo-native port of its
// config/provider/completions intent, not verbatim):
// promo-shaped is a segment match ("vendor/promotional-1" is a
// paid model, never a $0 allowlist entry), invisible tag/format
// characters are unsafe echoed text, and the pool budget itself
// can never be overspent by over-settle or junk state/clocks.
// PASS255-302 not duplicated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCompletionRequest } from "../src/routes.ts";
import {
  hasUnsafeControls,
  isPromoModel,
  isPromoShapedModel,
  parsePromoConfig,
  PROMO_BADGE,
  validateProviderResult,
} from "../src/provider.ts";
import {
  PoolBudget,
  type PoolBudgetState,
} from "../src/budget/pool-budget.ts";

const TODAY = "2026-12-23";
const MESSAGES = [{ role: "user", content: "hello" }];

test("promotional/promote ids are paid models, not promo-shaped", () => {
  for (const model of ["vendor/promotional-1", "vendor/promote", "vendor/xpromo"]) {
    assert.equal(isPromoShapedModel(model), false, model);
    // Never enters the $0 allowlist by config typo...
    assert.deepEqual(parsePromoConfig(model).models, [], model);
    assert.equal(
      isPromoModel({ models: [model], badge: PROMO_BADGE }, model),
      false,
      model,
    );
    // ...and is not refused on the paid route either.
    assert.notEqual(
      parseCompletionRequest({
        session_id: "s1",
        mode: "paid",
        max_cost_usd_micros: 10_000,
        model,
        messages: MESSAGES,
      }),
      null,
      model,
    );
  }
  for (const model of ["acme/model:free", "acme/promo/model", "x/promo-y", "x/promo"]) {
    assert.equal(isPromoShapedModel(model), true, model);
    assert.deepEqual(parsePromoConfig(model).models, [model], model);
  }
});

test("invisible tag/format characters are unsafe echoed text", () => {
  const hidden = [
    "hi\u{E0041}there", // Unicode tag (invisible instruction carrier)
    "hi\u{E0001}there", // language tag
    "hi\u034fthere", // combining grapheme joiner
    "hi\u180ethere", // Mongolian vowel separator
    "hi\u2061there", // invisible function application
    "hi\u206athere", // deprecated format control
    "hi\ufff9there", // interlinear annotation anchor
  ];
  for (const text of hidden) {
    assert.equal(hasUnsafeControls(text), true, JSON.stringify(text));
    assert.equal(
      validateProviderResult({
        text,
        model: "acme/model",
        provider: "acme",
        costUsdMicros: 10,
        cachedTokens: 0,
        inputTokens: 10,
        outputTokens: 10,
      }),
      null,
      JSON.stringify(text),
    );
  }
  // ZWJ/ZWNJ stay allowed for real scripts.
  assert.equal(hasUnsafeControls("a\u200db\u200cc"), false);
});

test("settle clamps to the reservation; spent never exceeds the pool", () => {
  const budget = new PoolBudget(TODAY, 50_000);
  budget.reserve({ reservationId: "a", tier: "free", maxCostUsdMicros: 10_000 });
  budget.settle("a", 999_999);
  assert.equal(budget.spentUsdMicros, 10_000);
  // Junk actuals charge the full hold, never $0 and never more.
  budget.reserve({ reservationId: "b", tier: "free", maxCostUsdMicros: 5_000 });
  budget.settle("b", Number.NaN);
  assert.equal(budget.spentUsdMicros, 15_000);
});

test("junk pool/state figures fail closed, never manufacture headroom", () => {
  const infinite = new PoolBudget(TODAY, Number.POSITIVE_INFINITY);
  assert.equal(
    infinite.reserve({ reservationId: "x", tier: "free", maxCostUsdMicros: 1 })
      .allowed,
    false,
  );
  const junkStates: PoolBudgetState[] = [
    { day: TODAY, poolUsdMicros: 50_000, spentUsdMicros: Number.NaN, reservations: {} },
    {
      day: TODAY,
      poolUsdMicros: 50_000,
      spentUsdMicros: 0,
      reservations: { a: -40_000 },
    },
    {
      day: TODAY,
      poolUsdMicros: 50_000,
      spentUsdMicros: 0,
      reservations: { a: Number.POSITIVE_INFINITY },
    },
  ];
  for (const state of junkStates) {
    const budget = PoolBudget.fromState(state);
    assert.equal(
      budget.reserve({ reservationId: "b", tier: "free", maxCostUsdMicros: 1 })
        .allowed,
      false,
    );
    assert.ok(budget.spentUsdMicros <= 50_000);
  }
  // Sane persisted state still restores and admits within the pool.
  const restored = PoolBudget.fromState({
    day: TODAY,
    poolUsdMicros: 50_000,
    spentUsdMicros: 10_000,
    reservations: { a: 10_000 },
    reservedAt: { a: 1_000, ghost: 1_000 },
  });
  assert.equal(restored.reservedUsdMicros, 10_000);
  assert.equal(
    restored.reserve({ reservationId: "b", tier: "free", maxCostUsdMicros: 30_000 })
      .allowed,
    true,
  );
  assert.equal(
    restored.reserve({ reservationId: "c", tier: "free", maxCostUsdMicros: 1 })
      .allowed,
    false,
  );
});

test("junk expiry clock/TTL expires nothing; junk max cost refuses", () => {
  const budget = new PoolBudget(TODAY, 50_000);
  budget.reserve({
    reservationId: "a",
    tier: "free",
    maxCostUsdMicros: 10_000,
    nowMs: 1_000,
  });
  assert.equal(budget.expireStale(2_000, Number.NaN), 0);
  assert.equal(budget.expireStale(Number.NaN, 600_000), 0);
  assert.equal(budget.expireStale(2_000, 0), 0);
  assert.equal(budget.spentUsdMicros, 0);
  assert.equal(budget.reservedUsdMicros, 10_000);
  assert.equal(
    budget.reserve({
      reservationId: "b",
      tier: "free",
      maxCostUsdMicros: Number.NaN,
    }).allowed,
    false,
  );
});
