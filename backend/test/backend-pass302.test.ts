// PASS 302 selective hardening (nordicnode0012@gmail.com Space
// 52 files PASS 302 tar af4e297e vs 2b88fdb; Space publishes no
// read/download actions, so repo-native port of its
// config/provider/completions intent, not verbatim): a promo-
// shaped model never runs on the paid route (pool spend without
// badge/opt-in), invisible format characters are unsafe in
// echoed text (ADS parity), and a garbled pool provider list
// fails closed in src/pool.ts exactly as routes.ts refuses it.
// PASS255-299 not duplicated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCompletionRequest } from "../src/routes.ts";
import {
  createMockProvider,
  hasUnsafeControls,
  validateProviderResult,
} from "../src/provider.ts";

const MESSAGES = [{ role: "user", content: "hello" }];

test("paid mode naming a promo-shaped model is refused at parse", () => {
  for (const model of ["acme/model:free", "acme/promo/model"]) {
    assert.equal(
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
  // Promo mode naming the same models still parses (allowlist,
  // badge and opt-in gate it downstream), and paid naming a
  // normal model still parses.
  assert.ok(
    parseCompletionRequest({
      session_id: "s1",
      mode: "promo",
      promo_opt_in: true,
      model: "acme/model:free",
      messages: MESSAGES,
    }),
  );
  assert.ok(
    parseCompletionRequest({
      session_id: "s1",
      mode: "paid",
      max_cost_usd_micros: 10_000,
      model: "acme/model-1",
      messages: MESSAGES,
    }),
  );
});

test("mock refuses paid naming a promo-shaped model, agreeing with routes", async () => {
  const mock = createMockProvider();
  await assert.rejects(
    mock.complete({
      sessionId: "s1",
      route: "default",
      mode: "paid",
      model: "acme/model:free",
      messages: MESSAGES,
      maxCostUsdMicros: 10_000,
    }),
  );
  const ok = await mock.complete({
    sessionId: "s1",
    route: "default",
    mode: "paid",
    model: "acme/model-1",
    messages: MESSAGES,
    maxCostUsdMicros: 10_000,
  });
  assert.equal(ok.costUsdMicros, 0);
});

test("invisible format characters are unsafe in echoed text", () => {
  // Soft hyphen, zero-width space, LRM/RLM, word joiner, BOM:
  // invisible in a terminal/log, rejected in ad creative by the
  // ADS bidi parity work; provider text must agree.
  for (const ch of ["\u00ad", "\u200b", "\u200e", "\u200f", "\u2060", "\ufeff"]) {
    assert.equal(hasUnsafeControls(`done${ch}hidden`), true, JSON.stringify(ch));
    assert.equal(
      validateProviderResult({
        text: `done${ch}hidden`,
        model: "acme/model-1",
        provider: "acme-direct",
        costUsdMicros: 0,
        cachedTokens: 0,
        inputTokens: 10,
        outputTokens: 5,
      }),
      null,
      JSON.stringify(ch),
    );
  }
  // ZWJ/ZWNJ are legitimate in real scripts and stay allowed,
  // as do tab/newline.
  assert.equal(hasUnsafeControls("a\u200db\u200c\tc\nd"), false);
});
