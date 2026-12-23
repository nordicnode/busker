import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SPONSOR_UNLOCK_LOCKED_EXAMPLE, sponsorUnlocked, validateSponsorUnlock,
} from "../src/sponsor-unlock.ts";
import {
  alertKey, alertLevel, parseGrant, scanGrants, spendableCreditCents,
} from "../src/credits-expiry.ts";
import {
  OpenBooksCsvError, generateLedgerCsv, generateLedgerRows,
} from "../src/open-books-csv.ts";
import { LEDGER_GENESIS, LEDGER_HEADER, validateLedger } from "../src/open-books-ledger.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const clone = (v: any) => JSON.parse(JSON.stringify(v));
const has = (cfg: unknown, prefix: string) =>
  validateSponsorUnlock(cfg).errors.some((e) => e.startsWith(prefix));
function unlockable() {
  const cfg = clone(SPONSOR_UNLOCK_LOCKED_EXAMPLE);
  cfg.requested_enabled = true;
  Object.assign(cfg.pricing, { price_status: "set", amount_cents: 5000 });
  Object.assign(cfg.funds, { payment_status: "received_cleared",
    revenue_received_cents: 5000, clawback_reserve_cents: 1000,
    paid_pool_cents: 4000, balances_as_of: "2026-12-23" });
  return cfg;
}

test("unlock: locked default valid, funded flat unlocks", () => {
  assert.deepEqual(validateSponsorUnlock(SPONSOR_UNLOCK_LOCKED_EXAMPLE).errors, []);
  assert.equal(sponsorUnlocked(SPONSOR_UNLOCK_LOCKED_EXAMPLE), false);
  assert.deepEqual(validateSponsorUnlock(unlockable()).errors, []);
  assert.equal(sponsorUnlocked(unlockable()), true);
  assert.equal(sponsorUnlocked(null), false);
});

test("unlock: nothing/pending/refunded/TBD cannot unlock, pool $0", () => {
  let cfg = unlockable();
  Object.assign(cfg.funds, { revenue_received_cents: 0,
    clawback_reserve_cents: 0, paid_pool_cents: 0 });
  assert.ok(has(cfg, "unlock:nothing_received"));
  cfg = clone(SPONSOR_UNLOCK_LOCKED_EXAMPLE);
  cfg.funds.paid_pool_cents = 1;
  assert.ok(has(cfg, "zero_loss:pool_must_be_0"));
  for (const status of ["pending", "refunded", "chargeback", "none"]) {
    cfg = unlockable(); cfg.funds.payment_status = status;
    assert.ok(has(cfg, "unlock:payment"), status);
  }
  cfg = unlockable();
  Object.assign(cfg.pricing, { price_status: "TBD", amount_cents: null });
  assert.ok(has(cfg, "unlock:price_TBD"));
  cfg.pricing.amount_cents = 5000;
  assert.ok(has(cfg, "pricing:amount_must_be_null_while_TBD"));
});

test("unlock: CPM/CPC, pool bounds, reserve, cap, separation", () => {
  for (const model of ["cpm", "CPC", "cpa", "per_impression", "per_click"]) {
    const cfg = unlockable(); cfg.pricing.model = model;
    assert.ok(has(cfg, "pricing:cpm_cpc_rejected"), model);
  }
  let cfg = unlockable(); cfg.funds.paid_pool_cents = 4001;
  assert.ok(has(cfg, "zero_loss:pool_exceeds_received"));
  cfg = unlockable();
  Object.assign(cfg.funds, { credits_received_cents: 1000, paid_pool_cents: 5000 });
  assert.deepEqual(validateSponsorUnlock(cfg).errors, []);
  cfg = unlockable();
  Object.assign(cfg.funds, { clawback_reserve_cents: 999, paid_pool_cents: 4001 });
  assert.ok(has(cfg, "unlock:clawback_reserve_below_20pct"));
  cfg = unlockable(); cfg.funds.monthly_out_of_pocket_cap_cents = 1001;
  assert.ok(has(cfg, "zero_loss:out_of_pocket_cap_over_10"));
  cfg = unlockable(); cfg.funds.out_of_pocket_pool_contribution_cents = 1;
  assert.ok(has(cfg, "zero_loss:pool_paid_only_from_received"));
  cfg = unlockable(); cfg.sponsor.email = "x@example.com";
  assert.ok(has(cfg, "forbidden_personal_field"));
  cfg = unlockable(); cfg.separation.copy_in_code = true;
  assert.ok(has(cfg, "separation:copy_in_code"));
  cfg = unlockable(); cfg.requested_enabled = "yes";
  assert.ok(has(cfg, "requested_enabled:must_be_bool"));
  assert.equal(sponsorUnlocked(cfg), false);
});

