// State-law + legal-router + EU gates. Repo-native tests for
// nordicnode008@gmail.com's 2026-12-23 reports (state 14,898 B
// ok61; router 24,362 B ok105; EU 15,349 B sha256 383425ab...,
// ok68). Exact pastes never arrived HAL-side.

import assert from "node:assert/strict";
import test from "node:test";

import { assessEuLaunch, isEuEeaCountry } from "../src/busker/eu-gate.mjs";
import { routeLegal } from "../src/busker/legal-router.mjs";
import { assessStateLaw } from "../src/busker/state-law-gate.mjs";

function stateInput(overrides = {}) {
  return {
    state: "CA", consumersInState: 150_000,
    sellsOrShares: false, targetedAds: false, sensitiveData: false,
    rights: {
      access: true, delete: true, correct: true,
      optOutSaleShare: true, optOutTargeted: true,
      optOutProfiling: true, appeal: true,
    },
    gpcHonoured: true, privacyNotice: true,
    dataMinimisation: true, processorContracts: true,
    ...overrides,
  };
}

test("state: applicable CA record ready for review, never launch-authorized", () => {
  const out = assessStateLaw(stateInput());
  assert.equal(out.applicability, "applicable");
  assert.equal(out.law, "CCPA/CPRA");
  assert.deepEqual(out.blockers, []);
  assert.equal(out.readyForReview, true);
  assert.equal(out.launchAuthorized, false);
});

test("state: sale/share and targeted ads are hard blockers at any volume", () => {
  for (const bad of [{ sellsOrShares: true }, { sellsOrShares: undefined },
    { targetedAds: true }, { targetedAds: "no" }]) {
    const out = assessStateLaw(stateInput({ consumersInState: 0, ...bad }));
    assert.equal(out.readyForReview, false);
    assert.ok(out.blockers.length > 0);
  }
});

test("state: unknown volume fails closed, below threshold is not applicable", () => {
  assert.equal(assessStateLaw(stateInput({ consumersInState: undefined })).applicability, "unknown");
  assert.equal(assessStateLaw(stateInput({ consumersInState: 1.5 })).applicability, "unknown");
  const below = assessStateLaw(stateInput({ consumersInState: 10 }));
  assert.equal(below.applicability, "below_threshold");
  assert.equal(below.readyForReview, true);
});

test("state: no registered law still enforces baseline invariants", () => {
  const out = assessStateLaw(stateInput({ state: "WY", consumersInState: 999_999 }));
  assert.equal(out.applicability, "no_registered_law");
  assert.equal(assessStateLaw(stateInput({ state: "WY", privacyNotice: false })).readyForReview, false);
});

test("state: applicable law requires rights, GPC and sensitive handling", () => {
  const co = assessStateLaw(stateInput({
    state: "CO", gpcHonoured: false, sensitiveData: true,
    rights: { access: true, delete: true, correct: true, optOutSaleShare: true, optOutTargeted: true, optOutProfiling: true },
  }));
  assert.ok(co.blockers.includes("gpc_not_honoured"));
  assert.ok(co.blockers.includes("right_missing_appeal"));
  assert.ok(co.blockers.includes("sensitive_consent_missing"));
  const ca = assessStateLaw(stateInput({ sensitiveData: true }));
  assert.ok(ca.blockers.includes("sensitive_limit_missing"));
  assert.equal(assessStateLaw(stateInput({ sensitiveData: undefined })).readyForReview, false);
});

test("state: revenue-gated states need both volume and revenue", () => {
  const tn = { state: "TN", consumersInState: 200_000 };
  assert.equal(assessStateLaw(stateInput(tn)).applicability, "below_threshold");
  assert.equal(
    assessStateLaw(stateInput({ ...tn, annualRevenueCents: 2_500_000_000 })).applicability,
    "applicable",
  );
});

test("state: junk and throwing getters fail closed without echo", () => {
  for (const bad of [null, [], "CA", stateInput({ state: "XX" }), stateInput({ state: 7 })]) {
    const out = assessStateLaw(bad);
    assert.equal(out.readyForReview, false);
    assert.equal(out.launchAuthorized, false);
  }
  const hostile = stateInput();
  Object.defineProperty(hostile, "state", { enumerable: true, get() { throw new Error("boom"); } });
  assert.deepEqual(assessStateLaw(hostile).blockers, ["unreadable_state_input"]);
});

function euInput(overrides = {}) {
  return {
    countries: ["DE", "FR"], establishedInEu: false,
    representativeAppointed: true, dpoAssessed: true,
    lawfulBasisRecorded: true, privacyNotice: true,
    dpiaCompleted: true, eprivacyConsent: true,
    transferMechanism: "scc", aiTransparency: true,
    consumerWithdrawal: true, vatOss: true,
    deepseekOffered: false, mikeyApproved: true,
    ...overrides,
  };
}

test("eu: complete approved record ready for review, never launch-authorized", () => {
  const out = assessEuLaunch(euInput());
  assert.deepEqual(out.countries, ["DE", "FR"]);
  assert.deepEqual(out.blockers, []);
  assert.equal(out.readyForReview, true);
  assert.equal(out.launchAuthorized, false);
  assert.equal(isEuEeaCountry("no"), true);
  assert.equal(isEuEeaCountry("GB"), false);
});

