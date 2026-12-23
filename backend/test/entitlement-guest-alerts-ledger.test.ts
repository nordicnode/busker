import assert from "node:assert/strict";
import test from "node:test";
import {
  handleEntitlementStatus,
  handlePlusSignup,
  resolveEntitlement,
  type EntitlementDeps,
  type EntitlementRow,
} from "../src/entitlement.ts";
import {
  authorizeGuestPoolRequest,
  GuestQuotaState,
  parseGuestQuotaConfig,
} from "../src/guest-quota.ts";
import {
  AlertStore,
  alertsFromCacheStats,
  alertsFromPoolStatus,
  alertsFromProviderCap,
} from "../src/alerts.ts";
import { reconcileLedger, validateLedgerEvent } from "../src/ledger.ts";

const NOW = 1_800_000_000;
const row = (over: Partial<EntitlementRow> = {}): EntitlementRow => ({
  user_id: "u1", plan: "plus", source: "operator_comp",
  grant_ref: "grant-1", starts_at: NOW - 10,
  expires_at: NOW + 10, revoked_at: null, ...over,
});

test("entitlement: boundaries, payment/corrupt/other-user resolve free", () => {
  assert.equal(resolveEntitlement(row(), "u1", NOW).plan, "plus");
  assert.equal(resolveEntitlement(row({ starts_at: NOW }), "u1", NOW).plan, "plus");
  assert.equal(resolveEntitlement(row({ expires_at: NOW }), "u1", NOW).plan, "free");
  assert.equal(resolveEntitlement(row({ revoked_at: NOW }), "u1", NOW).plan, "free");
  assert.equal(resolveEntitlement(row({ source: "payment" }), "u1", NOW).plan, "free");
  assert.equal(resolveEntitlement(row({ grant_ref: "bad ref!" }), "u1", NOW).plan, "free");
  assert.equal(resolveEntitlement(row(), "u2", NOW).plan, "free");
  assert.equal(resolveEntitlement(null, "u1", NOW).spend_authority, false);
});

function deps(over: Partial<EntitlementDeps> = {}): EntitlementDeps {
  return {
    store: { findByUserId: async () => row() },
    authenticate: async () => ({ sub: "u1" }),
    loadKillSwitch: async () => ({ paused: false }),
    nowSeconds: () => NOW,
    ...over,
  };
}

test("entitlement routes: status, broken store 503, signup 501/400, paused", async () => {
  const ok = await handleEntitlementStatus(
    new Request("https://x/v1/entitlement/status"), deps());
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as { badge: string }).badge, "[Plus]");
  const broken = await handleEntitlementStatus(
    new Request("https://x/v1/entitlement/status"),
    deps({ store: { findByUserId: async () => { throw new Error("db"); } } }));
  assert.equal(broken.status, 503);
  const query = await handleEntitlementStatus(
    new Request("https://x/v1/entitlement/status?x=1"), deps());
  assert.equal(query.status, 400);
  const signup = await handlePlusSignup(
    new Request("https://x/v1/entitlement/plus/signup", {
      method: "POST", body: JSON.stringify({ plan: "plus" }),
    }), deps());
  assert.equal(signup.status, 501);
  const card = await handlePlusSignup(
    new Request("https://x/v1/entitlement/plus/signup", {
      method: "POST", body: JSON.stringify({ card: "x" }),
    }), deps());
  assert.equal(card.status, 400);
  const paused = await handleEntitlementStatus(
    new Request("https://x/v1/entitlement/status"),
    deps({ loadKillSwitch: async () => ({ paused: true }) }));
  assert.equal(paused.status, 503);
});

const HASH = "a".repeat(64);
const guest = (id: string, day = "2026-12-23", hash = HASH) =>
  ({ guest_key_hash: hash, request_id: id, day });

test("guest: exact 3 then refused, replay/conflict, no refund, rollover", () => {
  const q = new GuestQuotaState({ dailyRequests: 3, globalDailyRequests: 300 });
  assert.equal(q.reserve(guest("r1")).allowed, true);
  assert.equal(q.reserve(guest("r1")).allowed, true); // replay, no recount
  assert.equal(q.reserve(guest("r2")).allowed, true);
  q.complete(); // never refunds
  assert.equal(q.reserve(guest("r3")).allowed, true);
  const fourth = q.reserve(guest("r4"));
  assert.equal(fourth.allowed, false);
  const conflict = q.reserve(guest("r1", "2026-12-23", "b".repeat(64)));
  assert.equal(conflict.allowed, false);
  assert.equal(q.reserve(guest("r5", "2026-12-24")).allowed, true);
  // Raw identity/content fields refused whole.
  assert.equal(q.reserve({ ...guest("r6"), ip: "1.2.3.4" }).allowed, false);
});

