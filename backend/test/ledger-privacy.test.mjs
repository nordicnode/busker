// Open Books internal ledger privacy tests.
//
// Spec: ~/workspace/busker-ads/open-books-public-privacy.md (§1-§7,
// OB-P01..OB-P14) + open-books-privacy-tests.json allowlists, and
// sponsor-unlock-open-books.md §3 (append-only ledger, UNVERIFIED
// fail-closed, monthly close variance).
//
// Controlling decisions (2026-12-23):
// - Public Open Books is a Mikey decision; default internal-only
//   (Mikey + HAL). The public projection below is the MAXIMUM that may
//   be shown if publication is approved, never a launch default.
// - Busker never loses money: $10/month out-of-pocket hard cap;
//   fail-closed at $0 budget on missing/stale/unreconciled data.
// - House ads only at launch; zero revenue. Direct/affiliate/network
//   suppressed; no outreach/pricing.
//
// Two layers, mirroring receipt-security.test.mjs:
// 1. Spec harness implementing the allowlist projection + §5
//    aggregation/rounding/delay/small-number rules, so the privacy
//    contract is pinned even before/without a ledger module.
// 2. Real-module probe: if ../src/ads/ledger.mjs has landed, scan it
//    for network surface and check any exported public-field list is
//    a subset of the §2 allowlist. Skips cleanly when absent; the
//    harness layer is the contract the module must satisfy.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

// --- §2.1 public monthly allowlist (exhaustive) ---------------------
const PUBLIC_MONTHLY_FIELDS = Object.freeze([
  "month", "cash_received_net_usd", "credits_granted_usd",
  "credits_expired_usd", "inference_cost_usd",
  "hosting_domain_tools_usd", "fees_refunds_clawbacks_usd",
  "out_of_pocket_usd", "reserve_held_usd", "reserve_released_usd",
  "net_month_usd", "cumulative_net_usd",
  "paid_inference_budget_now_usd", "rung", "reconciled_on",
  "variance_usd", "zero_check",
]);

// §3 private annex + §4 never-collect: none of these may ever appear
// in a public projection, whatever the internal record contains.
const NEVER_PUBLIC_FIELDS = Object.freeze([
  "entry_id", "date", "exact_date", "amount_usd", "exact_amount_usd",
  "counterparty", "period", "source_doc", "source_doc_id", "notes",
  "budget_effect", "contracted_amount", "amount_paid", "cpm", "cpc",
  "ecpm", "rev_share", "refund_terms", "clawback_terms",
  "invoice_reference", "payment_reference", "sponsor_contact_name",
  "sponsor_contact_email", "bank_account_id", "stripe_account_id",
  "provider_account_id", "account_balance", "payout_date", "tax_id",
  "w9_w8_status", "home_address", "personal_address", "payment_card",
  "personal_income", "vendor_contract", "vendor_pricing_detail",
  "prospect_pipeline", "sponsor_shortlist_score",
  "pricing_anchor_under_negotiation",
  // never collect at all:
  "user_name", "user_email", "user_account_id", "install_id",
  "install_day_hash", "ip_address", "device_id", "advertising_id",
  "hashed_email", "hashed_phone", "prompt", "model_output",
  "file_path", "repo_name", "repo_remote", "code",
  "conversation_text", "per_user_ad_seen", "per_user_ad_clicked",
]);

const OUT_OF_POCKET_CAP_USD = 10;
const PUBLISH_DELAY_DAYS = 15;

// --- Spec harness: allowlist projection (§6) ------------------------
// Built by picking allowlisted fields, never by deleting private ones.
function roundPublicUsd(value, { preserveSign = false } = {}) {
  const whole = Math.round(value);
  // §5.3: rounding must never flip sign or hide a cap breach; if it
  // would, publish one decimal place for that field.
  if (preserveSign && value !== 0 && (whole === 0 ||
      Math.sign(whole) !== Math.sign(value))) {
    return Math.round(value * 10) / 10;
  }
  return whole;
}

