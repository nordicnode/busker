// PASS 365 selective (nordicnode0012@gmail.com Space delta 67
// vs main 467ac6e, guest-quota 41cb2028 admission bounded, boot
// 75cc2758 seam bounded, tar 94bb87e1; repo-native, not
// verbatim): guest admission inputs/state bounded in shape,
// throwing getters fail closed without leaking the pool hold,
// and the boot-seam KV reads (kill-switch/runtime) are bounded
// in time like pool.ts. Serving disabled, pool $0 fail-closed.
import assert from "node:assert/strict";
import test from "node:test";
import {
  GuestQuota,
  GuestQuotaState,
  authorizeGuestPoolRequest,
  createGuestQuotaPort,
  parseSavedGuestQuotaState,
} from "../src/guest-quota.ts";
import {
  KILL_SWITCH_KV_READ_TIMEOUT_MS,
  loadKillSwitchConfig,
  resolveKillSwitchKvReadTimeoutMs,
} from "../src/kill-switch.ts";
import {
  RUNTIME_CONFIG_KV_READ_TIMEOUT_MS,
  loadRuntimeConfig,
  resolveRuntimeConfigKvReadTimeoutMs,
} from "../src/runtime-config.ts";

const HASH = "a".repeat(64);
const DAY = "2026-12-23";
const hang = () => new Promise<never>(() => undefined);

function kv(get: () => Promise<unknown>) {
  return { get } as never;
}

test("pass365 boot KV timeout resolvers are lower-only", () => {
  assert.equal(resolveKillSwitchKvReadTimeoutMs(undefined),
    KILL_SWITCH_KV_READ_TIMEOUT_MS);
  assert.equal(resolveKillSwitchKvReadTimeoutMs(20), 20);
  assert.equal(resolveKillSwitchKvReadTimeoutMs(0), null);
  assert.equal(resolveKillSwitchKvReadTimeoutMs(
    KILL_SWITCH_KV_READ_TIMEOUT_MS + 1), null);
  assert.equal(resolveRuntimeConfigKvReadTimeoutMs(undefined),
    RUNTIME_CONFIG_KV_READ_TIMEOUT_MS);
  assert.equal(resolveRuntimeConfigKvReadTimeoutMs("20"), null);
  assert.equal(resolveRuntimeConfigKvReadTimeoutMs(1.5), null);
});

test("pass365 hung kill-switch KV fails closed, never bootstrap", async () => {
  const config = await loadKillSwitchConfig(
    { CONFIG: kv(hang), SIGNUPS_ENABLED: "true" },
    { kvReadTimeoutMs: 20 },
  );
  assert.equal(config.paused, true);
  assert.equal(config.signupsEnabled, false);
});

test("pass365 junk kill-switch bound never touches KV", async () => {
  let calls = 0;
  const config = await loadKillSwitchConfig(
    { CONFIG: kv(async () => { calls++; return null; }) },
    { kvReadTimeoutMs: 0 },
  );
  assert.equal(config.paused, true);
  assert.equal(calls, 0);
});

test("pass365 hung runtime KV fails closed, never bootstrap", async () => {
  const config = await loadRuntimeConfig(
    { CONFIG: kv(hang) }, { kvReadTimeoutMs: 20 });
  assert.equal(config.valid, false);
  assert.equal(config.paused, true);
  assert.equal(config.poolEnabled, false);
});

test("pass365 junk runtime bound never touches KV", async () => {
  let calls = 0;
  const config = await loadRuntimeConfig(
    { CONFIG: kv(async () => { calls++; return null; }) },
    { kvReadTimeoutMs: RUNTIME_CONFIG_KV_READ_TIMEOUT_MS + 1 },
  );
  assert.equal(config.valid, false);
  assert.equal(calls, 0);
});

test("pass365 saved guest state must be bounded and consistent", () => {
  const good = JSON.stringify([[DAY, {
    total: 2,
    perGuest: { [HASH]: 2 },
    requests: { r1: HASH, r2: HASH },
  }]]);
  assert.equal(parseSavedGuestQuotaState(good)?.get(DAY)?.total, 2);
  const junk: unknown[] = [
    "",
    "not json",
    42,
    "x".repeat(262_145),
    JSON.stringify([[DAY, { total: -5, perGuest: {}, requests: {} }]]),
    JSON.stringify([[DAY, {
      total: 1, perGuest: { [HASH]: 4 }, requests: { r1: HASH },
    }]]),
    JSON.stringify([[DAY, {
      total: 3, perGuest: { [HASH]: 1 }, requests: { r1: HASH },
    }]]),
    JSON.stringify([
      [DAY, { total: 0, perGuest: {}, requests: {} }],
      [DAY, { total: 0, perGuest: {}, requests: {} }],
    ]),
    JSON.stringify([[DAY, {
      total: 1, perGuest: { [HASH]: 1 }, requests: { r1: "b".repeat(64) },
    }]]),
  ];
  for (const saved of junk) {
    assert.equal(parseSavedGuestQuotaState(saved), null);
  }
});

