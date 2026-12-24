// PASS 335 selective hardening (nordicnode0012@gmail.com Space59
// PASS 335 tar 6fee4fad vs a8c52b9, telemetry ca7484f4 D1 bounded;
// completions heartbeat bound 087f2f2a already landed via PR #197
// PASS 331, not duplicated. Space publishes no read/download
// actions, so repo-native landing, not verbatim). A hung analytics
// D1 upsert previously wedged the queue consumer: the message was
// neither acked nor retried and the rest of the batch stuck.
import assert from "node:assert/strict";
import test from "node:test";
import {
  ANALYTICS_DB_TIMEOUT_MS,
  consumeAnalyticsBatch,
  resolveAnalyticsDbTimeoutMs,
  type AnalyticsMessage,
} from "../src/analytics.ts";
import type { NightlyDb } from "../src/nightly.ts";

const TODAY = "2026-12-23";

function message(body: unknown, outcomes: string[]): AnalyticsMessage {
  return {
    body,
    ack: () => outcomes.push("ack"),
    retry: () => outcomes.push("retry"),
  };
}

function dbWithRun(run: () => Promise<unknown>): NightlyDb {
  return {
    prepare: () => ({
      bind: () => ({ run, first: async () => null, all: async () => ({ results: [] }) }),
    }),
  } as unknown as NightlyDb;
}

test("pass335: hung analytics upsert retries and the batch moves on", async () => {
  let calls = 0;
  const db = dbWithRun(() => {
    calls++;
    // First upsert hangs forever; second lands.
    return calls === 1 ? new Promise(() => undefined) : Promise.resolve({});
  });
  const outcomes: string[] = [];
  const result = await consumeAnalyticsBatch(
    [message({ event: "signup" }, outcomes), message({ event: "signup" }, outcomes)],
    db,
    TODAY,
    { dbTimeoutMs: 20 },
  );
  assert.deepEqual(result, { accepted: 1, dropped: 0, retried: 1 });
  assert.deepEqual(outcomes, ["retry", "ack"]);
});

test("pass335: late landing ignored, late rejection swallowed", async () => {
  let rejectLate: ((err: Error) => void) | undefined;
  const db = dbWithRun(
    () =>
      new Promise((_resolve, reject) => {
        rejectLate = reject;
      }),
  );
  const outcomes: string[] = [];
  const result = await consumeAnalyticsBatch(
    [message({ event: "signup" }, outcomes)],
    db,
    TODAY,
    { dbTimeoutMs: 10 },
  );
  assert.deepEqual(result, { accepted: 0, dropped: 0, retried: 1 });
  assert.deepEqual(outcomes, ["retry"]);
  // The upsert rejecting after its timeout must not surface as an
  // unhandled rejection or a second outcome for the message.
  rejectLate?.(new Error("late d1 failure"));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(outcomes, ["retry"]);
});

test("pass335: slow upsert inside the bound is accepted", async () => {
  const db = dbWithRun(
    () => new Promise((resolve) => setTimeout(() => resolve({}), 10)),
  );
  const outcomes: string[] = [];
  const result = await consumeAnalyticsBatch(
    [message({ event: "signup" }, outcomes)],
    db,
    TODAY,
    { dbTimeoutMs: 500 },
  );
  assert.deepEqual(result, { accepted: 1, dropped: 0, retried: 0 });
  assert.deepEqual(outcomes, ["ack"]);
});

test("pass335: junk db timeout bounds are not accepted", async () => {
  assert.equal(resolveAnalyticsDbTimeoutMs(undefined), ANALYTICS_DB_TIMEOUT_MS);
  assert.equal(resolveAnalyticsDbTimeoutMs(1), 1);
  assert.equal(
    resolveAnalyticsDbTimeoutMs(ANALYTICS_DB_TIMEOUT_MS),
    ANALYTICS_DB_TIMEOUT_MS,
  );
  for (const bad of [0, -1, 1.5, ANALYTICS_DB_TIMEOUT_MS + 1, "20", null, NaN]) {
    assert.throws(
      () => resolveAnalyticsDbTimeoutMs(bad),
      /analytics_bad_db_timeout/,
    );
  }
  // A junk bound refuses the whole batch before any message is
  // acked or retried, rather than running unbounded.
  const outcomes: string[] = [];
  await assert.rejects(
    consumeAnalyticsBatch(
      [message({ event: "signup" }, outcomes)],
      dbWithRun(async () => ({})),
      TODAY,
      { dbTimeoutMs: ANALYTICS_DB_TIMEOUT_MS + 1 },
    ),
    /analytics_bad_db_timeout/,
  );
  assert.deepEqual(outcomes, []);
});
