import assert from "node:assert/strict";
import test from "node:test";
import {
  authorizePrepaid,
  evaluatePrepaid,
  parsePrepaidCaps,
  type PrepaidRow,
} from "../src/prepaid.ts";
import {
  activeFreeWindowStart,
  poolSharePerActiveUser,
} from "../src/active-free.ts";
import {
  BETA_CONFIG_SEED,
  parseRuntimeConfig,
  waitlistView,
} from "../src/runtime-config.ts";
import { handleCompletions, handleUsage, type RouteDeps } from "../src/routes.ts";
import { EMPTY_POOL } from "../src/pool.ts";

const topup = (amount: number, extra: Partial<PrepaidRow> = {}): PrepaidRow => ({
  kind: "topup",
  amountUsdMicros: amount,
  autoRecharge: false,
  evidenceRef: "receipt-1",
  writerId: "operator-a",
  confirmerId: "operator-b",
  ...extra,
});

test("prepaid caps are lower-only, above-hard invalid never clamped", () => {
  assert.equal(parsePrepaidCaps({}).valid, true);
  assert.equal(
    parsePrepaidCaps({ PREPAID_DAILY_CAP_USD_MICROS: "500000" })
      .dailyCapUsdMicros,
    500_000,
  );
  assert.equal(
    parsePrepaidCaps({ PREPAID_DAILY_CAP_USD_MICROS: "1000001" }).valid,
    false,
  );
  assert.equal(
    parsePrepaidCaps({ PREPAID_MONTHLY_CAP_USD_MICROS: "x" }).valid,
    false,
  );
});

test("prepaid auto/bad rows freeze usable to $0", () => {
  const auto = evaluatePrepaid([topup(500_000, { autoRecharge: true })]);
  assert.equal(auto.frozen, true);
  assert.equal(auto.usableUsdMicros, 0);
  assert.equal(auto.autoRechargeRows, 1);
  const bad = evaluatePrepaid([topup(500_000, { evidenceRef: "" })]);
  assert.equal(bad.frozen, true);
  assert.equal(bad.badRows, 1);
});

test("prepaid dual control at $1 and $10 cumulative cap", () => {
  assert.equal(
    evaluatePrepaid([topup(1_000_000, { confirmerId: null })]).frozen,
    true,
  );
  assert.equal(
    evaluatePrepaid([
      topup(600_000, { confirmerId: null }),
      topup(600_000, { confirmerId: "operator-a" }),
    ]).frozen,
    true,
  );
  const over = evaluatePrepaid([topup(10_000_000), topup(1)]);
  assert.equal(over.frozen, true);
  assert.equal(over.usableUsdMicros, 0);
  const ok = evaluatePrepaid([
    topup(2_000_000),
    { ...topup(500_000), kind: "clawback" },
  ]);
  assert.equal(ok.frozen, false);
  assert.equal(ok.usableUsdMicros, 1_500_000);
});

test("authorizePrepaid binds to pool/daily/net, never raises", () => {
  const caps = parsePrepaidCaps({});
  assert.deepEqual(
    authorizePrepaid({
      rows: [topup(5_000_000)],
      caps,
      poolUsdMicros: 800_000,
      requestedUsdMicros: 2_000_000,
    }),
    { allowed: true, maxUsdMicros: 800_000 },
  );
  assert.equal(
    authorizePrepaid({
      rows: [topup(5_000_000)],
      caps,
      poolUsdMicros: 0,
      requestedUsdMicros: 1,
    }).allowed,
    false,
  );
  assert.equal(
    authorizePrepaid({
      rows: [],
      caps,
      poolUsdMicros: 800_000,
      requestedUsdMicros: 1,
    }).allowed,
    false,
  );
});

test("active-free window is trailing 30 days inclusive", () => {
  assert.equal(activeFreeWindowStart("2026-12-23"), "2026-11-24");
  assert.equal(activeFreeWindowStart("nope"), null);
});

