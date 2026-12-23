// Space93 unlock selective landing tests (adapted to main ledger).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createLedger } from "../src/ads/ledger.mjs";
import { createUnlockGate, evaluateSponsorUnlock, validateUnlockDecision } from "../src/ads/unlock.mjs";
const DATE = "2026-12-23";
const decision = { approvedBy: "mikey via hal", approvedAt: "2026-12-20", allowanceCapMinor: 20000 };
const entry = (over) => ({ month: "2026-12", date: DATE, recordedBy: "hal", recordedAt: DATE, ...over });
function ledgerWith(rows) {
  const l = createLedger();
  for (const r of rows) assert.equal(l.append(entry(r)).ok, true, JSON.stringify(r));
  return l;
}
const recon = { entryId: "recon", kind: "reconciliation", amountMinor: 0, date: "2026-12-22" };
describe("sponsor unlock gate", () => {
  test("default locked pool 0: no decision, no funds", () => {
    const l = ledgerWith([recon]);
    assert.equal(evaluateSponsorUnlock({ ledger: l, month: "2026-12", asOf: DATE }).poolMinor, 0);
    const r = evaluateSponsorUnlock({ ledger: l, month: "2026-12", asOf: DATE, decision });
    assert.deepEqual([r.unlocked, r.poolMinor, r.reason], [false, 0, "no_settled_funds"]);
  });
  test("settled cash + credits received, minus spend/reserve, capped", () => {
    const l = ledgerWith([recon,
      { entryId: "cash", kind: "cash_received", amountMinor: 10000 },
      { entryId: "claw", kind: "fee_refund_clawback", amountMinor: 1000 },
      { entryId: "cred", kind: "credit_granted", amountMinor: 5000 },
      { entryId: "exp", kind: "credit_expired", amountMinor: 2000 },
      { entryId: "inf", kind: "inference_cost", amountMinor: 3000 },
      { entryId: "res", kind: "reserve_held", amountMinor: 1000 },
      { entryId: "oop", kind: "out_of_pocket", amountMinor: 1000 },
      { entryId: "house", kind: "house_delivery", amountMinor: 0, served: 1, viewable: 1, clicked: 0 },
    ]);
    const r = evaluateSponsorUnlock({ ledger: l, month: "2026-12", asOf: DATE, decision });
    assert.equal(r.unlocked, true);
    assert.equal(r.settledFundsMinor, 12000); // 9000 cash net + 3000 credits net; oop/house add 0
    assert.equal(r.poolMinor, 8000);
    const capped = evaluateSponsorUnlock({ ledger: l, month: "2026-12", asOf: DATE, decision: { ...decision, allowanceCapMinor: 5000 } });
    assert.equal(capped.poolMinor, 5000);
  });
  test("fail-closed: unreconciled, variance, unverified, cap breach, expired decision", () => {
    const cash = { entryId: "cash", kind: "cash_received", amountMinor: 10000 };
    assert.equal(evaluateSponsorUnlock({ ledger: ledgerWith([cash]), month: "2026-12", asOf: DATE, decision }).reason, "not_reconciled");
    assert.equal(evaluateSponsorUnlock({ ledger: ledgerWith([cash, { ...recon, amountMinor: 5 }]), month: "2026-12", asOf: DATE, decision }).reason, "variance_nonzero");
    assert.equal(validateUnlockDecision({ ...decision, validUntil: "2026-12-22" }, DATE), "decision_expired");
    assert.equal(validateUnlockDecision({ ...decision, allowanceCapMinor: 0 }, DATE), "allowance_formula_undecided");
    assert.equal(validateUnlockDecision({ ...decision, terms: "x" }, DATE), "unknown_field:terms");
  });
  test("gate re-evaluates; clearing decision re-locks", () => {
    const l = ledgerWith([recon, { entryId: "cash", kind: "cash_received", amountMinor: 10000 }]);
    const gate = createUnlockGate({ ledger: l, decision });
    assert.equal(gate.evaluate("2026-12", { asOf: DATE }).poolMinor, 10000);
    gate.setDecision(null);
    assert.equal(gate.evaluate("2026-12", { asOf: DATE }).poolMinor, 0);
  });
});
