// Space93 CLI unlock selective landing tests (adapted to main).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { canSpendUnlock, createUnlockGate, evaluateUnlock, formatUnlockReport, runUnlock } from "../src/busker/unlock.mjs";
const DATE = "2026-12-23";
const snap = (over = {}) => ({ cashReceivedNetMinor: 9000, creditsGrantedMinor: 5000, creditsExpiredMinor: 2000,
  inferenceCostMinor: 3000, reserveHeldMinor: 1000, reconciledOn: "2026-12-22", varianceMinor: 0, ...over });
describe("cli unlock", () => {
  test("pool 0 default and non-settled counts $0", () => {
    assert.equal(evaluateUnlock(null, { asOf: DATE }).poolMinor, 0);
    const r = evaluateUnlock(snap({ cashReceivedNetMinor: 0, creditsGrantedMinor: 0, creditsExpiredMinor: 0,
      inferenceCostMinor: 0, reserveHeldMinor: 0, pledgedMinor: 999999, invoicedMinor: 999999 }), { asOf: DATE });
    assert.equal(r.poolMinor, 0);
    assert.equal(r.ignoredNonSettledMinor, 1999998);
  });
  test("settled cash + credits net aligned arithmetic", () => {
    const r = evaluateUnlock(snap(), { asOf: DATE });
    assert.equal(r.unlocked, true);
    assert.equal(r.settledFundsMinor, 12000);
    assert.equal(r.poolMinor, 8000);
  });
  test("fail-closed stale/unreconciled/double-credit/cap breach", () => {
    assert.equal(evaluateUnlock(snap(), { asOf: "2027-01-15" }).poolMinor, 0);
    assert.ok(evaluateUnlock(snap({ reconciledOn: null }), { asOf: DATE }).reasons.includes("not_reconciled"));
    assert.ok(evaluateUnlock(snap({ creditsMinor: 100, creditExpiresOn: "2027-01-01" }), { asOf: DATE }).reasons.includes("invalid_input"));
    assert.ok(evaluateUnlock(snap({ outOfPocketMinor: 1001 }), { asOf: DATE }).reasons.includes("out_of_pocket_cap_breached"));
  });
  test("canSpend + gate session spend cannot double-spend", () => {
    assert.equal(canSpendUnlock(snap(), 8001, { asOf: DATE }).allowed, false);
    const gate = createUnlockGate({ snapshot: snap(), asOf: DATE });
    assert.equal(gate.trySpend(5000).allowed, true);
    assert.equal(gate.trySpend(3001).allowed, false);
    assert.equal(gate.trySpend(3000).allowed, true);
    assert.equal(gate.evaluate().poolMinor, 0);
  });
  test("report + runner pool $0 default, no sponsor names", () => {
    assert.match(formatUnlockReport(evaluateUnlock(null, { asOf: DATE })), /Pool: \$0\.00/);
    let out = "";
    assert.equal(runUnlock(["--json"], { asOf: DATE, stdout: (s) => { out += s; } }), 0);
    assert.equal(JSON.parse(out).poolMinor, 0);
    assert.equal(runUnlock(["bogus"], { stderr: () => {} }), 2);
  });
});
