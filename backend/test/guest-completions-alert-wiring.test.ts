import assert from "node:assert/strict";
import test from "node:test";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";
import { EMPTY_POOL, type DailyPaidPool } from "../src/pool.ts";
import {
  createGuestQuotaPort,
  GuestQuotaState,
  type GuestQuotaPort,
} from "../src/guest-quota.ts";
import { createD1AlertStore, type Alert } from "../src/alerts.ts";
import type { SessionClaims } from "../src/auth/index.ts";

const DAY = "2026-12-23";
const pool = (micros: number): DailyPaidPool => ({
  ...EMPTY_POOL,
  day: DAY,
  poolUsdMicros: micros,
});
const claims = (tier: SessionClaims["tier"]): SessionClaims => {
  const now = Math.floor(Date.now() / 1000);
  return {
    sub: "user-1",
    tier,
    typ: "session",
    iat: now,
    exp: now + 900,
  };
};
const request = (tier = "guest") =>
  new Request("https://busker.example/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      session_id: "s1",
      mode: "paid",
      tier,
      max_cost_usd_micros: 1000,
      agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
    }),
  });

function deps(over: Partial<RouteDeps> = {}): RouteDeps & {
  settled: [string, number][];
} {
  const settled: [string, number][] = [];
  let n = 0;
  return {
    settled,
    loadKillSwitch: async () => ({
      paused: false,
      signupsEnabled: false,
      disabledRoutes: new Set<string>(),
    }),
    loadPool: async () => pool(100_000),
    budget: {
      reserve: async (input) =>
        input.poolUsdMicros <= 0
          ? { allowed: false as const, reason: "paid_pool_empty" as const, message: "empty" }
          : { allowed: true as const, reservationId: input.reservationId },
      settle: async (id, actual) => {
        settled.push([id, actual]);
      },
      status: async () => ({
        day: DAY,
        poolUsdMicros: 100_000,
        spentUsdMicros: 0,
        reservations: {},
      }),
    },
    today: () => DAY,
    newReservationId: () => `r${++n}`,
    authenticate: async () => claims("guest"),
    provider: {
      complete: async () => ({
        text: "ok",
        model: "mock",
        provider: "mock",
        costUsdMicros: 500,
        inputTokens: 10,
        outputTokens: 5,
        cachedTokens: 0,
      }),
    },
    poolEnabled: true,
    ...over,
  } as RouteDeps & { settled: [string, number][] };
}

const guestPort = (
  state = new GuestQuotaState({ dailyRequests: 3, globalDailyRequests: 300 }),
): GuestQuotaPort & { calls: number } => {
  const port = {
    calls: 0,
    reserve: async (input: { subject: string; requestId: string; day: string }) => {
      port.calls++;
      return state.reserve({
        guest_key_hash: "a".repeat(64),
        request_id: input.requestId,
        day: input.day,
      });
    },
  };
  return port;
};

test("paid guest: pool-first admission counts quota, returns remaining", async () => {
  const guestQuota = guestPort();
  const d = deps({ guestQuota });
  const res = await handleCompletions(request(), d);
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.guest_remaining, 2);
  assert.equal(guestQuota.calls, 1);
  assert.deepEqual(d.settled, [["r1", 500]]);
});

test("paid guest: pool $0 burns no guest quota", async () => {
  const guestQuota = guestPort();
  const d = deps({ guestQuota, loadPool: async () => pool(0) });
  const res = await handleCompletions(request(), d);
  assert.equal(res.status, 402);
  assert.equal(((await res.json()) as Record<string, unknown>).error, "paid_pool_empty");
  assert.equal(guestQuota.calls, 0);
});

test("paid guest: quota exhausted releases pool hold at $0", async () => {
  const state = new GuestQuotaState({ dailyRequests: 3, globalDailyRequests: 300 });
  for (const id of ["x1", "x2", "x3"]) {
    state.reserve({ guest_key_hash: "a".repeat(64), request_id: id, day: DAY });
  }
  const d = deps({ guestQuota: guestPort(state) });
  const res = await handleCompletions(request(), d);
  assert.equal(res.status, 403);
  assert.equal(
    ((await res.json()) as Record<string, unknown>).error,
    "guest_quota_exhausted",
  );
  assert.deepEqual(d.settled, [["r1", 0]]);
});

test("paid guest: missing quota port/identity fails closed, hold released", async () => {
  const d = deps();
  const res = await handleCompletions(request(), d);
  assert.equal(res.status, 503);
  assert.equal(
    ((await res.json()) as Record<string, unknown>).error,
    "guest_quota_unavailable",
  );
  assert.deepEqual(d.settled, [["r1", 0]]);
});

test("alert gate: unacked critical blocks paid, broken store fails closed", async () => {
  const blocked = deps({
    authenticate: async () => claims("free"),
    alerts: {
      observe: async () => {},
      paidGateBlocked: async () => true,
    },
  });
  const res = await handleCompletions(request("free"), blocked);
  assert.equal(res.status, 503);
  assert.equal(
    ((await res.json()) as Record<string, unknown>).error,
    "alert_gate_blocked",
  );
  const broken = deps({
    authenticate: async () => claims("free"),
    alerts: {
      observe: async () => {},
      paidGateBlocked: async () => {
        throw new Error("db down");
      },
    },
  });
  assert.equal((await handleCompletions(request("free"), broken)).status, 503);
});

