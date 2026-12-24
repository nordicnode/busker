// Selective repo-native landing tests for nordicnode008@gmail.com's
// employment (14,722 B ok42), insurance (14,074 B ok52), and OSS
// (14,877 B sha256 41768415… ok69) modules, reported 2026-12-23;
// exact pastes not received HAL-side, not verbatim.
import assert from "node:assert/strict";
import test from "node:test";

import {
  employeeLikeFacts, evaluateEngagement,
} from "../src/busker/employment-gate.mjs";
import {
  evaluateCoverage, requiredCover,
} from "../src/busker/insurance-gate.mjs";
import {
  evaluateOssObligations, licenceClass,
} from "../src/busker/oss-gate.mjs";

const contractor = () => ({
  kind: "contractor", jurisdiction: "US-CA", writtenAgreement: true,
  ageAttested18Plus: true, rightToWorkChecked: true,
  identityDocumentsHeld: false, workerFeeMinor: 0,
  payRateMinorPerHour: 5000, wageFloorMinorPerHour: 1650,
  hoursPerWeek: 20, taxWithholdingBy: "contractor",
  ipAssignmentScoped: true, confidentialityScoped: true,
  noncompete: false, noticeDays: 14,
  controlsSchedule: false, controlsToolsAndMethods: false,
  exclusive: false, integratedInTeam: false,
  economicallyDependent: false, canSubstitute: true,
  multipleClients: true, bearsProfitLossRisk: true,
});

test("genuine contractor is ready for review, never engaged", () => {
  const v = evaluateEngagement(contractor());
  assert.equal(v.ok, true);
  assert.equal(v.engageAuthorized, false);
  assert.equal(employeeLikeFacts(contractor()), 0);
});

test("contractor label over employee facts is misclassification", () => {
  const v = evaluateEngagement({
    ...contractor(), controlsSchedule: true, exclusive: true,
    integratedInTeam: true, canSubstitute: false,
    multipleClients: false, bearsProfitLossRisk: false,
  });
  assert.equal(v.ok, false);
  assert.equal(v.reason, "engagement_misclassification_risk");
});

test("employee needs Busker tax withholding and wage floor", () => {
  const base = {
    ...contractor(), kind: "employee", taxWithholdingBy: "busker",
    controlsSchedule: true, exclusive: true,
  };
  assert.equal(evaluateEngagement(base).ok, true);
  assert.equal(evaluateEngagement({
    ...base, taxWithholdingBy: "contractor",
  }).reason, "engagement_employee_tax_not_withheld");
  assert.equal(evaluateEngagement({
    ...base, payRateMinorPerHour: 1000,
  }).reason, "engagement_below_wage_floor");
});

test("worker fees, held documents, noncompetes, junk refuse", () => {
  assert.equal(evaluateEngagement({
    ...contractor(), workerFeeMinor: 1,
  }).reason, "engagement_worker_fee");
  assert.equal(evaluateEngagement({
    ...contractor(), identityDocumentsHeld: true,
  }).reason, "engagement_identity_documents_held");
  assert.equal(evaluateEngagement({
    ...contractor(), noncompete: true,
  }).reason, "engagement_noncompete_refused");
  assert.equal(evaluateEngagement({
    ...contractor(), name: "x",
  }).reason, "engagement_unknown_field");
  assert.equal(evaluateEngagement(null).ok, false);
  assert.equal(evaluateEngagement({
    get kind() { throw new Error("boom"); },
  }).ok, false);
});

const activity = () => ({
  hasEmployees: false, holdsUserData: true, shipsSoftware: true,
  hasDirectors: false, territories: ["US"],
});
const policy = (type) => ({
  type, insurer: "example-insurer", limitMinor: 100000000,
  minimumLimitMinor: 50000000, deductibleMinor: 100000,
  expiresAtMs: 2000000000000, territories: ["US"],
  exclusionsReviewed: true, claimsMade: false, tailCoverYears: 0,
});
const coverage = () => ({
  activity: activity(),
  policies: requiredCover(activity()).map(policy),
  premiumMinor: 50000, receivedFundsMinor: 100000,
  reserveMinor: 200000, nowMs: 1798000000000,
});

test("required cover follows activity", () => {
  assert.deepEqual([...requiredCover(activity())], [
    "general_liability", "tech_errors_omissions",
    "product_liability", "cyber_privacy",
  ]);
  assert.ok(requiredCover({
    ...activity(), hasEmployees: true,
  }).includes("workers_compensation"));
  assert.equal(requiredCover({}), null);
});

