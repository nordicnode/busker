import assert from "node:assert/strict";
import test from "node:test";
import { evaluateDataShare } from "../src/busker/data-share-gate.mjs";
import { evaluateCompetitorClaim, evaluatePartnerDeal } from "../src/busker/competition-gate.mjs";
import { evaluateContentCategory } from "../src/busker/illegal-content-gate.mjs";

const goodShare = {
  recipientKind: "lab",
  repoId: "repo-a",
  labId: "lab-a",
  routeTrainingAllowed: true,
  scrubPassed: true,
  previewShown: true,
  secretDetected: false,
  consent: { explicit: true, version: 1, repoId: "repo-a", labId: "lab-a", purpose: "training" },
};

test("data share: lab + scoped consent + scrub allows, never authorises send", () => {
  const r = evaluateDataShare(goodShare);
  assert.equal(r.allowed, true);
  assert.equal(r.send_authorized, false);
});

test("data share: sponsor/advertiser recipient always refused", () => {
  for (const recipientKind of ["sponsor", "advertiser", "affiliate", "analytics", undefined])
    assert.equal(evaluateDataShare({ ...goodShare, recipientKind }).reason, "recipient_not_lab");
});

test("data share: revoked/bundled/stale/scope/route/secret/scrub all refuse", () => {
  assert.equal(evaluateDataShare({ ...goodShare, consent: { ...goodShare.consent, revoked: true } }).reason, "consent_revoked");
  assert.equal(evaluateDataShare({ ...goodShare, consent: { ...goodShare.consent, bundledWithTerms: true } }).reason, "bundled_consent");
  assert.equal(evaluateDataShare({ ...goodShare, consent: { ...goodShare.consent, version: 0 } }).reason, "consent_stale_version");
  assert.equal(evaluateDataShare({ ...goodShare, repoId: "repo-b" }).reason, "scope_mismatch");
  assert.equal(evaluateDataShare({ ...goodShare, routeTrainingAllowed: false }).reason, "route_training_forbidden");
  assert.equal(evaluateDataShare({ ...goodShare, secretDetected: true }).reason, "secret_detected");
  assert.equal(evaluateDataShare({ ...goodShare, scrubPassed: false }).reason, "scrub_not_passed");
  assert.equal(evaluateDataShare(null).allowed, false);
});

test("competition: substantiated like-for-like fresh claim allows, never publishes", () => {
  const now = 1_800_000_000_000;
  const r = evaluateCompetitorClaim({ substantiated: true, likeForLike: true, evidenceAtMs: now - 1000 }, now);
  assert.equal(r.allowed, true);
  assert.equal(r.publish_authorized, false);
  assert.equal(evaluateCompetitorClaim({ substantiated: true, likeForLike: true, evidenceAtMs: now - 91 * 86400000 }, now).reason, "stale_evidence");
  assert.equal(evaluateCompetitorClaim({ disparaging: true, substantiated: true, likeForLike: true, evidenceAtMs: now }, now).reason, "disparagement");
});

test("competition: exclusivity/tying/resale/terms-breach deals refuse", () => {
  assert.equal(evaluatePartnerDeal({ flatFee: true }).allowed, true);
  assert.equal(evaluatePartnerDeal({ flatFee: true, exclusive: true }).reason, "exclusivity");
  assert.equal(evaluatePartnerDeal({ flatFee: true, tied: true }).reason, "tying");
  assert.equal(evaluatePartnerDeal({ flatFee: true, resellsProviderAccess: true }).reason, "resale");
  assert.equal(evaluatePartnerDeal({ flatFee: true, breachesCounterpartyTerms: true }).reason, "terms_breach");
  assert.equal(evaluatePartnerDeal({}).allowed, false);
});

test("illegal: blocked refuses, allowed allows, unknown/junk reviews, never reports", () => {
  assert.equal(evaluateContentCategory("malware").action, "refuse");
  assert.equal(evaluateContentCategory("general_coding").allowed, true);
  assert.equal(evaluateContentCategory("defensive_security").allowed, true);
  assert.equal(evaluateContentCategory("something_new").action, "review");
  assert.equal(evaluateContentCategory(null).action, "review");
  assert.equal(evaluateContentCategory("malware").report_authorized, false);
});