test("pool share capped, remainder unallocated, over-cap refused", () => {
  assert.deepEqual(poolSharePerActiveUser(1_000_000, 3), {
    shareUsdMicros: 333_333,
    remainderUsdMicros: 1,
  });
  assert.deepEqual(poolSharePerActiveUser(500_000, 0), {
    shareUsdMicros: 0,
    remainderUsdMicros: 500_000,
  });
  assert.throws(() => poolSharePerActiveUser(1_000_001, 3));
  assert.throws(() => poolSharePerActiveUser(500_000, -1));
});

test("runtime config beta seed and garbled fail-closed", () => {
  const seed = parseRuntimeConfig(BETA_CONFIG_SEED);
  assert.equal(seed.valid, true);
  assert.equal(seed.paused, true);
  assert.equal(seed.poolEnabled, false);
  assert.equal(seed.adsEnabled, false);
  assert.equal(parseRuntimeConfig(null).seeded, false);
  assert.equal(parseRuntimeConfig(null).poolEnabled, false);
  for (const garbled of [
    "x",
    { signups_enabled: true },
    { paused: false, pool_enabled: "yes" },
    { paused: false, global_daily_cap_micro_usd: 1_000_001 },
    { paused: false, disabled_routes: [1] },
  ]) {
    const parsed = parseRuntimeConfig(garbled);
    assert.equal(parsed.valid, false);
    assert.equal(parsed.paused, true);
    assert.equal(parsed.poolEnabled, false);
  }
  const preFlag = parseRuntimeConfig({ paused: false });
  assert.equal(preFlag.valid, true);
  assert.equal(preFlag.poolEnabled, false);
});

test("waitlist collects nothing, inert join route, paused promises nothing", () => {
  const paused = waitlistView(parseRuntimeConfig(BETA_CONFIG_SEED));
  assert.equal(paused.state, "paused");
  assert.deepEqual(paused.collects, []);
  assert.equal(paused.join_route, "/v1/waitlist/join");
  const open = waitlistView(
    parseRuntimeConfig({ paused: false, signups_enabled: true }),
  );
  assert.equal(open.state, "open");
  assert.equal(open.signups_available, true);
});

function deps(extra: Partial<RouteDeps>): RouteDeps {
  return {
    loadKillSwitch: async () => ({
      paused: false,
      signupsEnabled: false,
      disabledRoutes: new Set(),
    }),
    loadPool: async () => ({ ...EMPTY_POOL, day: "2026-12-23", poolUsdMicros: 900_000 }),
    budget: {
      reserve: async () => ({ allowed: true, reservationId: "r1" }) as never,
      settle: async () => {},
    },
    today: () => "2026-12-23",
    newReservationId: () => "r1",
    ...extra,
  };
}

test("pool-off stops paid Free 503, BYOK exempt", async () => {
  const paid = await handleCompletions(
    new Request("https://busker.test/v1/agent/completions", {
      method: "POST",
      body: JSON.stringify({
        session_id: "s1",
        mode: "paid",
        max_cost_usd_micros: 1000,
        agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
      }),
    }),
    deps({ poolEnabled: false }),
  );
  assert.equal(paid.status, 503);
  assert.equal(((await paid.json()) as { error: string }).error, "pool_disabled");
  const byok = await handleCompletions(
    new Request("https://busker.test/v1/agent/completions", {
      method: "POST",
      body: JSON.stringify({
        session_id: "s1",
        mode: "byok",
        agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
      }),
    }),
    deps({ poolEnabled: false }),
  );
  assert.equal(byok.status, 200);
});

test("usage share uses server count, broken count is null", async () => {
  const ok = await handleUsage(
    new Request("https://busker.test/v1/usage?active_free_users=1"),
    deps({ loadActiveFreeUsers: async () => 3 }),
  );
  const okBody = (await ok.json()) as {
    active_free_users: number;
    your_share_usd_micros: number;
  };
  assert.equal(okBody.active_free_users, 3);
  assert.equal(okBody.your_share_usd_micros, 300_000);
  const broken = await handleUsage(
    new Request("https://busker.test/v1/usage"),
    deps({
      loadActiveFreeUsers: async () => {
        throw new Error("d1 down");
      },
    }),
  );
  const brokenBody = (await broken.json()) as {
    active_free_users: null;
    your_share_usd_micros: null;
  };
  assert.equal(brokenBody.active_free_users, null);
  assert.equal(brokenBody.your_share_usd_micros, null);
});