test("complete funded coverage ready for review, never bound", () => {
  const v = evaluateCoverage(coverage());
  assert.equal(v.ok, true);
  assert.equal(v.bindAuthorized, false);
});

test("premium beyond received funds refuses (zero-loss)", () => {
  assert.equal(evaluateCoverage({
    ...coverage(), premiumMinor: 100001,
  }).reason, "coverage_premium_not_funded_by_received");
});

test("gaps named: missing, expired, deductible, territory, tail", () => {
  const c = coverage();
  c.policies = c.policies.slice(1);
  let v = evaluateCoverage(c);
  assert.ok(v.gaps.includes("general_liability:missing"));

  const d = coverage();
  d.policies[0] = {
    ...d.policies[0], expiresAtMs: 1, deductibleMinor: 999999,
    territories: ["GB"], claimsMade: true, tailCoverYears: 0,
    exclusionsReviewed: false, limitMinor: 1,
  };
  v = evaluateCoverage(d);
  for (const gap of ["expired_or_junk_expiry",
    "deductible_exceeds_reserve", "territory_gap",
    "claims_made_without_tail", "exclusions_unreviewed",
    "limit_below_minimum"]) {
    assert.ok(v.gaps.some((g) => g.endsWith(gap)), gap);
  }
  assert.equal(evaluateCoverage(null).ok, false);
});

const component = (over = {}) => ({
  name: "left-pad", licence: "MIT", shipped: true, modified: false,
  licenceTextIncluded: true, noticesIncluded: true,
  sourceOfferIncluded: false, changesMarked: false,
  trademarkUse: false, ...over,
});
const oss = () => ({
  components: [component()],
  ownLicence: "MIT", ownLicenceDecidedByOwner: true,
  sbomPresent: true, noticesGenerated: true,
  contributionTerms: "dco", networkServiceUse: false,
});

test("licence classes known, unknown is null", () => {
  assert.equal(licenceClass("MIT"), "permissive");
  assert.equal(licenceClass("GPL-3.0-only"), "copyleft");
  assert.equal(licenceClass("SEE LICENSE IN FILE"), null);
  assert.equal(licenceClass("UNKNOWN"), null);
});

test("undecided own licence refuses outright, never assumed", () => {
  assert.equal(evaluateOssObligations({
    ...oss(), ownLicence: null, ownLicenceDecidedByOwner: false,
  }).reason, "oss_own_licence_undecided");
  assert.equal(evaluateOssObligations({
    ...oss(), ownLicenceDecidedByOwner: false,
  }).reason, "oss_own_licence_undecided");
});

test("discharged obligations ready for review, never published", () => {
  const v = evaluateOssObligations(oss());
  assert.equal(v.ok, true);
  assert.equal(v.publishAuthorized, false);
});

test("copyleft source offer, unknown, trademark gaps named", () => {
  const v = evaluateOssObligations({
    ...oss(),
    components: [
      component({ name: "gpl-lib", licence: "GPL-3.0-only" }),
      component({ name: "mystery", licence: "UNKNOWN" }),
      component({ name: "brand", trademarkUse: true }),
      component({
        name: "patched", modified: true, changesMarked: false,
      }),
    ],
  });
  assert.equal(v.ok, false);
  for (const gap of ["gpl-lib:source_offer_missing",
    "mystery:licence_unknown", "brand:trademark_use_refused",
    "patched:changes_unmarked"]) {
    assert.ok(v.gaps.includes(gap), gap);
  }
});

test("unshipped components carry no distribution obligation", () => {
  const v = evaluateOssObligations({
    ...oss(),
    components: [component(),
      component({ name: "dev-only", licence: "UNKNOWN",
        shipped: false, licenceTextIncluded: false,
        noticesIncluded: false })],
  });
  assert.equal(v.ok, true);
  // But AGPL over a network service still triggers.
  const w = evaluateOssObligations({
    ...oss(), networkServiceUse: true,
    components: [component(),
      component({ name: "agpl-svc", licence: "AGPL-3.0-only",
        shipped: false })],
  });
  assert.ok(w.gaps.includes("agpl-svc:source_offer_missing"));
  assert.equal(evaluateOssObligations(null).ok, false);
});