test("guest config lower-only; pool-first burns no quota at $0", async () => {
  assert.equal(parseGuestQuotaConfig({ GUEST_QUOTA_DAILY_REQUESTS: "4" }), null);
  assert.equal(parseGuestQuotaConfig({ GUEST_QUOTA_DAILY_REQUESTS: "x" }), null);
  assert.equal(
    parseGuestQuotaConfig({ GUEST_QUOTA_DAILY_REQUESTS: "2" })?.dailyRequests, 2);
  let guestCalled = false;
  const refused = await authorizeGuestPoolRequest({
    poolUsdMicros: 0,
    reservePool: async () => ({ allowed: true, release: async () => {} }),
    reserveGuest: async () => {
      guestCalled = true;
      return { allowed: false, reason: "guest_quota_exhausted" };
    },
  });
  assert.equal(refused.allowed, false);
  assert.equal(guestCalled, false);
  let released = false;
  const guestRefused = await authorizeGuestPoolRequest({
    poolUsdMicros: 100,
    reservePool: async () => ({
      allowed: true, release: async () => { released = true; },
    }),
    reserveGuest: async () => ({ allowed: false, reason: "guest_quota_exhausted" }),
  });
  assert.equal(guestRefused.allowed, false);
  assert.equal(released, true);
});

test("alerts: pool 80/95/$0, cache exact-85, provider cap, malformed null", () => {
  const pool = (used: number, ceiling = 100) => alertsFromPoolStatus({
    daily_pool_micro_usd: ceiling, daily_cap_micro_usd: 1000,
    settled_micro_usd: used, reserved_micro_usd: 0,
  });
  assert.equal(pool(79)?.length, 0);
  assert.equal(pool(80)?.[0]?.kind, "pool_threshold_80");
  assert.equal(pool(95)?.[0]?.kind, "pool_threshold_95");
  assert.equal(pool(0, 0)?.[0]?.kind, "pool_exhausted");
  assert.equal(alertsFromPoolStatus({ prompt: "x" }), null);
  assert.equal(alertsFromCacheStats({
    turns: 5, input_tokens: 100, cached_tokens: 85,
  })?.length, 0);
  assert.equal(alertsFromCacheStats({
    turns: 5, input_tokens: 100, cached_tokens: 84,
  })?.[0]?.kind, "cache_hit_rate_low");
  assert.equal(alertsFromCacheStats({
    turns: 4, input_tokens: 100, cached_tokens: 0,
  })?.length, 0);
  assert.equal(alertsFromProviderCap({
    provider: "deepseek", cap_micro_usd: 100, spent_micro_usd: 101,
  })?.[0]?.severity, "critical");
  assert.equal(alertsFromProviderCap({
    provider: "deepseek", cap_micro_usd: 20_000_000, spent_micro_usd: 0,
  }), null);
  assert.equal(alertsFromProviderCap({
    provider: "unknown", cap_micro_usd: 100, spent_micro_usd: 0,
  }), null);
});

test("alert store: dedupe/resolve per source, critical gate, ack", () => {
  const store = new AlertStore();
  const crit = alertsFromProviderCap({
    provider: "fireworks", cap_micro_usd: 100, spent_micro_usd: 200,
  });
  store.observe("provider_fireworks", crit);
  store.observe("provider_fireworks", crit);
  assert.equal(store.list().length, 1);
  assert.equal(store.paidGateBlocked(), true);
  store.observe("provider_fireworks", null); // malformed reconciles nothing
  assert.equal(store.list().length, 1);
  assert.equal(store.ack("provider_fireworks:provider_cap_exceeded:fireworks", "hal", "seen"), true);
  assert.equal(store.paidGateBlocked(), false);
  store.observe("provider_fireworks", []);
  assert.equal(store.list().length, 0);
});

const ev = (over: Record<string, unknown> = {}) => ({
  event_id: "e1", request_id: "q1", scope: "user", kind: "reserve",
  funding: "paid", amount_usd_micros: 500, ceiling_usd_micros: 500,
  actual_usd_micros: null, day: "2026-12-23",
  provider_request_id: null, model: "m1", reason: null,
  ts: "2026-12-23T00:00:00Z", ...over,
});

test("ledger: pinned amounts, content refused, $10 bound, reconcile", () => {
  assert.ok(validateLedgerEvent(ev()));
  assert.equal(validateLedgerEvent(ev({ amount_usd_micros: 499 })), null);
  assert.equal(validateLedgerEvent(ev({ prompt: "x" })), null);
  assert.equal(validateLedgerEvent(ev({ day: "2026-02-30" })), null);
  assert.equal(validateLedgerEvent(ev({
    kind: "settle", amount_usd_micros: 20_000_000 - 500,
    actual_usd_micros: 20_000_000,
  })), null);
  const settle = ev({
    event_id: "e2", kind: "settle", amount_usd_micros: -200,
    actual_usd_micros: 300, provider_request_id: "p1",
  });
  const promo = ev({
    event_id: "e3", request_id: "q2", funding: "promo",
    amount_usd_micros: 0, ceiling_usd_micros: 0,
  });
  const promoSettle = ev({
    event_id: "e4", request_id: "q2", kind: "settle", funding: "promo",
    amount_usd_micros: 0, ceiling_usd_micros: 0, actual_usd_micros: 0,
  });
  const r = reconcileLedger(
    [settle, ev(), settle, promo, promoSettle], "2026-12-23");
  assert.equal(r.paidSettledMicros, 300);
  assert.deepEqual(r.discrepancies, []);
  const dup = reconcileLedger([ev(), ev({ event_id: "e9" })], "2026-12-23");
  assert.ok(dup.discrepancies.some((d) => d.startsWith("second_reserve")));
  assert.throws(() => reconcileLedger([ev({ day: "2026-02-30" })], "2026-12-23"));
});