test("pool alerts observed from real budget status; unknown observes null", async () => {
  const seen: (Alert[] | null)[] = [];
  const alerts = {
    observe: async (_s: Alert["source"], a: Alert[] | null) => {
      seen.push(a);
    },
    paidGateBlocked: async () => false,
  };
  const d = deps({
    authenticate: async () => claims("free"),
    alerts,
    dailyCapUsdMicros: 100_000,
    budget: {
      reserve: async (input) => ({
        allowed: true as const,
        reservationId: input.reservationId,
      }),
      settle: async () => {},
      status: async () => ({
        day: DAY,
        poolUsdMicros: 100_000,
        spentUsdMicros: 96_000,
        reservations: {},
      }),
    },
  });
  assert.equal((await handleCompletions(request("free"), d)).status, 200);
  assert.equal(seen[0]?.[0]?.kind, "pool_threshold_95");

  seen.length = 0;
  const noStatus = deps({
    authenticate: async () => claims("free"),
    alerts,
    budget: {
      reserve: async (input) => ({
        allowed: true as const,
        reservationId: input.reservationId,
      }),
      settle: async () => {},
    },
  });
  assert.equal((await handleCompletions(request("free"), noStatus)).status, 200);
  assert.deepEqual(seen, [null, null]);
});

test("guest quota port: HMAC hash only, absent binding/secret fails closed", async () => {
  assert.equal(
    (await createGuestQuotaPort({}).reserve({
      subject: "user-1",
      requestId: "r1",
      day: DAY,
    })).allowed,
    false,
  );
  let sentBody = "";
  const namespace = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (_url: string, init: { body: string }) => {
        sentBody = init.body;
        return Response.json({
          allowed: true,
          replay: false,
          remaining: 2,
          spend_authorized: false,
          pool_micro_usd: 0,
        });
      },
    }),
  } as unknown as DurableObjectNamespace;
  const port = createGuestQuotaPort({ namespace, hmacSecret: "test-secret" });
  const decision = await port.reserve({
    subject: "user-1",
    requestId: "r1",
    day: DAY,
  });
  assert.equal(decision.allowed, true);
  assert.ok(!sentBody.includes("user-1"));
  assert.match(sentBody, /"guest_key_hash":"[0-9a-f]{64}"/);
});

test("D1 alert store: dedupe, resolve on [], null reconciles nothing, ack gate", async () => {
  type Row = Record<string, unknown>;
  const rows = new Map<string, Row>();
  const db = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          return {
            async run() {
              if (sql.startsWith("INSERT")) {
                const [key, source, kind, scope, severity, payload, first, last] =
                  values;
                const prior = rows.get(key as string);
                rows.set(key as string, {
                  alert_key: key,
                  source,
                  kind,
                  scope,
                  severity,
                  payload_json: payload,
                  first_seen_ms: prior?.first_seen_ms ?? first,
                  last_seen_ms: last,
                  resolved_at_ms: null,
                  ack_by: prior?.ack_by ?? null,
                });
              } else if (sql.includes("resolved_at_ms = ?")) {
                const row = rows.get(values[1] as string);
                if (row) row.resolved_at_ms = values[0];
              } else if (sql.includes("ack_by = ?")) {
                const row = rows.get(values[3] as string);
                if (row) row.ack_by = values[0];
              }
              return {};
            },
            async all<T>() {
              const source = values[0];
              return {
                results: [...rows.values()]
                  .filter((r) => r.source === source && r.resolved_at_ms === null)
                  .map((r) => ({ alert_key: r.alert_key })) as T[],
              };
            },
            async first<T>() {
              if (sql.includes("severity = 'critical'")) {
                const row = [...rows.values()].find(
                  (r) =>
                    r.severity === "critical" &&
                    r.resolved_at_ms === null &&
                    r.ack_by === null,
                );
                return (row ? { alert_key: row.alert_key } : null) as T | null;
              }
              const row = rows.get(values[0] as string);
              return (row && row.resolved_at_ms === null
                ? { alert_key: row.alert_key }
                : null) as T | null;
            },
          };
        },
      };
    },
  };
  const store = createD1AlertStore(db, () => 1000);
  const critical: Alert = {
    kind: "provider_cap_exceeded",
    severity: "critical",
    source: "provider",
    scope: "deepseek",
    payload: { used_micro_usd: 11, cap_micro_usd: 10 },
  };
  await store.observe("provider", [critical]);
  await store.observe("provider", [critical]);
  assert.equal(rows.size, 1);
  assert.equal(await store.paidGateBlocked(), true);
  await store.observe("provider", null);
  assert.equal(await store.paidGateBlocked(), true);
  assert.equal(await store.ack("provider:provider_cap_exceeded:deepseek", "hal", "checked"), true);
  assert.equal(await store.paidGateBlocked(), false);
  await store.observe("provider", []);
  assert.equal(
    rows.get("provider:provider_cap_exceeded:deepseek")?.resolved_at_ms,
    1000,
  );
});
