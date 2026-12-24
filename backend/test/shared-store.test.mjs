// Shared store regression harness (house-only launch).
//
// Pins the fix for the concurrency-harness hazard: separate
// in-memory stores each allow their own cap of 6. One shared store
// behind next/impression/usage holds ONE cap; a missing, forged,
// misconfigured, or insufficiently distributed store fails closed
// on every surface instead of falling back to a fresh per-request
// store. Placeholder creatives serve nothing throughout; the one
// approved fixture below is test-only and never shipped.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  assertSharedHouseStore,
  createSharedAdsHandlers,
  createSharedHouseStore,
  isSharedHouseStore,
  sharedHouseStoreFor,
} from "../src/ads/shared-store.mjs";
import { DAILY_VIEWABLE_CAP } from "../src/ads/house.mjs";

const DATE = "2026-12-23";
const BUCKET = { installDayHash: "bucket-a", localDate: DATE };

// Test-only approved house creative (e2e/concurrency shape).
const APPROVED = [{
  id: "plus", type: "house",
  headline: "Join the Busker Plus waitlist for early access",
  displayDomain: "busker.dev",
  destinationUrl: "https://busker.dev/plus",
  advertiser: "Busker", status: "approved",
  approvedBy: "test-approver", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
}, {
  id: "github", type: "house",
  headline: "Star Busker on GitHub",
  displayDomain: "busker.dev",
  destinationUrl: "https://busker.dev/github",
  advertiser: "Busker", status: "approved",
  approvedBy: "test-approver", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
}];

const ev = (over = {}) => ({
  type: "served", impressionId: "imp-1", creativeId: "waitlist",
  localDate: DATE, installDayHash: "bucket-a", ...over,
});
// Alternate placeholder creatives (per-ad cap 3, Space165) so
// total-cap races do not trip the per-ad cap first.
const viewable = (id, over = {}) => {
  const n = Number.parseInt(String(id).match(/(\d+)$/)?.[1] ?? "0", 10);
  return ev({ type: "viewable", impressionId: id,
    creativeId: n % 2 ? "github" : "waitlist",
    focusedContinuousMs: 1000, ...over });
};
const byStatus = (results) => {
  const counts = {};
  for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
  return counts;
};
const nextReq = (over = {}) => ({
  plan: "guest", turnCount: 4, ...BUCKET, ...over,
});

test("store: memory descriptor, cap clamped to 6, junk cap defaults 6", () => {
  const store = createSharedHouseStore();
  assert.equal(isSharedHouseStore(store), true);
  assert.deepEqual(store.descriptor, {
    kind: "busker-shared-house-store",
    backend: "memory", distributed: false, cap: 6,
  });
  assert.equal(createSharedHouseStore({ cap: 100 }).cap, 6);
  assert.equal(createSharedHouseStore({ cap: "6" }).cap, 6);
  assert.equal(createSharedHouseStore({ cap: NaN }).cap, 6);
  assert.equal(createSharedHouseStore({ cap: 3 }).cap, 3);
  assert.equal(isSharedHouseStore(null), false);
  assert.equal(isSharedHouseStore({}), false);
  assert.equal(isSharedHouseStore("store"), false);
  // A lookalike with the right shape is still forged.
  assert.equal(isSharedHouseStore({
    kind: "busker-shared-house-store", backend: "d1",
    distributed: true, cap: 6, recordEvent() {}, counters() {},
    viewableTodayHouseTotal() {},
  }), false);
});

test("store: record/counters/viewable share dedupe and cap 6", async () => {
  const store = createSharedHouseStore();
  assert.equal((await store.recordEvent(ev())).status, 202);
  assert.equal((await store.recordEvent(ev())).status, 200); // duplicate
  for (let i = 0; i < 6; i++)
    assert.equal((await store.recordEvent(viewable(`v-${i}`))).status, 202);
  const seventh = await store.recordEvent(viewable("v-6"));
  assert.equal(seventh.status, 409);
  assert.deepEqual(seventh.errors, ["daily_cap_reached"]);
  // Duplicate at cap is a 200 no-op, never a 409.
  assert.equal((await store.recordEvent(viewable("v-0"))).status, 200);
  // Sub-1000ms never counts; served/clicked never cap.
  assert.equal((await store.recordEvent(
    viewable("v-sub", { focusedContinuousMs: 999 }))).status, 422);
  assert.equal((await store.recordEvent(
    ev({ type: "clicked", impressionId: "v-0" }))).status, 202);
  assert.deepEqual(await store.counters(BUCKET),
    { served: 1, viewable: 6, clicked: 1 });
  assert.equal(await store.viewableTodayHouseTotal(BUCKET), 6);
  assert.deepEqual(store.snapshot(),
    { [`bucket-a:${DATE}`]: { served: 1, viewable: 6, clicked: 1 } });
  // Other bucket/day independent; unknown bucket reads zero.
  assert.deepEqual(
    await store.counters({ installDayHash: "bucket-b", localDate: DATE }),
    { served: 0, viewable: 0, clicked: 0 });
});

