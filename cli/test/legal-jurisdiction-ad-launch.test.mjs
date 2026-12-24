// Legal jurisdiction/ad/launch gates (selective repo-native
// landing of nordicnode008@gmail.com's reported modules,
// 2026-12-23; exact pastes not received HAL-side).
import assert from "node:assert/strict";
import test from "node:test";

import { assessJurisdiction } from "../src/busker/jurisdiction-gate.mjs";
import { assessAdCreative } from "../src/busker/ad-gate.mjs";
import {
  assessLaunchReadiness, LAUNCH_CHECKLIST,
} from "../src/busker/launch-gate.mjs";

const jurisdiction = (over = {}) => ({
  country: "US",
  approvedLaunchCountries: ["US", "CA"],
  sanctionsScreened: true,
  consumerLawReviewed: true,
  privacyLawReviewed: true,
  taxReviewed: true,
  ...over,
});

test("reviewed launch jurisdiction passes, never authorizes", () => {
  const r = assessJurisdiction(jurisdiction());
  assert.equal(r.ok, true);
  assert.equal(r.launchAuthorized, false);
});

test("unknown, unlaunched and sanctioned jurisdictions deny", () => {
  assert.equal(assessJurisdiction(jurisdiction({ country: "us" })).ok, false);
  assert.equal(assessJurisdiction(jurisdiction({ country: "DE" })).reason,
    "jurisdiction_not_launched");
  // A junk approved list cannot widen past sanctions.
  const r = assessJurisdiction(jurisdiction({
    country: "RU", approvedLaunchCountries: ["RU"],
  }));
  assert.equal(r.reason, "jurisdiction_sanctioned");
  assert.equal(assessJurisdiction(jurisdiction({
    approvedLaunchCountries: [],
  })).ok, false);
});

test("missing or truthy-junk reviews deny", () => {
  assert.equal(assessJurisdiction(jurisdiction({
    taxReviewed: "true",
  })).reason, "review_missing:taxReviewed");
  assert.equal(assessJurisdiction(jurisdiction({
    sanctionsScreened: 1,
  })).ok, false);
  const hostile = jurisdiction();
  Object.defineProperty(hostile, "country", {
    get() { throw new Error("boom"); },
  });
  assert.equal(assessJurisdiction(hostile).ok, false);
});

const creative = (over = {}) => ({
  advertiser: "Example Tools Inc",
  category: "dev-tools",
  headline: "A terminal editor for Godot projects",
  destination: "https://tools.example.org/busker",
  destinationApproved: true,
  approver: "Mikey Bailey",
  pricingModel: "flat-fee",
  label: "[Ad]",
  tags: ["godot", "cli"],
  ...over,
});

test("reviewed flat-fee creative passes, never authorizes serving", () => {
  // Reserved .example host must refuse even when approved.
  assert.equal(assessAdCreative(creative()).reason,
    "destination_invalid");
  const r = assessAdCreative(creative({
    destination: "https://tools.busker.dev/sponsor",
  }));
  assert.equal(r.ok, true);
  assert.equal(r.serveAuthorized, false);
});

test("prohibited category, claims and performance pricing refuse", () => {
  const dest = { destination: "https://tools.busker.dev/sponsor" };
  assert.equal(assessAdCreative(creative({
    ...dest, category: "gambling",
  })).reason, "category_prohibited");
  assert.equal(assessAdCreative(creative({
    ...dest, category: "insurance",
  })).reason, "category_not_allowed");
  assert.equal(assessAdCreative(creative({
    ...dest, headline: "The best editor, guaranteed",
  })).reason, "headline_unsubstantiated_claim");
  assert.equal(assessAdCreative(creative({
    ...dest, pricingModel: "cpm",
  })).reason, "pricing_not_flat_fee");
  assert.equal(assessAdCreative(creative({
    ...dest, label: "Sponsored",
  })).reason, "label_not_exact");
});

test("unapproved, identity-bearing and non-coarse creatives refuse", () => {
  const dest = { destination: "https://tools.busker.dev/sponsor" };
  assert.equal(assessAdCreative(creative({
    ...dest, destinationApproved: "true",
  })).reason, "destination_not_approved");
  assert.equal(assessAdCreative(creative({
    destination: "https://tools.busker.dev/?user=abc",
  })).reason, "destination_identity_param");
  assert.equal(assessAdCreative(creative({
    destination: "http://tools.busker.dev/sponsor",
  })).reason, "destination_invalid");
  assert.equal(assessAdCreative(creative({
    ...dest, tags: ["godot", "user@example.com"],
  })).reason, "tags_not_coarse");
});

const launch = (over = {}) => ({
  ...Object.fromEntries(LAUNCH_CHECKLIST.map((k) => [k, true])),
  sponsorFundsReceived: false,
  byokHouseOnly: true,
  paidPoolCents: 0,
  sbomUnknownLicences: 0,
  ...over,
});

test("complete checklist passes, never authorizes launch", () => {
  const r = assessLaunchReadiness(launch());
  assert.equal(r.ok, true);
  assert.deepEqual(r.blockers, []);
  assert.equal(r.launchAuthorized, false);
});

test("licence, D1 and ship-GO blockers are named", () => {
  const r = assessLaunchReadiness(launch({
    licenceDecided: false, d1Decided: "true", shipGoRecorded: undefined,
  }));
  assert.equal(r.ok, false);
  assert.ok(r.blockers.includes("licenceDecided"));
  assert.ok(r.blockers.includes("d1Decided"));
  assert.ok(r.blockers.includes("shipGoRecorded"));
});

test("zero-loss funding and SBOM unknowns block", () => {
  // Non-zero pool without received sponsor funds blocks.
  assert.ok(assessLaunchReadiness(launch({
    paidPoolCents: 500,
  })).blockers.includes("zeroLossFunding"));
  // Received sponsor funds satisfy the funding item.
  assert.equal(assessLaunchReadiness(launch({
    sponsorFundsReceived: true, byokHouseOnly: false,
    paidPoolCents: 500,
  })).ok, true);
  assert.ok(assessLaunchReadiness(launch({
    sbomUnknownLicences: 3,
  })).blockers.includes("sbomUnknownLicences"));
  assert.equal(assessLaunchReadiness(null).ok, false);
});