const TODAY = "2026-12-23";
const grant = (kw: Record<string, unknown> = {}) => parseGrant({
  grant_id: "g1", provider: "vendor-a", face_cents: 100000,
  remaining_cents: 40000, received_on: "2026-01-01",
  expires_on: "2027-12-23", ...kw });

test("expiry: thresholds and fail-closed spendable", () => {
  assert.equal(alertLevel(grant(), TODAY), "OK");
  assert.equal(alertLevel(grant({ expires_on: "2027-03-23" }), TODAY), "NOTICE");
  assert.equal(alertLevel(grant({ expires_on: "2027-01-22" }), TODAY), "WARNING");
  assert.equal(alertLevel(grant({ expires_on: "2026-12-30" }), TODAY), "CRITICAL");
  assert.equal(alertLevel(grant({ expires_on: "2026-12-22" }), TODAY), "EXPIRED");
  assert.equal(alertLevel(grant({ expires_on: null }), TODAY), "UNKNOWN_DATA");
  assert.equal(spendableCreditCents(grant({ expires_on: null }), TODAY), 0);
  assert.equal(spendableCreditCents(grant(), TODAY), 40000);
  assert.equal(alertLevel(grant({ remaining_cents: 0, expires_on: null }), TODAY), "OK");
});

test("expiry: strict parse and scan dedupe/escalation", () => {
  for (const kw of [{ email: "a@example.com" }, { remaining_cents: true },
    { remaining_cents: -1 }, { remaining_cents: 100001 },
    { provider: "a@example.com" }, { expires_on: "2025-12-31" },
    { expires_on: "23-12-2026" }]) {
    assert.throws(() => grant(kw), Error, JSON.stringify(kw));
  }
  const grants = [grant({ grant_id: "far" }),
    grant({ grant_id: "soon", expires_on: "2026-12-30", remaining_cents: 1000 }),
    grant({ grant_id: "gone", expires_on: "2026-12-01", remaining_cents: 2000 }),
    grant({ grant_id: "mystery", expires_on: null, remaining_cents: 3000 })];
  const { alerts, summary } = scanGrants(grants, TODAY);
  assert.deepEqual(alerts.map((a) => a.grantId), ["mystery", "gone", "soon"]);
  assert.equal(summary.spendableCents, 41000);
  assert.equal(summary.expiredUnspentCents, 2000);
  assert.equal(summary.unknownDataCents, 3000);
  assert.deepEqual(scanGrants(grants, TODAY, alerts.map((a) => a.key)).alerts, []);
  const warn = grant({ grant_id: "esc", expires_on: "2027-01-22" });
  const esc = scanGrants([warn], "2027-01-16", [alertKey(warn, "WARNING")]);
  assert.equal(esc.alerts[0]?.level, "CRITICAL");
});

const entry = (kw: Record<string, unknown> = {}) => ({
  date: "2026-12-01", entry_id: "e1", kind: "revenue",
  category: "sponsor_flat", amount_cents: 5000,
  counterparty_class: "sponsor", memo_code: "received", ...kw });

test("csv: empty honest zero, chain validates, deterministic", () => {
  assert.equal(generateLedgerCsv([]), `${LEDGER_HEADER.join(",")}\n`);
  const rows = generateLedgerRows([entry(),
    entry({ date: "2026-12-02", entry_id: "e2", kind: "reserve",
      amount_cents: 1000, memo_code: "clawback_reserve" }),
    entry({ date: "2026-12-03", entry_id: "e3", kind: "pool_allocation",
      amount_cents: 3000, memo_code: "pool" })]);
  assert.equal(rows[0]?.prev_hash, LEDGER_GENESIS);
  assert.equal(rows[1]?.prev_hash, rows[0]?.entry_hash);
  assert.equal(validateLedger(rows).poolAvailableCents, 3000);
  assert.equal(generateLedgerCsv({ entries: [entry()] }),
    generateLedgerCsv([entry()]));
});

test("csv: zero-loss, cap, personal/free-text/bad inputs fail closed", () => {
  for (const bad of [
    [entry({ kind: "pool_spend", amount_cents: 1 })],
    [entry({ kind: "cost", amount_cents: 1001, counterparty_class: "infra" })],
    [entry({ email: "jane@example.com" })],
    [entry({ category: "Jane Doe" })],
    [entry({ amount_cents: 0 })], [entry({ amount_cents: 12.5 })],
    [entry(), entry({ date: "2026-12-02" })],
    {}, { entries: [], extra: 1 }, "x", 42, [42],
  ]) {
    assert.throws(() => generateLedgerCsv(bad), OpenBooksCsvError);
  }
});