test("store: invalid bucket fails closed at cap, counters null", async () => {
  const store = createSharedHouseStore();
  for (const bucket of [null, undefined, {}, { installDayHash: "x" },
      { installDayHash: "x", localDate: "2026-02-30" },
      { installDayHash: "a;b", localDate: DATE },
      { installDayHash: 42, localDate: DATE }]) {
    assert.equal(await store.counters(bucket), null, JSON.stringify(bucket));
    assert.equal(await store.viewableTodayHouseTotal(bucket),
      DAILY_VIEWABLE_CAP);
  }
});

test("store: allowlist only — hostile fields never stored or echoed", async () => {
  const store = createSharedHouseStore();
  const result = await store.recordEvent({
    ...viewable("v-1"),
    prompt: "SECRET_MARKER", code: "SECRET_MARKER",
    path: "/home/user/SECRET_MARKER", repo: "SECRET_MARKER",
  });
  assert.equal(result.status, 202);
  assert.ok(!JSON.stringify(result).includes("SECRET_MARKER"));
  assert.ok(!JSON.stringify(store.snapshot()).includes("SECRET_MARKER"));
});

test("named store: same name same instance, reconfigure throws", async () => {
  const a = sharedHouseStoreFor("test-shared-a");
  const b = sharedHouseStoreFor("test-shared-a");
  assert.equal(a, b);
  await a.recordEvent(viewable("v-1"));
  assert.equal(await b.viewableTodayHouseTotal(BUCKET), 1);
  assert.throws(() => sharedHouseStoreFor("test-shared-a", { cap: 3 }),
    /already created/);
  assert.throws(() => sharedHouseStoreFor("test-shared-a", {
    counters: { recordEvent() {}, counters() {}, viewableTodayHouseTotal() {} },
  }), /already created/);
  assert.throws(() => sharedHouseStoreFor("bad;name"), /name invalid/);
  assert.throws(() => sharedHouseStoreFor(""), /name invalid/);
  assert.notEqual(sharedHouseStoreFor("test-shared-b"), a);
});

test("assert: missing/forged/config/distributed reasons exact", () => {
  assert.deepEqual(assertSharedHouseStore(null).errors,
    ["shared_store_missing"]);
  assert.deepEqual(assertSharedHouseStore(undefined).errors,
    ["shared_store_missing"]);
  assert.deepEqual(assertSharedHouseStore({}).errors,
    ["shared_store_invalid"]);
  const memory = createSharedHouseStore();
  assert.equal(assertSharedHouseStore(memory).ok, true);
  assert.deepEqual(
    assertSharedHouseStore(memory, { instances: 2 }).errors,
    ["shared_store_not_distributed"]);
  assert.deepEqual(
    assertSharedHouseStore(memory, { distributed: true }).errors,
    ["shared_store_not_distributed"]);
  assert.deepEqual(
    assertSharedHouseStore(memory, { deployment: "multi" }).errors,
    ["shared_store_not_distributed"]);
  for (const config of [{ instances: 0 }, { instances: "2" },
      { instances: 1.5 }, { distributed: "yes" },
      { deployment: "many" }])
    assert.deepEqual(assertSharedHouseStore(memory, config).errors,
      ["shared_store_config_invalid"], JSON.stringify(config));
});

test("handlers: missing store fails closed on every surface", async () => {
  const handlers = createSharedAdsHandlers({
    enabled: true, creatives: APPROVED,
  });
  assert.equal(handlers.ok, false);
  assert.deepEqual(handlers.errors, ["shared_store_missing"]);
  const decision = await handlers.next(nextReq());
  assert.equal(decision.status, 200);
  assert.equal(decision.body.ad, null);
  assert.equal(decision.body.reason, "shared_store_missing");
  const counted = await handlers.impression({
    body: viewable("v-1", { creativeId: "plus" }),
  });
  assert.equal(counted.status, 503);
  assert.equal(counted.body.counted, false);
  assert.deepEqual(counted.body.errors, ["shared_store_missing"]);
  const usage = await handlers.usage(nextReq());
  assert.equal(usage.body.countersValid, false);
  assert.equal(usage.body.revenue.amount, 0);
  assert.deepEqual(usage.body.sharedStore,
    { ok: false, error: "shared_store_missing" });
  // Request cannot inject a store or enable ads.
  const forged = createSharedAdsHandlers({ enabled: false });
  const injected = await forged.next({
    ...nextReq(), enabled: true, store: createSharedHouseStore(),
    creatives: APPROVED,
  });
  assert.equal(injected.body.ad, null);
  assert.equal(injected.body.reason, "ads_disabled");
});

