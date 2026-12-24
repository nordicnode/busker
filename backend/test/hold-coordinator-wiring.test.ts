// Hold coordinator production wiring e2e (vs main 67b50f4).
// Gap: PASS 324 added the routes holdHeartbeat dep, but index.ts
// never injected it and GlobalBudget had no heartbeat RPC, so in
// production no heartbeat ever poked: a paid attempt running past
// the 10-minute reservation TTL could have its hold expired
// (charged full) by another request's reserve while still
// spending, and nothing aborted it. Now PoolBudget.heartbeat
// renews the lease (max lifetime 3xTTL), GlobalBudget exposes
// it, routes fall back to budget.heartbeat, and index injects
// it explicitly. Zero-loss: expiry/max-lifetime charges the
// full hold exactly once and aborts; junk clocks are transient.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PoolBudget } from "../src/budget/pool-budget.ts";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";

const TODAY = "2026-12-23";
const TTL = 600_000;
const MAX = 3 * TTL;

test("heartbeat renews lease: long hold survives expireStale", () => {
  const b = new PoolBudget(TODAY, 500_000);
  const d = b.reserve({
    reservationId: "r1", tier: "free", maxCostUsdMicros: 10_000, nowMs: 0,
  });
  assert.equal(d.allowed, true);
  // Renew every TTL/3 like routes does; past 2xTTL still alive.
  for (const t of [200_000, 400_000, 600_000, 800_000, 1_000_000]) {
    assert.deepEqual(b.heartbeat("r1", t, TTL, MAX), { ok: true });
  }
  assert.equal(b.expireStale(1_000_001, TTL), 0);
  assert.equal(b.spentUsdMicros, 0);
  assert.equal(b.reservedUsdMicros, 10_000);
  // Snapshot round-trip keeps renewal + since.
  const restored = PoolBudget.fromState(b.snapshot());
  assert.deepEqual(restored.heartbeat("r1", 1_200_000, TTL, MAX), { ok: true });
});

test("unknown / expired / max-lifetime are definitive, charged once", () => {
  const b = new PoolBudget(TODAY, 500_000);
  assert.deepEqual(b.heartbeat("nope", 0, TTL, MAX),
    { ok: false, status: 404, code: "hold_unknown" });
  assert.deepEqual(b.heartbeat(42, 0, TTL, MAX),
    { ok: false, status: 404, code: "hold_unknown" });

  b.reserve({ reservationId: "r1", tier: "free", maxCostUsdMicros: 10_000, nowMs: 0 });
  // No renewal for a full TTL: expired, full max charged.
  assert.deepEqual(b.heartbeat("r1", TTL, TTL, MAX),
    { ok: false, status: 409, code: "session_lease_expired" });
  assert.equal(b.spentUsdMicros, 10_000);
  assert.equal(b.reservedUsdMicros, 0);
  // Second poke is unknown; charge never doubles. Settle no-ops.
  assert.deepEqual(b.heartbeat("r1", TTL + 1, TTL, MAX),
    { ok: false, status: 404, code: "hold_unknown" });
  b.settle("r1", 10_000, "reserved_unknown");
  assert.equal(b.spentUsdMicros, 10_000);

  // Renewed faithfully but past max lifetime: dies anyway.
  const c = new PoolBudget(TODAY, 500_000);
  c.reserve({ reservationId: "r2", tier: "guest", maxCostUsdMicros: 5_000, nowMs: 0 });
  for (let t = 200_000; t < MAX; t += 200_000) {
    assert.deepEqual(c.heartbeat("r2", t, TTL, MAX), { ok: true }, String(t));
  }
  assert.deepEqual(c.heartbeat("r2", MAX, TTL, MAX),
    { ok: false, status: 409, code: "hold_max_lifetime" });
  assert.equal(c.spentUsdMicros, 5_000);
});

test("junk clock transient; backwards clock never un-renews; legacy state", () => {
  const b = new PoolBudget(TODAY, 500_000);
  b.reserve({ reservationId: "r1", tier: "free", maxCostUsdMicros: 10_000, nowMs: 1_000 });
  for (const bad of [Number.NaN, -1, 1.5]) {
    assert.deepEqual(b.heartbeat("r1", bad, TTL, MAX),
      { ok: false, status: 503, code: "hold_heartbeat_unavailable" });
  }
  assert.equal(b.reservedUsdMicros, 10_000);
  assert.equal(b.spentUsdMicros, 0);
  assert.deepEqual(b.heartbeat("r1", 500_000, TTL, MAX), { ok: true });
  // Clock regresses: lease stays at 500_000, expiry from there.
  assert.deepEqual(b.heartbeat("r1", 400_000, TTL, MAX), { ok: true });
  assert.equal(b.expireStale(500_000 + TTL - 1, TTL), 0);
  assert.equal(b.expireStale(500_000 + TTL, TTL), 1);

  // Legacy persisted state (no reservedSince): heartbeat adopts.
  const legacy = PoolBudget.fromState({
    day: TODAY, poolUsdMicros: 500_000, spentUsdMicros: 0,
    reservations: { old: 7_000 }, reservedAt: { old: 0 },
  });
  assert.deepEqual(legacy.heartbeat("old", 200_000, TTL, MAX), { ok: true });
  assert.equal(legacy.snapshot().reservedSince?.old, 0);
});

