// Backend PASS 368 selective (nordicnode0012@gmail.com Space
// delta 67 tar 4e32b42e vs 6b7d94d, crosscheck 78cf07fa
// ads/telemetry bounded; repo-native port, not verbatim — the
// Space has no read/download actions).
//
// Remaining unbounded ads D1 surfaces after PASS 326/335/341:
// shared-abuse check/prune, retention dry-run COUNTs, and the
// shared-store backend calls behind next/impression/usage.
// Each now races a lower-only 2s bound and a timeout maps to
// the existing fail-closed contract. Serving disabled, pool
// $0 fail-closed, revenue zero.
import test from "node:test";
import assert from "node:assert/strict";

import {
  createSharedAdsAbuseGuard,
  SHARED_ABUSE_DB_TIMEOUT_MS,
} from "../src/ads/shared-abuse.mjs";
import {
  dryRunRetentionCounts,
  RETENTION_DB_TIMEOUT_MS,
} from "../src/ads/retention.mjs";
import {
  createSharedAdsHandlers,
  createSharedHouseStore,
  SHARED_STORE_OP_TIMEOUT_MS,
} from "../src/ads/shared-store.mjs";

const hang = () => new Promise(() => {});
const hungDb = {
  prepare: () => ({
    bind: () => ({ first: hang, run: hang, all: hang }),
  }),
};
const NOW = 1_800_000_000_000;
const BUCKET = {
  installDayHash: "a".repeat(64),
  localDate: "2026-12-23",
};

test("PASS368 ceilings are 2000ms", () => {
  assert.equal(SHARED_ABUSE_DB_TIMEOUT_MS, 2_000);
  assert.equal(RETENTION_DB_TIMEOUT_MS, 2_000);
  assert.equal(SHARED_STORE_OP_TIMEOUT_MS, 2_000);
});

test("shared-abuse hung D1: check suppresses, prune null", async () => {
  const guard = createSharedAdsAbuseGuard(
    { db: hungDb, dbTimeoutMs: 20 });
  const verdict = await guard.check(
    { bucketKey: "bucket-1", nowMs: NOW, type: "next" });
  assert.equal(verdict.allowed, false);
  assert.equal(verdict.reason, "abuse_unavailable");
  assert.equal(await guard.prune(NOW), null);
});

test("shared-abuse junk dbTimeoutMs throws at wiring", () => {
  for (const dbTimeoutMs of [0, -1, 2_001, 1.5, "20", null])
    assert.throws(
      () => createSharedAdsAbuseGuard({ db: hungDb, dbTimeoutMs }),
      TypeError);
});

test("shared-abuse late rejection is swallowed", async () => {
  let reject;
  const db = {
    prepare: () => ({
      bind: () => ({
        run: () => new Promise((_, r) => { reject = r; }),
        first: hang,
        all: hang,
      }),
    }),
  };
  const guard = createSharedAdsAbuseGuard({ db, dbTimeoutMs: 20 });
  const verdict = await guard.check(
    { bucketKey: "bucket-1", nowMs: NOW, type: "next" });
  assert.equal(verdict.reason, "abuse_unavailable");
  reject(new Error("late"));
  await new Promise((r) => globalThis.setTimeout(r, 30));
});

test("retention hung D1 fails closed, no partial counts", async () => {
  const r = await dryRunRetentionCounts(
    { db: hungDb, nowMs: NOW, dbTimeoutMs: 20 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "retention_unavailable");
  assert.equal(r.counts, null);
  assert.equal(r.executable, false);
});

test("retention junk dbTimeoutMs fails closed, db untouched", async () => {
  let touched = false;
  const db = { prepare: () => { touched = true; throw new Error("x"); } };
  for (const dbTimeoutMs of [0, 2_001, 1.5, "20", null]) {
    const r = await dryRunRetentionCounts(
      { db, nowMs: NOW, dbTimeoutMs });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "retention_unavailable");
    assert.equal(r.counts, null);
  }
  assert.equal(touched, false);
});

function hungCounters() {
  return {
    recordEvent: hang,
    counters: hang,
    viewableTodayHouseTotal: hang,
    viewableByCreative: hang,
  };
}

test("shared-store hung backend fails closed on every surface", async () => {
  const store = createSharedHouseStore(
    { counters: hungCounters(), opTimeoutMs: 20 });
  assert.equal(await store.viewableTodayHouseTotal(BUCKET), 6);
  assert.equal(await store.counters(BUCKET), null);
  const perAd = await store.viewableByCreative(BUCKET);
  assert.ok(Object.values(perAd).every((v) => v === 3));
  const recorded = await store.recordEvent({}, {});
  assert.equal(recorded.status, 503);
  assert.equal(recorded.counted, false);
  assert.deepEqual(recorded.errors, ["shared_store_unavailable"]);

  const handlers = createSharedAdsHandlers(
    { store, enabled: true, killSwitch: false, nowMs: NOW });
  const next = await handlers.next({
    plan: "free", turnCount: 10, ...BUCKET,
  });
  assert.equal(next.body.ad, null);
  const usage = await handlers.usage({
    plan: "free", turnCount: 10, ...BUCKET,
  });
  assert.equal(usage.status, 200);
});

test("shared-store junk opTimeoutMs throws at wiring", () => {
  for (const opTimeoutMs of [0, -1, 2_001, 1.5, "20", null])
    assert.throws(
      () => createSharedHouseStore(
        { counters: hungCounters(), opTimeoutMs }),
      TypeError);
});
