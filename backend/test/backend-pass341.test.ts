// PASS 341 selective hardening (nordicnode0012@gmail.com Space59
// delta 59 tar f195b0bc vs 3c04164, ledger 5553238e D1 bounded +
// ads 2cb89d6c ops bounded; Space publishes no read/download
// actions, so repo-native landing, not verbatim). A hung D1
// previously hung the ledger_events insert (its retry never
// started) and every house-counters / receipt op on the
// impression/next paths forever.
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildReserveEvent,
  createD1LedgerEvents,
  insertEvent,
  LEDGER_DB_TIMEOUT_MS,
  resolveLedgerDbTimeoutMs,
} from "../src/ledger.ts";
import {
  createD1HouseCounters,
  createD1ReceiptRedemptions,
  HOUSE_COUNTERS_OP_TIMEOUT_MS,
} from "../src/ads/counters.mjs";

const EVENT = buildReserveEvent({
  requestId: "req-pass341",
  ceilingUsdMicros: 10_000,
  funding: "paid",
  day: "2026-12-23",
  model: "provider/model-1",
  ts: "2026-12-23T12:00:00.000Z",
});
assert.ok(EVENT);

function ledgerDb(run: () => Promise<unknown>) {
  let calls = 0;
  const db = {
    prepare: () => ({
      bind: () => ({
        run: () => {
          calls++;
          return run();
        },
      }),
    }),
  };
  return { db: db as unknown as D1Database, calls: () => calls };
}

test("pass341: hung ledger insert times out, not retried, late rejection swallowed", async () => {
  let rejectLate: ((err: Error) => void) | undefined;
  const { db, calls } = ledgerDb(
    () =>
      new Promise((_resolve, reject) => {
        rejectLate = reject;
      }),
  );
  const writer = createD1LedgerEvents(db, { opTimeoutMs: 15 });
  assert.equal(await writer.record(EVENT), false);
  // One attempt only: a timeout is not retried against a hung
  // binding (a late landing is idempotent INSERT OR IGNORE).
  assert.equal(calls(), 1);
  rejectLate?.(new Error("late d1 failure"));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(calls(), 1);
});

test("pass341: transient ledger failure still retries once and lands", async () => {
  let attempts = 0;
  const { db } = ledgerDb(() => {
    attempts++;
    return attempts === 1
      ? Promise.reject(new Error("d1 down"))
      : Promise.resolve({});
  });
  const writer = createD1LedgerEvents(db, { opTimeoutMs: 500 });
  assert.equal(await writer.record(EVENT), true);
  assert.equal(attempts, 2);
});

test("pass341: slow ledger insert inside the bound lands; junk event untouched", async () => {
  const { db, calls } = ledgerDb(
    () => new Promise((resolve) => setTimeout(() => resolve({}), 10)),
  );
  assert.equal(await insertEvent(db, EVENT, { opTimeoutMs: 500 }), true);
  assert.equal(calls(), 1);
  assert.equal(await insertEvent(db, { junk: true }), false);
  assert.equal(calls(), 1);
});

test("pass341: junk ledger bounds throw before the database is touched", async () => {
  assert.equal(resolveLedgerDbTimeoutMs(undefined), LEDGER_DB_TIMEOUT_MS);
  assert.equal(resolveLedgerDbTimeoutMs(1), 1);
  const { db, calls } = ledgerDb(async () => ({}));
  for (const bad of [0, -1, 1.5, LEDGER_DB_TIMEOUT_MS + 1, "20", null, NaN]) {
    assert.throws(
      () => resolveLedgerDbTimeoutMs(bad),
      /ledger_bad_db_timeout/,
    );
    assert.throws(
      () => createD1LedgerEvents(db, { opTimeoutMs: bad as number }),
      /ledger_bad_db_timeout/,
    );
    await assert.rejects(
      insertEvent(db, EVENT, { opTimeoutMs: bad as number }),
      /ledger_bad_db_timeout/,
    );
  }
  assert.equal(calls(), 0);
});

