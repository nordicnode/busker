// Backend/CLI unlock alignment (Space93): same ledger summary yields
// same settled funds and pool on both surfaces. Cash+credits received.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createLedger } from "../../backend/src/ads/ledger.mjs";
import { evaluateSponsorUnlock } from "../../backend/src/ads/unlock.mjs";
import { evaluateUnlock } from "../src/busker/unlock.mjs";
test("backend and CLI pools agree", () => {
  const l = createLedger();
  const rows = [
    { entryId: "recon", kind: "reconciliation", amountMinor: 0, date: "2026-12-22" },
    { entryId: "cash", kind: "cash_received", amountMinor: 10000 },
    { entryId: "claw", kind: "fee_refund_clawback", amountMinor: 1000 },
    { entryId: "cred", kind: "credit_granted", amountMinor: 5000 },
    { entryId: "exp", kind: "credit_expired", amountMinor: 2000 },
    { entryId: "inf", kind: "inference_cost", amountMinor: 3000 },
    { entryId: "res", kind: "reserve_held", amountMinor: 1000 },
  ];
  for (const r of rows)
    assert.equal(l.append({ month: "2026-12", date: "2026-12-23", recordedBy: "hal", recordedAt: "2026-12-23", ...r }).ok, true);
  const summary = l.monthSummary("2026-12");
  const back = evaluateSponsorUnlock({ ledger: l, month: "2026-12", asOf: "2026-12-23",
    decision: { approvedBy: "mikey via hal", approvedAt: "2026-12-20", allowanceCapMinor: 20000 } });
  const cli = evaluateUnlock(summary, { asOf: "2026-12-23" });
  assert.equal(back.settledFundsMinor, cli.settledFundsMinor);
  assert.equal(back.poolMinor, 8000);
  assert.equal(cli.poolMinor, back.poolMinor);
});
