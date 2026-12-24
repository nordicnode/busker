// PASS 299 selective hardening (nordicnode0012@gmail.com Space
// 52 files PASS 299 tar 362add16 vs e50a2a9, config 00b059d2 /
// provider 56de68d5 / completions 07dca0bc; Space publishes no
// read/download actions, so repo-native port of its
// config/provider/completions intent, not verbatim): the promo
// badge is part of the $0 allowlist itself, promo dep fields
// are single-read snapshots, the body stream is chunk-count
// capped, and lone surrogates are unsafe echoed text.
// PASS255-293 and
// PASS296 (infra key, fatal UTF-8, cost ceiling, duplicate
// reservation) not duplicated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleCompletions } from "../src/routes.ts";
import {
  createMockProvider,
  hasUnsafeControls,
  isPromoModel,
  parsePromoConfig,
  PROMO_BADGE,
  validateProviderResult,
} from "../src/provider.ts";

const TODAY = "2026-12-23";
const emptyPool = {
  day: TODAY,
  poolUsdMicros: 0,
  yesterdayRevenueUsdMicros: null,
  creditsAllottedUsdMicros: null,
  fixedInfraUsdMicros: null,
  providers: [] as string[],
};

function deps(overrides: Record<string, unknown> = {}) {
  return {
    loadKillSwitch: async () => ({
      paused: false,
      signupsEnabled: false,
      disabledRoutes: new Set<string>(),
    }),
    loadPool: async () => emptyPool,
    budget: {
      reserve: async () => ({ allowed: true, reservationId: "res1" }),
      settle: async () => {},
    },
    today: () => TODAY,
    newReservationId: () => "res1",
    ...overrides,
  } as never;
}

function post(body: unknown): Request {
  return new Request("http://x/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("promo allowlist requires the log/train + opt-in badge", () => {
  assert.equal(isPromoModel(parsePromoConfig("a/b:free"), "a/b:free"), true);
  for (const badge of [
    "",
    "free model",
    "provider may log/train on prompts",
    "opt-in only",
    `${PROMO_BADGE}\u001b[31m`,
    "log/train opt-in ".repeat(40),
    42,
    null,
  ]) {
    assert.equal(
      isPromoModel({ models: ["a/b:free"], badge } as never, "a/b:free"),
      false,
      JSON.stringify(badge),
    );
  }
});

test("flipping promo badge/models getters fail closed, never throw", async () => {
  let badgeReads = 0;
  const promo = {
    models: ["a/b:free"],
    get badge() {
      badgeReads += 1;
      return badgeReads === 1 ? PROMO_BADGE : 42;
    },
  };
  const res = await handleCompletions(
    post({
      session_id: "s1",
      mode: "promo",
      promo_opt_in: true,
      agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
    }),
    deps({ provider: createMockProvider(), promo }),
  );
  // Single-read: the validated badge is the badge used.
  assert.equal(res.status, 200);
  assert.equal(badgeReads, 1);

  let modelReads = 0;
  const promo2 = {
    get models() {
      modelReads += 1;
      return modelReads === 1 ? ["a/b:free"] : ["paid/model"];
    },
    badge: PROMO_BADGE,
  };
  const res2 = await handleCompletions(
    post({
      session_id: "s1",
      mode: "promo",
      promo_opt_in: true,
      agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
    }),
    deps({ provider: createMockProvider(), promo: promo2 }),
  );
  assert.equal(res2.status, 200);
  assert.equal(modelReads, 1);
});

test("body stream chunk count is capped, not just bytes", async () => {
  const json = JSON.stringify({
    session_id: "s1",
    mode: "byok",
    agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
  });
  const streamOf = (text: string, chunkBytes: number) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        const bytes = new TextEncoder().encode(text);
        for (let i = 0; i < bytes.length; i += chunkBytes) {
          controller.enqueue(bytes.slice(i, i + chunkBytes));
        }
        controller.close();
      },
    });
  const postStream = (body: ReadableStream<Uint8Array>) =>
    new Request("http://x/v1/agent/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      // Node fetch requires duplex for stream bodies.
      duplex: "half",
    } as RequestInit);
  // Ordinary chunking still works.
  const ok = await handleCompletions(postStream(streamOf(json, 7)), deps());
  assert.equal(ok.status, 200);
  // 70k 1-byte chunks of JSON whitespace stay far under the
  // 8 MiB byte cap; the chunk-count cap refuses them anyway.
  const padded = `${" ".repeat(70_000)}${json}`;
  const bad = await handleCompletions(
    postStream(streamOf(padded, 1)),
    deps(),
  );
  assert.equal(bad.status, 413);
});

test("lone surrogates are unsafe echoed text", () => {
  assert.equal(hasUnsafeControls("ok\ud800x"), true);
  assert.equal(hasUnsafeControls("ok\udc00x"), true);
  assert.equal(hasUnsafeControls("ok \u{1f600}"), false);
  const good = {
    text: "ok",
    model: "a/b",
    provider: "mock",
    costUsdMicros: 5,
    cachedTokens: 0,
    inputTokens: 2,
    outputTokens: 2,
  };
  assert.ok(validateProviderResult(good));
  assert.equal(
    validateProviderResult({ ...good, text: "ok\ud800x" }),
    null,
  );
});