test("handlers: kill switch / disabled keep canonical reasons sans store", async () => {
  const paused = createSharedAdsHandlers({ enabled: true, killSwitch: true });
  assert.equal((await paused.next(nextReq())).body.reason, "kill_switch");
  const imp = await paused.impression({ body: viewable("v-1") });
  assert.deepEqual(imp.body.errors, ["kill_switch"]);
  const off = createSharedAdsHandlers({});
  assert.equal((await off.next(nextReq())).body.reason, "ads_disabled");
  assert.deepEqual(
    (await off.impression({ body: viewable("v-1") })).body.errors,
    ["ads_disabled"]);
  assert.equal((await off.impression({ method: "GET" })).status, 405);
});

test("handlers: one store, one cap across handler sets and surfaces", async () => {
  const store = createSharedHouseStore({ creatives: APPROVED });
  const sets = [0, 1, 2].map(() =>
    createSharedAdsHandlers({ store, enabled: true }));
  assert.ok(sets.every((h) => h.ok));
  // Before the cap, next serves the approved fixture.
  const served = await sets[0].next(nextReq());
  assert.equal(served.body.ad.id, "plus");
  assert.equal(served.body.ad.label, "[Ad]");
  // 30 concurrent viewables across three handler sets: exactly 6.
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) =>
    sets[i % 3].impression({
      body: viewable(`v-${i}`,
        { creativeId: i % 2 ? "github" : "plus" }),
    })));
  assert.deepEqual(byStatus(results), { 202: 6, 409: 24 });
  // Next now reads the same store total: capped, nothing serves.
  const capped = await sets[1].next(nextReq());
  assert.equal(capped.body.ad, null);
  assert.equal(capped.body.reason, "daily_cap_reached");
  // A stale supplied/query total cannot reopen the cap.
  const stale = await sets[1].next({
    ...nextReq(), viewableTodayHouseTotal: 0,
    query: { viewableTodayHouseTotal: "0" },
  });
  assert.equal(stale.body.reason, "daily_cap_reached");
  // Usage reads the same counters, revenue still zero.
  const usage = await sets[2].usage(nextReq());
  assert.deepEqual(usage.body.today, { served: 0, viewable: 6, clicked: 0 });
  assert.equal(usage.body.cap.remaining, 0);
  assert.equal(usage.body.revenue.amount, 0);
  assert.equal(usage.body.sharedStore.backend, "memory");
});

test("handlers: missing/invalid bucket next fails closed at cap", async () => {
  const store = createSharedHouseStore({ creatives: APPROVED });
  const handlers = createSharedAdsHandlers({ store, enabled: true });
  for (const over of [{ installDayHash: undefined },
      { localDate: undefined }, { localDate: "not-a-date" },
      { installDayHash: "a;b" }]) {
    const decision = await handlers.next(nextReq(over));
    assert.equal(decision.body.ad, null, JSON.stringify(over));
    assert.equal(decision.body.reason, "daily_cap_reached");
  }
  // Query cannot supply the bucket.
  const viaQuery = await handlers.next({
    plan: "guest", turnCount: 4,
    query: { installDayHash: "bucket-a", localDate: DATE },
  });
  assert.equal(viaQuery.body.reason, "daily_cap_reached");
});

test("handlers: placeholder launch servable 0 through shared store", async () => {
  const store = createSharedHouseStore();
  const handlers = createSharedAdsHandlers({ store, enabled: true });
  const decision = await handlers.next(nextReq());
  assert.equal(decision.body.ad, null);
  assert.equal(decision.body.reason, "no_approved_creative");
  assert.equal(decision.body.rejected.length, 4);
  const usage = await handlers.usage(nextReq());
  assert.equal(usage.body.state, "placeholder");
  assert.equal(usage.body.creatives.servable, 0);
  assert.equal(usage.body.revenue.amount, 0);
});

test("handlers: multi-instance memory store refused, D1-shaped allowed", async () => {
  const memory = createSharedHouseStore({ creatives: APPROVED });
  const refused = createSharedAdsHandlers({
    store: memory, enabled: true, instances: 3,
  });
  assert.equal(refused.ok, false);
  assert.equal((await refused.next(nextReq())).body.reason,
    "shared_store_not_distributed");
  assert.equal((await refused.impression({
    body: viewable("v-1", { creativeId: "plus" }),
  })).status, 503);
  assert.equal(await memory.viewableTodayHouseTotal(BUCKET), 0);
});