function projectPublicMonth(record, {
  publicApproved = false, // Mikey decision; default internal-only
  today = null,           // ISO date, caller-supplied (no own clock)
} = {}) {
  if (!publicApproved) {
    return { published: false, reason: "public_not_approved_internal_only" };
  }
  // §6 fail-closed: variance != 0, UNVERIFIED entries, or stale data
  // publish no partial month; budget is $0.
  if (record.variance_usd !== 0 || record.has_unverified_entries ||
      record.stale) {
    return {
      published: false, reason: "not_reconciled_fail_closed",
      paid_inference_budget_now_usd: 0,
      notice: "current month not yet reconciled; " +
        "paid-inference budget $0",
    };
  }
  // §5.2 delay: closed month only, >= 15 days after month end.
  const [y, m] = record.month.split("-").map(Number);
  const monthEnd = Date.UTC(y, m, 0);
  const earliest = monthEnd + PUBLISH_DELAY_DAYS * 86_400_000;
  if (!today || Date.parse(`${today}T00:00:00Z`) < earliest) {
    return { published: false, reason: "publish_delay_not_met" };
  }
  const out = {};
  for (const field of PUBLIC_MONTHLY_FIELDS) {
    if (!(field in record)) continue;
    out[field] = field.endsWith("_usd") && field !== "variance_usd"
      ? roundPublicUsd(record[field],
          { preserveSign: field === "net_month_usd" })
      : record[field];
  }
  // §5.3/OB-P06: cap breach is flagged, never rounded away.
  if (record.out_of_pocket_usd > OUT_OF_POCKET_CAP_USD) {
    // Exact amount: even cent-rounding would hide a $10.004 breach.
    out.out_of_pocket_usd = record.out_of_pocket_usd;
    out.cap_breach = true;
    out.paid_inference_budget_now_usd = 0;
  }
  return { published: true, summary: out };
}

// §5.4 delivery counters: separate, 3 sig figs, <1,000 banded.
function publicFlightCounters({ served, viewable, clicked }) {
  const band = (n) => (n < 1000 ? "<1,000"
    : Number(n.toPrecision(3)));
  return {
    served_total: band(served),
    viewable_total: band(viewable),
    clicked_total: band(clicked),
  };
}

// §4: never-collect data must not enter the ledger at all; an entry
// carrying it is rejected, and notes are never exported regardless.
const NEVER_COLLECT = new Set(NEVER_PUBLIC_FIELDS.slice(39));
function validateLedgerEntry(entry) {
  const reasons = [];
  for (const key of Object.keys(entry)) {
    if (NEVER_COLLECT.has(key)) reasons.push(`never_collect:${key}`);
  }
  if (typeof entry.notes === "string" &&
      /@|\/home\/|prompt/i.test(entry.notes)) {
    reasons.push("notes_contains_sensitive_text");
  }
  return { ok: reasons.length === 0, reasons };
}

const closedMonth = {
  month: "2026-12", cash_received_net_usd: 0, credits_granted_usd: 0,
  credits_expired_usd: 0, inference_cost_usd: 0,
  hosting_domain_tools_usd: 4.2, fees_refunds_clawbacks_usd: 0,
  out_of_pocket_usd: 4.2, reserve_held_usd: 0, reserve_released_usd: 0,
  net_month_usd: -4.2, cumulative_net_usd: -4.2,
  paid_inference_budget_now_usd: 0, rung: 0,
  reconciled_on: "2027-01-05", variance_usd: 0,
  zero_check: "checked, $0 activity",
  // private annex riding along in the internal record:
  entry_id: "OB-2026-12-001", date: "2026-12-14",
  amount_usd: -4.2, counterparty: "Mikey", source_doc: "receipt-1",
  notes: "domain renewal", cpm: 12.5, rev_share: 0.7,
  sponsor_contact_email: "ads@example-sponsor.test",
  stripe_account_id: "acct_secret", tax_id: "12-3456789",
  install_day_hash: "deadbeef", prompt: "secret prompt text",
  brand_new_field: "must not leak",
};
const approved = { publicApproved: true, today: "2027-01-20" };

describe("internal-only default (OB-P14)", () => {
  test("no Mikey public decision -> nothing published", () => {
    const r = projectPublicMonth(closedMonth, { today: "2027-01-20" });
    assert.equal(r.published, false);
    assert.equal(r.reason, "public_not_approved_internal_only");
    assert.equal(r.summary, undefined);
  });
});