// D1 stand-in whose every op hangs (or resolves after delayMs).
function adsDb(delayMs: number | null) {
  const op = (value: unknown) =>
    delayMs === null
      ? new Promise(() => undefined)
      : new Promise((resolve) => setTimeout(() => resolve(value), delayMs));
  const stmt = {
    bind: () => stmt,
    run: () => op({ meta: { changes: 1 } }),
    first: () => op({ served: 1, viewable: 2, clicked: 0 }),
    all: () => op({ results: [] }),
  };
  return {
    prepare: () => stmt,
    batch: () =>
      op([{ meta: { changes: 1 } }, { results: [{ served: 1, viewable: 2, clicked: 0 }] }]),
  } as unknown as D1Database;
}

const BUCKET = { installDayHash: "bucket-a", localDate: "2026-12-23" };
const IMPRESSION = {
  type: "viewable",
  impressionId: "imp-pass341",
  creativeId: "waitlist",
  localDate: "2026-12-23",
  installDayHash: "bucket-a",
  focusedContinuousMs: 1000,
};

test("pass341: hung house counters ops time out fail-closed", async () => {
  const counters = createD1HouseCounters(adsDb(null), { opTimeoutMs: 15 });
  await assert.rejects(
    counters.recordEvent(IMPRESSION, { now: 1 }),
    /house_counters_op_timed_out/,
  );
  await assert.rejects(counters.counters(BUCKET), /house_counters_op_timed_out/);
  await assert.rejects(
    counters.creativeStats({ localDate: "2026-12-23" }),
    /house_counters_op_timed_out/,
  );
  await assert.rejects(
    counters.servableCreatives(),
    /house_counters_op_timed_out/,
  );
  // Cap input and schema readiness keep their fail-closed shapes:
  // blocked at the cap / not ready, never unlimited or guessed.
  assert.equal(await counters.viewableTodayHouseTotal(BUCKET), 6);
  assert.deepEqual(await counters.schemaInfo(), {
    schemaVersion: null,
    houseDailyViewableCap: null,
    multiIsolateReady: false,
  });
});

test("pass341: hung receipt redemption times out; slow ops inside bound land", async () => {
  const receipts = createD1ReceiptRedemptions(adsDb(null), { opTimeoutMs: 15 });
  await assert.rejects(
    receipts.recordRedemption({
      impressionId: "imp-pass341",
      event: "viewable",
      creativeId: "waitlist",
      bucketHash: "bucket-a",
      localDate: "2026-12-23",
      issuedAt: 1000,
      expiresAt: 1150,
      redeemedAt: 1100,
    }),
    /house_counters_op_timed_out/,
  );
  await assert.rejects(
    receipts.counters({ bucketHash: "bucket-a", localDate: "2026-12-23" }),
    /house_counters_op_timed_out/,
  );

  const counters = createD1HouseCounters(adsDb(10), { opTimeoutMs: 500 });
  const result = await counters.recordEvent(IMPRESSION, { now: 1 });
  assert.equal(result.status, 202);
  assert.equal(result.counted, true);
  assert.deepEqual(await counters.counters(BUCKET), {
    served: 1,
    viewable: 2,
    clicked: 0,
  });
});

test("pass341: junk house counters bounds throw at wiring", () => {
  for (const bad of [0, -1, 1.5, HOUSE_COUNTERS_OP_TIMEOUT_MS + 1, "20", null, NaN]) {
    assert.throws(
      () => createD1HouseCounters(adsDb(0), { opTimeoutMs: bad as number }),
      /house counters config invalid: opTimeoutMs/,
    );
    assert.throws(
      () => createD1ReceiptRedemptions(adsDb(0), { opTimeoutMs: bad as number }),
      /house counters config invalid: opTimeoutMs/,
    );
  }
  // The ceiling itself and 1 are accepted (lower-only).
  createD1HouseCounters(adsDb(0), { opTimeoutMs: HOUSE_COUNTERS_OP_TIMEOUT_MS });
  createD1HouseCounters(adsDb(0), { opTimeoutMs: 1 });
});