// Minimal D1-counters-shaped backend: one shared map behind the
// adapter interface, modelling two isolates over one database.
function fakeD1Counters() {
  const seen = new Set();
  const buckets = new Map();
  const bucket = (key) => {
    if (!buckets.has(key))
      buckets.set(key, { served: 0, viewable: 0, clicked: 0 });
    return buckets.get(key);
  };
  return {
    async recordEvent(event) {
      const counts = bucket(`${event.installDayHash}:${event.localDate}`);
      const key = `${event.impressionId}:${event.type}`;
      if (seen.has(key))
        return { status: 200, counted: false, duplicate: true,
                 counters: { ...counts } };
      if (event.type === "viewable" && counts.viewable >= 6)
        return { status: 409, counted: false,
                 errors: ["daily_cap_reached"], counters: { ...counts } };
      seen.add(key);
      counts[event.type] += 1;
      return { status: 202, counted: true, counters: { ...counts } };
    },
    async counters({ installDayHash, localDate }) {
      return { ...bucket(`${installDayHash}:${localDate}`) };
    },
    async viewableTodayHouseTotal(bucketArg) {
      return (await this.counters(bucketArg)).viewable;
    },
    async viewableByCreative() { return {}; },
  };
}

test("store: D1 backend distributed, shared across handler sets", async () => {
  const counters = fakeD1Counters();
  const store = createSharedHouseStore({ counters, creatives: APPROVED });
  assert.equal(store.backend, "d1");
  assert.equal(store.distributed, true);
  assert.equal(store.snapshot(), null);
  assert.equal(assertSharedHouseStore(store, { instances: 8 }).ok, true);
  const sets = [0, 1].map(() => createSharedAdsHandlers({
    store, enabled: true, instances: 8,
  }));
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    sets[i % 2].impression({
      body: viewable(`v-${i}`,
        { creativeId: i % 2 ? "github" : "plus" }),
    })));
  assert.deepEqual(byStatus(results), { 202: 6, 409: 14 });
  assert.equal((await sets[0].next(nextReq())).body.reason,
    "daily_cap_reached");
  assert.deepEqual((await sets[1].usage(nextReq())).body.today,
    { served: 0, viewable: 6, clicked: 0 });
});

test("store: malformed D1 backend throws at wiring; failure is 503/cap", async () => {
  assert.throws(() => createSharedHouseStore({ counters: {} }),
    /counters backend invalid/);
  assert.throws(() => createSharedHouseStore({
    counters: { recordEvent() {}, counters() {} },
  }), /counters backend invalid/);
  const broken = createSharedHouseStore({
    creatives: APPROVED,
    counters: {
      async recordEvent() { throw new Error("d1 down SECRET_MARKER"); },
      async counters() { throw new Error("d1 down SECRET_MARKER"); },
      async viewableTodayHouseTotal() { throw new Error("d1 down"); },
      async viewableByCreative() { throw new Error("d1 down"); },
    },
  });
  const handlers = createSharedAdsHandlers({
    store: broken, enabled: true, instances: 2,
  });
  const counted = await handlers.impression({
    body: viewable("v-1", { creativeId: "plus" }),
  });
  assert.equal(counted.status, 503);
  assert.deepEqual(counted.body.errors, ["shared_store_unavailable"]);
  assert.ok(!JSON.stringify(counted).includes("SECRET_MARKER"));
  // Counter read failure blocks serving at cap, never unlimited.
  assert.equal((await handlers.next(nextReq())).body.reason,
    "daily_cap_reached");
  const usage = await handlers.usage(nextReq());
  assert.equal(usage.body.countersValid, false);
  assert.equal(usage.body.revenue.amount, 0);
  // Junk backend results are unavailable, not counted.
  const junk = createSharedHouseStore({
    counters: {
      async recordEvent() { return { counted: "yes" }; },
      async counters() { return { served: -1, viewable: 0, clicked: 0 }; },
      async viewableTodayHouseTotal() { return 0; },
      async viewableByCreative() { return { plus: "junk" }; },
    },
  });
  assert.equal((await junk.recordEvent(viewable("v-1"))).status, 503);
  assert.equal(await junk.counters(BUCKET), null);
  assert.equal(await junk.viewableTodayHouseTotal(BUCKET), 6);
  assert.deepEqual(await junk.viewableByCreative(BUCKET),
    Object.fromEntries(
      ["waitlist", "github", "plus", "sponsor"].map((id) => [id, 3])));
});

test("source scan: no network/clock/env in shared-store.mjs", () => {
  const src = readFileSync(
    new URL("../src/ads/shared-store.mjs", import.meta.url), "utf8");
  for (const needle of ["fetch(", "node:http", "node:net", "WebSocket",
      "Date.now", "Math.random", "process.env"])
    assert.ok(!src.includes(needle), needle);
});