describe("allowlist projection (OB-P01, OB-P02, OB-P04, OB-P11)", () => {
  test("output contains only §2 fields; private/never fields absent", () => {
    const { published, summary } =
      projectPublicMonth(closedMonth, approved);
    assert.equal(published, true);
    for (const key of Object.keys(summary)) {
      assert.ok(PUBLIC_MONTHLY_FIELDS.includes(key) ||
        key === "cap_breach", `extra public field: ${key}`);
    }
    for (const field of NEVER_PUBLIC_FIELDS) {
      assert.ok(!(field in summary), `leaked field: ${field}`);
    }
    assert.ok(!("brand_new_field" in summary),
      "new fields start private");
    const text = JSON.stringify(summary);
    for (const secret of ["acct_secret", "12-3456789", "deadbeef",
        "secret prompt", "example-sponsor", "receipt-1",
        "domain renewal", "12.5", "0.7"]) {
      assert.ok(!text.includes(secret), `leaked value: ${secret}`);
    }
  });

  test("monthly unit only: no daily series, no tag/country splits", () => {
    const { summary } = projectPublicMonth({
      ...closedMonth,
      daily: [{ date: "2026-12-01", cash_received_net_usd: 5 }],
      by_country: { US: 5 }, by_tag: { "lang:en": 5 },
      active_users: 1234,
    }, approved);
    for (const key of ["daily", "by_country", "by_tag",
        "active_users"]) {
      assert.ok(!(key in summary), `leaked breakdown: ${key}`);
    }
    assert.equal(summary.month, "2026-12");
  });

  test("zero month is explicit, not omitted (OB-P12)", () => {
    const { summary } = projectPublicMonth(closedMonth, approved);
    assert.equal(summary.cash_received_net_usd, 0);
    assert.equal(summary.zero_check, "checked, $0 activity");
    assert.equal(summary.paid_inference_budget_now_usd, 0);
  });
});

describe("rounding, cap, delay (§5; OB-P05, OB-P06)", () => {
  test("whole dollars; net sign never flipped by rounding", () => {
    const { summary } = projectPublicMonth({
      ...closedMonth, net_month_usd: -0.4,
      hosting_domain_tools_usd: 4.6,
    }, approved);
    assert.equal(summary.net_month_usd, -0.4);
    assert.equal(summary.hosting_domain_tools_usd, 5);
  });

  test("out-of-pocket $10.004 breach not hidden; budget $0", () => {
    const { summary } = projectPublicMonth({
      ...closedMonth, out_of_pocket_usd: 10.004,
      paid_inference_budget_now_usd: 25,
    }, approved);
    assert.equal(summary.cap_breach, true);
    assert.ok(summary.out_of_pocket_usd > 10);
    assert.equal(summary.paid_inference_budget_now_usd, 0);
  });

  test("publish delay: <15 days after month end withheld", () => {
    const early = projectPublicMonth(closedMonth,
      { publicApproved: true, today: "2027-01-10" });
    assert.equal(early.published, false);
    assert.equal(early.reason, "publish_delay_not_met");
    const ok = projectPublicMonth(closedMonth,
      { publicApproved: true, today: "2027-01-15" });
    assert.equal(ok.published, true);
  });
});

describe("fail-closed export (OB-P07, OB-P08)", () => {
  test("variance != 0: no partial month, budget $0", () => {
    const r = projectPublicMonth(
      { ...closedMonth, variance_usd: 3.17 }, approved);
    assert.equal(r.published, false);
    assert.equal(r.paid_inference_budget_now_usd, 0);
    assert.match(r.notice, /not yet reconciled/);
    assert.ok(!JSON.stringify(r).includes("3.17"),
      "unexplained variance detail stays private");
  });

  test("UNVERIFIED or stale data: month withheld, budget $0", () => {
    for (const patch of [{ has_unverified_entries: true },
        { stale: true }]) {
      const r = projectPublicMonth({ ...closedMonth, ...patch },
        approved);
      assert.equal(r.published, false);
      assert.equal(r.paid_inference_budget_now_usd, 0);
    }
  });
});

describe("sponsor disclosure + small numbers (§2.2, §5.4; OB-P03, OB-P09)", () => {
  test("flight counters separate, <1,000 banded, 3 sig figs above", () => {
    assert.deepEqual(
      publicFlightCounters({ served: 900, viewable: 640, clicked: 12 }),
      { served_total: "<1,000", viewable_total: "<1,000",
        clicked_total: "<1,000" });
    assert.deepEqual(
      publicFlightCounters(
        { served: 123456, viewable: 54321, clicked: 1234 }),
      { served_total: 123000, viewable_total: 54300,
        clicked_total: 1230 });
  });

  test("amount paid / confidential terms never in projection", () => {
    const { summary } = projectPublicMonth({
      ...closedMonth, cash_received_net_usd: 250.4,
      amount_paid: 250.4, contracted_amount: 300, ecpm: 9.99,
      sponsor_company_name: "Unnamed Sponsor Co",
    }, approved);
    // Combined revenue line only; no per-sponsor split or terms.
    assert.equal(summary.cash_received_net_usd, 250);
    const text = JSON.stringify(summary);
    for (const leak of ["amount_paid", "contracted_amount", "ecpm",
        "9.99", "Unnamed Sponsor Co"]) {
      assert.ok(!text.includes(leak), `leaked: ${leak}`);
    }
  });
});

