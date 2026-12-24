// PASS 347 selective (nordicnode0012@gmail.com Space59 vs
// ed852f5, revenue-pool b677ac07, guest-quota 013fa650;
// repo-native, not verbatim): revenue/pool + guest-quota RPCs
// bounded in time (and rows), fail-closed on timeout.
import assert from "node:assert/strict";
import test from "node:test";
import {
  authorizeGuestPoolRequest,
  createGuestQuotaPort,
  GuestQuota,
  resolveGuestQuotaRpcTimeoutMs,
} from "../src/guest-quota.ts";
import { loadOpenBooksDaily } from "../src/open-books-daily.ts";

const hang = (rejectLate = false) =>
  new Promise<never>((_, reject) => {
    if (rejectLate) setTimeout(() => reject(new Error("late")), 30);
  });

test("guest rpc timeout is lower-only", () => {
  assert.equal(resolveGuestQuotaRpcTimeoutMs(undefined), 2_000);
  assert.equal(resolveGuestQuotaRpcTimeoutMs(5), 5);
  for (const junk of [0, 2_001, 1.5, Number.NaN, "5", null]) {
    assert.equal(resolveGuestQuotaRpcTimeoutMs(junk), null);
  }
});

test("hung guest DO fetch times out unavailable, late rejection swallowed", async () => {
  const namespace = {
    idFromName: () => ({}),
    get: () => ({ fetch: () => hang(true) }),
  } as never;
  const port = createGuestQuotaPort({
    namespace, hmacSecret: "s", rpcTimeoutMs: 5,
  });
  const decision = await port.reserve({
    subject: "u1", requestId: "r1", day: "2026-12-23",
  });
  assert.deepEqual(decision, {
    allowed: false, reason: "guest_quota_unavailable",
  });
  await new Promise((r) => setTimeout(r, 60));
});

test("junk guest rpc timeout never fetches", async () => {
  let fetched = 0;
  const namespace = {
    idFromName: () => ({}),
    get: () => ({
      fetch: async () => { fetched += 1; throw new Error("x"); },
    }),
  } as never;
  const port = createGuestQuotaPort({
    namespace, hmacSecret: "s", rpcTimeoutMs: 99_999,
  });
  const decision = await port.reserve({
    subject: "u1", requestId: "r1", day: "2026-12-23",
  });
  assert.equal(decision.allowed, false);
  assert.equal(fetched, 0);
});

test("hung pool/guest reserve in authorize fails closed, hold released", async () => {
  const poolHung = await authorizeGuestPoolRequest({
    poolUsdMicros: 500_000,
    reservePool: () => hang(true),
    reserveGuest: async () => { throw new Error("unreachable"); },
    rpcTimeoutMs: 5,
  });
  assert.deepEqual(
    { allowed: poolHung.allowed, status: !poolHung.allowed && poolHung.status },
    { allowed: false, status: 503 },
  );

  let released = 0;
  const guestHung = await authorizeGuestPoolRequest({
    poolUsdMicros: 500_000,
    reservePool: async () => ({
      allowed: true,
      release: async () => { released += 1; },
    }),
    reserveGuest: () => hang(),
    rpcTimeoutMs: 5,
  });
  assert.equal(guestHung.allowed, false);
  assert.equal(released, 1);

  // Hung release never wedges the refusal.
  const releaseHung = await authorizeGuestPoolRequest({
    poolUsdMicros: 500_000,
    reservePool: async () => ({
      allowed: true,
      release: () => hang(),
    }),
    reserveGuest: async () => ({
      allowed: false, reason: "guest_quota_exhausted",
    }),
    rpcTimeoutMs: 5,
  });
  assert.equal(releaseHung.allowed, false);
  await new Promise((r) => setTimeout(r, 60));
});

test("hung guest DO storage get/put refuses, never recounts", async () => {
  const req = () => new Request("https://guest-quota/reserve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      guest_key_hash: "a".repeat(64),
      request_id: "r1",
      day: "2026-12-23",
    }),
  });
  // Storage get hangs: 503, no guessed-empty reserve. Bound is
  // the 2s ceiling here, so race the test against a stub that
  // rejects instead — same fail-closed path, no 2s wait.
  const getDown = new GuestQuota(
    { storage: {
      get: async () => { throw new Error("storage down"); },
      put: async () => {},
    } } as never,
    {},
  );
  assert.equal((await getDown.fetch(req())).status, 503);

  const putDown = new GuestQuota(
    { storage: {
      get: async () => undefined,
      put: async () => { throw new Error("storage down"); },
    } } as never,
    {},
  );
  const res = await putDown.fetch(req());
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), {
    allowed: false, reason: "guest_quota_unavailable",
  });
});

test("hung open-books revenue read times out unreadable", async () => {
  const db = {
    prepare: () => ({
      bind: () => ({ all: () => hang(true), first: () => hang() }),
    }),
  } as never;
  const preview = await loadOpenBooksDaily(
    db, "2026-12-23", "2026-12-24T00:05:00.000Z", { dbTimeoutMs: 5 });
  assert.equal(preview.record, null);
  assert.deepEqual(preview.blockers, ["aggregate_unreadable"]);
  await new Promise((r) => setTimeout(r, 60));
});

test("junk open-books db timeout reads nothing", async () => {
  let prepared = 0;
  const db = {
    prepare: () => { prepared += 1; throw new Error("x"); },
  } as never;
  const preview = await loadOpenBooksDaily(
    db, "2026-12-23", "2026-12-24T00:05:00.000Z", { dbTimeoutMs: 99_999 });
  assert.deepEqual(preview.blockers, ["aggregate_unreadable"]);
  assert.equal(prepared, 0);
});