function guestDo(saved: unknown) {
  const store = new Map<string, unknown>([["guest-quota-v1", saved]]);
  const ctx = {
    storage: {
      get: async (key: string) => store.get(key),
      put: async (key: string, value: unknown) => {
        store.set(key, value);
      },
    },
  } as never;
  return new GuestQuota(ctx, {});
}

function reserveRequest(method = "POST") {
  return new Request("https://guest-quota/reserve", {
    method,
    headers: { "content-type": "application/json" },
    body: method === "POST"
      ? JSON.stringify({ guest_key_hash: HASH, request_id: "r9", day: DAY })
      : undefined,
  });
}

test("pass365 corrupt saved DO state admits nobody", async () => {
  for (const saved of ["", JSON.stringify([[DAY, {
    total: -100, perGuest: { [HASH]: -100 }, requests: {},
  }]])]) {
    const res = await guestDo(saved).fetch(reserveRequest());
    assert.equal(res.status, 503);
    assert.equal((await res.json() as { allowed: boolean }).allowed, false);
  }
});

test("pass365 guest DO reserve is POST-only", async () => {
  const res = await guestDo(undefined).fetch(reserveRequest("GET"));
  assert.equal(res.status, 405);
});

test("pass365 valid saved DO state still enforces quota", async () => {
  const saved = JSON.stringify([[DAY, {
    total: 3,
    perGuest: { [HASH]: 3 },
    requests: { r1: HASH, r2: HASH, r3: HASH },
  }]]);
  const res = await guestDo(saved).fetch(reserveRequest());
  assert.equal(res.status, 403);
});

test("pass365 port bounds admission inputs before the DO", async () => {
  let touched = 0;
  const namespace = {
    idFromName: () => { touched++; return {}; },
    get: () => { touched++; return {}; },
  } as never;
  const port = createGuestQuotaPort({ namespace, hmacSecret: "s" });
  const bad = [
    { subject: "x".repeat(129), requestId: "r1", day: DAY },
    { subject: "u1", requestId: "bad id!", day: DAY },
    { subject: "u1", requestId: "r1", day: "2026-02-30" },
    { subject: "", requestId: "r1", day: DAY },
  ];
  for (const input of bad) {
    assert.deepEqual(await port.reserve(input), {
      allowed: false, reason: "guest_quota_unavailable",
    });
  }
  const longSecret = createGuestQuotaPort({
    namespace, hmacSecret: "s".repeat(4_097),
  });
  assert.equal((await longSecret.reserve(
    { subject: "u1", requestId: "r1", day: DAY })).allowed, false);
  assert.equal(touched, 0);
});

test("pass365 throwing timeout getter reserves no pool", async () => {
  let reserved = 0;
  const input = {
    poolUsdMicros: 100,
    reservePool: async () => {
      reserved++;
      return { allowed: true, release: async () => undefined };
    },
    reserveGuest: async () => ({
      allowed: false as const, reason: "guest_quota_unavailable" as const,
    }),
    get rpcTimeoutMs(): number { throw new Error("boom"); },
  };
  const res = await authorizeGuestPoolRequest(input);
  assert.deepEqual(res, {
    allowed: false, status: 503, reason: "guest_quota_unavailable",
  });
  assert.equal(reserved, 0);
});

test("pass365 throwing/junk hold shape releases and refuses 503", async () => {
  for (const makeHold of [
    (release: () => Promise<void>) => ({
      get allowed(): boolean { throw new Error("boom"); },
      release,
    }),
    (release: () => Promise<void>) => ({ allowed: "yes", release }),
  ]) {
    let released = 0;
    const res = await authorizeGuestPoolRequest({
      poolUsdMicros: 100,
      reservePool: async () => makeHold(
        async () => { released++; }) as never,
      reserveGuest: async () => {
        throw new Error("must not run");
      },
    });
    assert.deepEqual(res, {
      allowed: false, status: 503, reason: "paid_pool_unavailable",
    });
    assert.equal(released, 1);
  }
});

test("pass365 refused hold is 402 without release", async () => {
  let released = 0;
  const res = await authorizeGuestPoolRequest({
    poolUsdMicros: 100,
    reservePool: async () => ({
      allowed: false,
      release: async () => { released++; },
    }),
    reserveGuest: async () => {
      throw new Error("must not run");
    },
  });
  assert.deepEqual(res, {
    allowed: false, status: 402, reason: "paid_pool_exhausted",
  });
  assert.equal(released, 0);
});

test("pass365 reserve snapshot is exact-key and getter-safe", () => {
  const state = new GuestQuotaState({
    dailyRequests: 3, globalDailyRequests: 300,
  });
  const good = { guest_key_hash: HASH, request_id: "r1", day: DAY };
  assert.equal(state.reserve(good).allowed, true);
  assert.equal(state.reserve({ ...good, request_id: "r2", extra: 1 })
    .allowed, false);
  assert.equal(state.reserve({
    guest_key_hash: HASH, request_id: 7, day: DAY,
  }).allowed, false);
  assert.equal(state.reserve({
    get guest_key_hash(): string { throw new Error("boom"); },
    request_id: "r3", day: DAY,
  }).allowed, false);
});