const base = {
  session_id: "s1", mode: "paid", max_cost_usd_micros: 10_000,
  agent: "busker-godot@1",
  input: { type: "user_message", content: "hi" },
};
const req = () => new Request("http://x/v1/agent/completions", {
  method: "POST", body: JSON.stringify(base),
  headers: { "content-type": "application/json" },
});
const okResult = {
  text: "ok", model: "a/b", provider: "mock", costUsdMicros: 24,
  cachedTokens: 0, inputTokens: 1, outputTokens: 1,
};

/** Production-shaped budget port backed by a real PoolBudget. */
function productionDeps(overrides: Partial<RouteDeps>) {
  const state = new PoolBudget(TODAY, 500_000);
  const heartbeatIds: string[] = [];
  const d: RouteDeps = {
    loadKillSwitch: async () => ({
      paused: false, signupsEnabled: false, disabledRoutes: new Set<string>(),
    }),
    loadPool: async () => ({
      day: TODAY, poolUsdMicros: 500_000,
      yesterdayRevenueUsdMicros: 500_000, creditsAllottedUsdMicros: 0,
      fixedInfraUsdMicros: 0, providers: ["mock"],
    }),
    budget: {
      reserve: async (input) => state.reserve({ ...input, nowMs: Date.now() }),
      settle: async (id, amt, meta) => state.settle(id, amt, meta?.costSource),
      heartbeat: async (id) => {
        heartbeatIds.push(id);
        return state.heartbeat(id, Date.now(), TTL, MAX);
      },
    },
    today: () => TODAY,
    newReservationId: () => "res1",
    poolEnabled: true,
    paidEnabled: true,
    heartbeatMs: 5,
    ...overrides,
  };
  return { d, state, heartbeatIds };
}

test("e2e: no dep injected, budget coordinator renews during attempt", async () => {
  const { d, state, heartbeatIds } = productionDeps({
    provider: {
      complete: async () => {
        await new Promise((r) => setTimeout(r, 200));
        return okResult;
      },
    } as never,
  });
  const res = await handleCompletions(req(), d);
  assert.equal(res.status, 200);
  assert.ok(heartbeatIds.length >= 2, `pokes=${heartbeatIds.length}`);
  assert.ok(heartbeatIds.every((id) => id === "res1"));
  assert.equal(state.spentUsdMicros, 24);
  assert.equal(state.reservedUsdMicros, 0);
});

test("e2e: hold expires mid-attempt, coordinator aborts, charged once", async () => {
  const { d, state } = productionDeps({
    heartbeatMs: 25,
    provider: {
      complete: (request: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          // Simulate the lease dying under the attempt: backdate
          // renewal past TTL before the first poke lands.
          setTimeout(() => {
            const snap = state.snapshot();
            const back = Date.now() - TTL - 1_000;
            if (snap.reservedAt) snap.reservedAt.res1 = back;
            if (snap.reservedSince) snap.reservedSince.res1 = back;
            const aged = PoolBudget.fromState(snap);
            Object.assign(state, aged);
            // Private state swap via snapshot fields:
            (state as unknown as { state: unknown }).state =
              (aged as unknown as { state: unknown }).state;
          }, 5);
          request.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")));
        }),
    } as never,
  });
  const res = await handleCompletions(req(), d);
  assert.equal(res.status, 409);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.error, "session_lease_expired");
  assert.equal(body.retryable, false);
  assert.equal(body.cost_usd_micros, 10_000);
  // Heartbeat charged the full hold; routes settle then no-ops.
  assert.equal(state.spentUsdMicros, 10_000);
  assert.equal(state.reservedUsdMicros, 0);
});

test("e2e: explicit dep wins and receives the reservation id", async () => {
  const seen: string[] = [];
  const { d, heartbeatIds } = productionDeps({
    provider: {
      complete: async () => {
        await new Promise((r) => setTimeout(r, 200));
        return okResult;
      },
    } as never,
    holdHeartbeat: async (id) => { seen.push(id); return { ok: true }; },
  });
  const res = await handleCompletions(req(), d);
  assert.equal(res.status, 200);
  assert.ok(seen.length >= 2 && seen.every((id) => id === "res1"));
  assert.equal(heartbeatIds.length, 0);
});

test("production wiring present in index + GlobalBudget", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const index = readFileSync(join(here, "../src/index.ts"), "utf8");
  assert.match(index, /holdHeartbeat: \(reservationId\) =>/);
  assert.match(index, /stub\.heartbeat\(reservationId\)/);
  const global = readFileSync(
    join(here, "../src/budget/global-budget.ts"), "utf8");
  assert.match(global, /async heartbeat\(reservationId: unknown\)/);
  assert.match(global, /HOLD_MAX_LIFETIME_MS = 3 \* RESERVATION_TTL_MS/);
});