test("eu: non-goal and DeepSeek block regardless of record completeness", () => {
  assert.ok(assessEuLaunch(euInput({ mikeyApproved: false })).blockers.includes("eu_launch_not_approved"));
  assert.ok(assessEuLaunch(euInput({ mikeyApproved: "yes" })).blockers.includes("eu_launch_not_approved"));
  assert.ok(assessEuLaunch(euInput({ deepseekOffered: true })).blockers.includes("deepseek_forbidden_eea"));
});

test("eu: representative, transfer and consumer pieces are required", () => {
  const out = assessEuLaunch(euInput({
    representativeAppointed: false, transferMechanism: "none", vatOss: false,
  }));
  assert.ok(out.blockers.includes("art27_representative_missing"));
  assert.ok(out.blockers.includes("transfer_mechanism_missing"));
  assert.ok(out.blockers.includes("vat_oss_missing"));
  assert.equal(assessEuLaunch(euInput({ establishedInEu: true, representativeAppointed: false })).readyForReview, true);
});

test("eu: junk countries block and are not echoed", () => {
  const out = assessEuLaunch(euInput({ countries: ["DE", "US", 42, "secret-place"] }));
  assert.deepEqual(out.countries, ["DE"]);
  assert.ok(out.blockers.includes("country_not_eu_eea"));
  assert.ok(!JSON.stringify(out).includes("secret-place"));
  assert.equal(assessEuLaunch(euInput({ countries: [] })).readyForReview, false);
  assert.equal(assessEuLaunch(null).readyForReview, false);
});

function routeInput(overrides = {}) {
  return {
    activity: "house_ads", jurisdictions: ["US-CA", "US-TX"],
    audienceMinors: false, sellsOrShares: false,
    targetedAds: false, codeOrPromptsToAdvertiser: false,
    ...overrides,
  };
}

test("router: US house ads route to state and ad gates, authorized never", () => {
  const out = routeLegal(routeInput());
  assert.deepEqual(out.blockers, []);
  assert.ok(out.regimes.includes("us_federal"));
  assert.ok(out.regimes.includes("us_state_ca"));
  assert.ok(out.gates.includes("state_law_gate"));
  assert.ok(out.gates.includes("house_ad_gate"));
  assert.equal(out.authorized, false);
});

test("router: EU/GB/CH block on the non-goal and need Mikey's decision", () => {
  for (const code of ["DE", "GB", "CH"]) {
    const out = routeLegal(routeInput({ jurisdictions: [code] }));
    assert.ok(out.blockers.includes("eu_launch_non_goal"), code);
    assert.ok(out.gates.includes("eu_gate"), code);
    assert.ok(out.approvalsRequired.includes("mikey_eu_launch_decision"), code);
  }
});

test("router: hard invariants and unknowns fail closed", () => {
  for (const bad of [
    { audienceMinors: true }, { audienceMinors: undefined },
    { sellsOrShares: true }, { targetedAds: true },
    { codeOrPromptsToAdvertiser: true },
    { activity: "crypto_mining" }, { jurisdictions: [] },
    { jurisdictions: ["XX"] }, { jurisdictions: "US-CA" },
  ]) {
    const out = routeLegal(routeInput(bad));
    assert.ok(out.blockers.length > 0, JSON.stringify(bad));
    assert.equal(out.authorized, false);
  }
});

test("router: lab, pool, sponsor and sale activities carry their approvals", () => {
  const lab = routeLegal(routeInput({ activity: "lab_data_optin", jurisdictions: ["US"] }));
  assert.ok(lab.gates.includes("lab_consent"));
  assert.ok(lab.approvalsRequired.includes("counsel_lab_data_review"));
  const pool = routeLegal(routeInput({ activity: "pool_completions", jurisdictions: ["US"] }));
  assert.ok(pool.approvalsRequired.includes("sponsor_funds_received"));
  const sale = routeLegal(routeInput({ activity: "plus_sale", jurisdictions: ["US"] }));
  assert.ok(sale.gates.includes("tax_gate"));
  assert.ok(sale.approvalsRequired.includes("mikey_pricing_and_tax_decision"));
});

test("router: bare DE is Germany, US-DE is Delaware", () => {
  assert.ok(routeLegal(routeInput({ jurisdictions: ["DE"] })).blockers.includes("eu_launch_non_goal"));
  const delaware = routeLegal(routeInput({ jurisdictions: ["US-DE"] }));
  assert.deepEqual(delaware.blockers, []);
  assert.ok(delaware.regimes.includes("us_state_de"));
});

test("router: output deterministic, de-duplicated, junk not echoed", () => {
  const a = routeLegal(routeInput({ jurisdictions: ["US-TX", "US-CA", "US-CA", "secret-place"] }));
  const b = routeLegal(routeInput({ jurisdictions: ["US-CA", "US-TX", "secret-place"] }));
  assert.deepEqual(a, b);
  assert.ok(!JSON.stringify(a).includes("secret-place"));
  const hostile = routeInput();
  Object.defineProperty(hostile, "activity", { enumerable: true, get() { throw new Error("boom"); } });
  assert.ok(routeLegal(hostile).blockers.includes("unreadable_router_input"));
});
