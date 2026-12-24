import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluatePaidPool, validatePoolClaimText } from "../src/busker/pool-gate.mjs";
import { evaluateCreditsGrant, validateCreditsClaimText } from "../src/busker/credits-gate.mjs";
import { evaluateHouseAd, validateHouseClaimText } from "../src/busker/house-ad-gate.mjs";

const pool = { day: "2026-12-23", today: "2026-12-23", tier: "free",
  paused: false, sponsorPaidReceived: true, poolUsdMicros: 500_000,
  revenueReceivedMicros: 800_000, creditsReceivedMicros: 0,
  infraMicros: 100_000, activeFreeUsersSource: "server" };
test("pool funded by received allowed, spend never authorized", () => {
  const r = evaluatePaidPool(pool);
  assert.equal(r.allowed, true); assert.equal(r.spendAuthorized, false);
});
test("pool prospective sponsor denied $0 fallback", () => {
  const r = evaluatePaidPool({ ...pool, sponsorPaidReceived: "false" });
  assert.equal(r.allowed, false); assert.equal(r.poolUsdMicros, 0);
  assert.equal(r.fallback, "promo_or_byok");
});
test("pool exceeding received denied", () =>
  assert.equal(evaluatePaidPool({ ...pool, revenueReceivedMicros: 100 }).allowed, false));
test("pool stale day, cap, client share, paused, plus denied", () => {
  for (const p of [{ day: "2026-12-22" }, { poolUsdMicros: 1_000_001 },
    { activeFreeUsersSource: "client" }, { paused: true }, { tier: "plus" },
    { poolUsdMicros: 1.5 }, { day: "2026-02-30", today: "2026-02-30" }])
    assert.equal(evaluatePaidPool({ ...pool, ...p }).allowed, false, JSON.stringify(p));
});
test("pool throwing getter and junk denied", () => {
  assert.equal(evaluatePaidPool(null).allowed, false);
  assert.equal(evaluatePaidPool({ get day() { throw new Error("x"); } }).allowed, false);
});
test("pool claim text", () => {
  assert.equal(validatePoolClaimText("Funded by revenue already received.").ok, true);
  assert.equal(validatePoolClaimText("Unlimited free forever, received.").ok, false);
  assert.equal(validatePoolClaimText("Paid pool is open.").ok, false);
});

const grant = { provider: "lab-x", amountMicros: 250_000, received: true,
  expiresDay: "2027-01-31", cashValue: false, transferable: false,
  termsReviewed: true, overagePossible: false, hardCap: true };
test("credits received spendable with disclosure", () => {
  const r = evaluateCreditsGrant(grant, "2026-12-23");
  assert.equal(r.spendableMicros, 250_000);
  assert.match(r.disclosure, /no cash value/); assert.equal(r.spendAuthorized, false);
});
test("credits prospective/unknown-expiry/expired spend $0", () => {
  for (const p of [{ received: false }, { expiresDay: null },
    { expiresDay: "2026-12-22" }, { cashValue: true },
    { termsReviewed: false }, { overagePossible: true, hardCap: false },
    { amountMicros: 1e308 }, { spendAuthorized: true }])
    assert.equal(evaluateCreditsGrant({ ...grant, ...p }, "2026-12-23")
      .spendableMicros, 0, JSON.stringify(p));
});
test("credits claim text", () => {
  assert.equal(validateCreditsClaimText("Credits, no cash value, expire Jan.").ok, true);
  assert.equal(validateCreditsClaimText("Cash credits, expire Jan.").ok, false);
});

const creative = { kind: "house", label: "House ad", revenueMicros: 0,
  sponsorPaid: false, destination: "https://busker.example/x",
  headline: "Try the Godot pack" };
const ctx = { tier: "free", turn: 5, shownToday: 0, paused: false,
  signals: { lang: "gdscript", prompt: "secret code" } };
test("house eligible, placeholder serves nothing, tags coarse only", () => {
  const r = evaluateHouseAd(creative, ctx);
  assert.equal(r.eligible, true); assert.equal(r.servable, false);
  assert.equal(r.revenueMicros, 0); assert.equal(r.isSponsor, false);
  assert.equal(JSON.stringify(r.tags).includes("secret"), false);
});
test("house real destination still serving disabled", () =>
  assert.equal(evaluateHouseAd({ ...creative,
    destination: "https://example.com/x" }, ctx).reason, "serving_disabled"));
test("house revenue/sponsor/label/tier/turn/cap denied", () => {
  for (const [c, x] of [[{ revenueMicros: 1 }, {}], [{ sponsorPaid: true }, {}],
    [{ label: "Sponsored" }, {}], [{ kind: "sponsor" }, {}],
    [{}, { tier: "plus" }], [{}, { turn: 3 }], [{}, { shownToday: 6 }],
    [{}, { paused: true }], [{ headline: "bad\u0007" }, {}]])
    assert.equal(evaluateHouseAd({ ...creative, ...c }, { ...ctx, ...x })
      .eligible, false);
});
test("house claim text", () => {
  assert.equal(validateHouseClaimText("House ad: try Godot.").ok, true);
  assert.equal(validateHouseClaimText("House ad, sponsor revenue.").ok, false);
});