describe("never-collect entries (§4; OB-P11)", () => {
  test("user/content fields rejected at entry, not just export", () => {
    const base = { entry_id: "OB-2026-12-002", date: "2026-12-20",
      type: "zero_check", amount_usd: 0, counterparty: "Mikey",
      source_doc: "check-1" };
    assert.equal(validateLedgerEntry(base).ok, true);
    for (const field of ["prompt", "user_email", "install_day_hash",
        "ip_address", "repo_remote", "hashed_email",
        "per_user_ad_clicked"]) {
      const r = validateLedgerEntry({ ...base, [field]: "x" });
      assert.equal(r.ok, false, field);
      assert.ok(r.reasons.includes(`never_collect:${field}`));
    }
    const noted = validateLedgerEntry(
      { ...base, notes: "refund for user a@b.test /home/mikey/x" });
    assert.equal(noted.ok, false);
  });

  test("restatement keeps original figure visible (OB-P10)", () => {
    const changelog = [];
    const publish = (summary, note) => changelog.push(
      { month: summary.month, cash: summary.cash_received_net_usd,
        note });
    publish(projectPublicMonth(
      { ...closedMonth, cash_received_net_usd: 100 }, approved).summary,
      "original");
    publish(projectPublicMonth(
      { ...closedMonth, cash_received_net_usd: 80 }, approved).summary,
      "restated 2027-02-01: refund");
    assert.equal(changelog.length, 2);
    assert.equal(changelog[0].cash, 100);
    assert.match(changelog[1].note, /restated/);
  });
});

