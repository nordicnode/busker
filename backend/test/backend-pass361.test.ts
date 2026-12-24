// PASS 361 selective (nordicnode0012@gmail.com active-users
// b4df7eb1 D1 bounded, admin b6cf6e0a body/auth/D1 bounded;
// repo-native, not verbatim): hung D1 must fail closed, junk
// timeout config must refuse before any D1 call, and a
// timed-out grant write must never report granted.
import assert from "node:assert/strict";
import test from "node:test";
import {
  ACTIVE_FREE_DB_TIMEOUT_MS,
  createD1ActiveFreeCounter,
  resolveActiveFreeDbTimeoutMs,
} from "../src/active-free.ts";
import {
  ENTITLEMENT_GRANT_DB_TIMEOUT_MS,
  createD1EntitlementGrantWriter,
  resolveEntitlementGrantDbTimeoutMs,
} from "../src/entitlement-grant.ts";

const hung = () => new Promise<never>(() => undefined);

function activeDb(first: () => Promise<unknown>, calls: string[]) {
  return {
    prepare: () => ({
      bind: () => ({
        first: () => { calls.push("first"); return first(); },
      }),
    }),
  } as never;
}

test("pass361 timeout resolvers are lower-only", () => {
  assert.equal(resolveActiveFreeDbTimeoutMs(undefined),
    ACTIVE_FREE_DB_TIMEOUT_MS);
  assert.equal(resolveActiveFreeDbTimeoutMs(50), 50);
  assert.equal(resolveActiveFreeDbTimeoutMs(0), null);
  assert.equal(resolveActiveFreeDbTimeoutMs(
    ACTIVE_FREE_DB_TIMEOUT_MS + 1), null);
  assert.equal(resolveActiveFreeDbTimeoutMs(1.5), null);
  assert.equal(resolveActiveFreeDbTimeoutMs("50"), null);
  assert.equal(resolveEntitlementGrantDbTimeoutMs(undefined),
    ENTITLEMENT_GRANT_DB_TIMEOUT_MS);
  assert.equal(resolveEntitlementGrantDbTimeoutMs(
    ENTITLEMENT_GRANT_DB_TIMEOUT_MS + 1), null);
  assert.equal(resolveEntitlementGrantDbTimeoutMs(Number.NaN), null);
});

test("pass361 active-users hung D1 fails closed, junk config no D1", async () => {
  const calls: string[] = [];
  const counter = createD1ActiveFreeCounter(
    activeDb(hung, calls), { dbTimeoutMs: 20 });
  await assert.rejects(counter.countActiveFreeUsers("2026-12-23"),
    /active_free_count_unavailable/);
  assert.deepEqual(calls, ["first"]);

  const junkCalls: string[] = [];
  const junk = createD1ActiveFreeCounter(
    activeDb(async () => ({ n: 3 }), junkCalls),
    { dbTimeoutMs: ACTIVE_FREE_DB_TIMEOUT_MS + 1 });
  await assert.rejects(junk.countActiveFreeUsers("2026-12-23"),
    /active_free_count_unavailable/);
  assert.deepEqual(junkCalls, []);

  const ok = createD1ActiveFreeCounter(
    activeDb(async () => ({ n: 7 }), []), { dbTimeoutMs: 50 });
  assert.equal(await ok.countActiveFreeUsers("2026-12-23"), 7);
  const unsafe = createD1ActiveFreeCounter(
    activeDb(async () => ({ n: 2 ** 53 }), []), { dbTimeoutMs: 50 });
  await assert.rejects(unsafe.countActiveFreeUsers("2026-12-23"),
    /active_free_count_unavailable/);
});

const NOW = 1_800_000_000;
const grant = {
  user_id: "user-1", source: "operator_comp", grant_ref: "ref-1",
  starts_at: NOW, expires_at: NOW + 86_400,
};

function grantDb(
  first: () => Promise<unknown>,
  run: () => Promise<unknown>,
  calls: string[],
) {
  return {
    prepare: (sql: string) => ({
      bind: () => ({
        first: () => { calls.push("first"); return first(); },
        run: () => {
          calls.push(sql.startsWith("INSERT") ? "insert" : "replace");
          return run();
        },
      }),
    }),
  } as never;
}

test("pass361 admin grant writer hung D1 unavailable, never granted", async () => {
  const calls: string[] = [];
  const hungFind = createD1EntitlementGrantWriter(
    grantDb(hung, async () => ({ meta: { changes: 1 } }), calls),
    { dbTimeoutMs: 20 });
  const r1 = await hungFind.grant(grant, NOW);
  assert.equal(r1.outcome, "unavailable");
  assert.equal(r1.granted, false);

  // Insert hangs: re-read finds nothing landed -> unavailable.
  const hungInsert = createD1EntitlementGrantWriter(
    grantDb(async () => null, hung, calls), { dbTimeoutMs: 20 });
  const r2 = await hungInsert.grant(grant, NOW);
  assert.equal(r2.outcome, "unavailable");
  assert.equal(r2.granted, false);
  assert.equal(r2.spend_authority, false);
});

test("pass361 admin grant junk timeout config makes no D1 call", async () => {
  const calls: string[] = [];
  const writer = createD1EntitlementGrantWriter(
    grantDb(async () => null, async () => ({ meta: { changes: 1 } }), calls),
    { dbTimeoutMs: ENTITLEMENT_GRANT_DB_TIMEOUT_MS + 1 });
  const r = await writer.grant(grant, NOW);
  assert.equal(r.outcome, "unavailable");
  assert.equal(r.granted, false);
  assert.deepEqual(calls, []);

  const okCalls: string[] = [];
  const ok = createD1EntitlementGrantWriter(
    grantDb(async () => null, async () => ({ meta: { changes: 1 } }),
      okCalls),
    { dbTimeoutMs: 50 });
  const r2 = await ok.grant(grant, NOW);
  assert.equal(r2.outcome, "granted");
  assert.deepEqual(okCalls, ["first", "insert"]);
});