describe("real ledger module (ledger.mjs)", () => {
  const moduleUrl = new URL("../src/ads/ledger.mjs", import.meta.url);
  const present = existsSync(moduleUrl);
  const skip = !present && "ledger.mjs not landed yet";
  // camelCase module fields -> §2.1 snake_case allowlist (+ cap line).
  const CAMEL_TO_PUBLIC = {
    month: "month", cashReceivedNetUsd: "cash_received_net_usd",
    creditsGrantedUsd: "credits_granted_usd",
    creditsExpiredUsd: "credits_expired_usd",
    inferenceCostUsd: "inference_cost_usd",
    hostingDomainToolsUsd: "hosting_domain_tools_usd",
    feesRefundsClawbacksUsd: "fees_refunds_clawbacks_usd",
    outOfPocketUsd: "out_of_pocket_usd",
    outOfPocketCapUsd: "out_of_pocket_usd", // "cap $10" annotation
    reserveHeldUsd: "reserve_held_usd",
    reserveReleasedUsd: "reserve_released_usd",
    netMonthUsd: "net_month_usd",
    cumulativeNetUsd: "cumulative_net_usd",
    paidInferenceBudgetNowUsd: "paid_inference_budget_now_usd",
    rung: "rung", reconciledOn: "reconciled_on",
    varianceUsd: "variance_usd", zeroCheck: "zero_check",
  };
  const entry = (patch = {}) => ({
    entryId: "OB-2026-12-001", month: "2026-12", date: "2026-12-14",
    kind: "out_of_pocket", amountMinor: 420, counterparty: "Mikey",
    externalRef: "receipt-1", recordedBy: "hal",
    recordedAt: "2026-12-14T00:00:00Z", ...patch,
  });
  const reconciled = async () => {
    const { createLedger } = await import(moduleUrl.href);
    const ledger = createLedger();
    assert.equal(ledger.append(entry()).ok, true);
    assert.equal(ledger.append(entry({
      entryId: "OB-2026-12-002", kind: "reconciliation",
      amountMinor: 0, date: "2026-12-31", externalRef: "close-1",
    })).ok, true);
    return ledger;
  };
  const mikey = { publicApprovedBy: "mikey",
    publicApprovedAt: "2027-01-06", asOf: "2027-01-20" };

  test("no network surface; public fields exactly the §2 allowlist",
    { skip }, async () => {
      const source = readFileSync(moduleUrl, "utf8");
      assert.ok(!/fetch\(|node:http|node:net|node:dns|WebSocket/
        .test(source), "ledger must not reach the network");
      const { PUBLIC_MONTH_FIELDS, PUBLIC_DELAY_DAYS,
        OUT_OF_POCKET_CAP_MINOR } = await import(moduleUrl.href);
      assert.equal(PUBLIC_DELAY_DAYS, 15);
      assert.equal(OUT_OF_POCKET_CAP_MINOR, 1000);
      for (const field of PUBLIC_MONTH_FIELDS) {
        assert.ok(field in CAMEL_TO_PUBLIC,
          `non-allowlisted public field: ${field}`);
        assert.ok(PUBLIC_MONTHLY_FIELDS.includes(
          CAMEL_TO_PUBLIC[field]));
      }
    });

  test("public summary blocked until Mikey decision (OB-P14)",
    { skip }, async () => {
      const ledger = await reconciled();
      // Note: module checks a decision was recorded, not who made
      // it; host must supply Mikey's recorded decision only.
      for (const opts of [{}, { asOf: "2027-01-20" },
          { publicApprovedBy: "mikey", asOf: "2027-01-20" }]) {
        const r = ledger.publicSummary("2026-12", opts);
        assert.equal(r.ok, false);
        assert.equal(r.reason,
          "public_fields_mikey_decision_pending");
        assert.equal(r.summary, undefined);
      }
    });

  test("approved projection: allowlist keys only, no annex leak",
    { skip }, async () => {
      const ledger = await reconciled();
      const r = ledger.publicSummary("2026-12", mikey);
      assert.equal(r.ok, true);
      for (const key of Object.keys(r.summary)) {
        assert.ok(key in CAMEL_TO_PUBLIC, `extra field: ${key}`);
      }
      const text = JSON.stringify(r.summary);
      for (const leak of ["Mikey", "receipt-1", "OB-2026",
          "counterparty", "externalRef", "amountMinor", "notes"]) {
        assert.ok(!text.includes(leak), `leaked: ${leak}`);
      }
      assert.equal(r.summary.cashReceivedNetUsd, 0);
      assert.equal(r.summary.paidInferenceBudgetNowUsd, 0);
      assert.equal(r.summary.outOfPocketCapUsd, 10);
    });

  test("delay + fail-closed: early, unverified, variance withheld",
    { skip }, async () => {
      const ledger = await reconciled();
      assert.equal(ledger.publicSummary("2026-12",
        { ...mikey, asOf: "2027-01-10" }).reason,
        "month_not_closed_or_delay");
      const { createLedger } = await import(moduleUrl.href);
      const unverified = createLedger({ entries: [
        entry({ status: "unverified" }),
        entry({ entryId: "OB-2026-12-002", kind: "reconciliation",
          amountMinor: 0, date: "2026-12-31",
          externalRef: "close-1" }),
      ] });
      assert.equal(unverified.publicSummary("2026-12", mikey).reason,
        "not_reconciled_fail_closed");
      assert.equal(
        unverified.paidInferenceBudget("2026-12").budgetMinor, 0);
      const variance = createLedger({ entries: [
        entry(),
        entry({ entryId: "OB-2026-12-002", kind: "reconciliation",
          amountMinor: 317, date: "2026-12-31",
          externalRef: "close-1" }),
      ] });
      assert.equal(variance.publicSummary("2026-12", mikey).ok, false);
      assert.equal(
        variance.paidInferenceBudget("2026-12").budgetMinor, 0);
    });

  test("never-collect + suppressed revenue refused at append",
    { skip }, async () => {
      const { createLedger, SUPPRESSED_REVENUE_KINDS } =
        await import(moduleUrl.href);
      const ledger = createLedger();
      for (const patch of [
        { prompt: "secret" }, { install_day_hash: "abc" },
        { notes: "user a@b.test" }, { notes: "/home/mikey/repo" },
        { brandNewField: 1 },
      ]) {
        assert.equal(ledger.append(entry(patch)).ok, false,
          JSON.stringify(patch));
      }
      for (const kind of SUPPRESSED_REVENUE_KINDS) {
        assert.equal(ledger.append(entry({ kind })).ok, false, kind);
      }
      assert.equal(ledger.entries().length, 0);
      // House delivery records counters, contributes $0 revenue.
      assert.equal(ledger.append(entry({
        kind: "house_delivery", amountMinor: 0,
        served: 10, viewable: 6, clicked: 1,
      })).ok, true);
      const s = ledger.monthSummary("2026-12");
      assert.equal(s.revenueMinor, 0);
      assert.deepEqual(s.houseDelivery,
        { served: 10, viewable: 6, clicked: 1 });
    });
});
