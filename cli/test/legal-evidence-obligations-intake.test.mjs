// Evidence + obligations + intake gates. Repo-native tests
// for nordicnode008@gmail.com's 2026-12-23 reports (evidence
// 19,386 B sha256 33a490ea... ok73; obligations 18,747 B ok67;
// intake 15,519 B sha256 33a86b0e... ok87). Exact pastes never
// arrived HAL-side.

import assert from "node:assert/strict";
import test from "node:test";

import { assessEvidenceItem } from "../src/busker/evidence-gate.mjs";
import { assessIntake } from "../src/busker/intake-gate.mjs";
import { assessObligation } from "../src/busker/obligations-gate.mjs";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const DIGEST = "a".repeat(64);

function evidence(overrides = {}) {
  return {
    id: "ev-1", kind: "screenshot", sha256: DIGEST,
    source: "manual-capture", custodianRole: "owner",
    capturedAt: "2026-12-20T12:00:00Z",
    originalPreserved: true, altered: false,
    chain: [
      { custodianRole: "owner", at: "2026-12-20T12:00:00Z",
        action: "captured" },
    ],
    containsPersonalData: false, lawfulBasis: null,
    redactionState: "none_needed", legalHold: false,
    retentionDays: 365,
    ...overrides,
  };
}

test("evidence: valid item is review-ready, never disposable", () => {
  const v = assessEvidenceItem(evidence(), NOW);
  assert.equal(v.ok, true);
  assert.equal(v.disclosureAuthorized, false);
  assert.equal(v.disposalAuthorized, false);
  assert.equal(v.retentionExpired, false);
});

test("evidence: altered, unpreserved, future or bad digest refuse", () => {
  for (const bad of [
    { altered: true }, { altered: "false" },
    { originalPreserved: false },
    { capturedAt: "2027-01-01T00:00:00Z" },
    { sha256: "xyz" }, { kind: "rumour" },
    { retentionDays: 0 }, { retentionDays: 99999 },
  ]) {
    assert.equal(assessEvidenceItem(evidence(bad), NOW).ok, false,
      JSON.stringify(bad));
  }
});

test("evidence: chain must be monotonic and end at custodian", () => {
  const backwards = evidence({
    chain: [
      { custodianRole: "owner", at: "2026-12-21T12:00:00Z",
        action: "captured" },
      { custodianRole: "owner", at: "2026-12-20T12:00:00Z",
        action: "reviewed" },
    ],
  });
  assert.equal(assessEvidenceItem(backwards, NOW).ok, false);
  const mismatch = evidence({ custodianRole: "reviewer" });
  assert.equal(assessEvidenceItem(mismatch, NOW).reason,
    "chain_custodian_mismatch");
});

test("evidence: personal data needs basis and redaction state", () => {
  assert.equal(assessEvidenceItem(evidence({
    containsPersonalData: true,
  }), NOW).ok, false);
  assert.equal(assessEvidenceItem(evidence({
    containsPersonalData: true, lawfulBasis: "legal-claim",
    redactionState: "redacted",
  }), NOW).ok, true);
});

test("evidence: never-collect fields refused unread, junk fails", () => {
  const hostile = evidence();
  Object.defineProperty(hostile, "prompt", {
    enumerable: true,
    get() { throw new Error("must not read"); },
  });
  assert.equal(assessEvidenceItem(hostile, NOW).reason,
    "never_collect_field");
  assert.equal(assessEvidenceItem(null, NOW).ok, false);
  assert.equal(assessEvidenceItem(evidence(), NaN).ok, false);
});

test("evidence: legal hold blocks expiry verdict", () => {
  const old = evidence({
    capturedAt: "2020-01-01T00:00:00Z", retentionDays: 30,
    chain: [{ custodianRole: "owner", at: "2020-01-01T00:00:00Z",
      action: "captured" }],
  });
  assert.equal(assessEvidenceItem(old, NOW).retentionExpired, true);
  assert.equal(assessEvidenceItem(
    { ...old, legalHold: true }, NOW).retentionExpired, false);
});

function obligation(overrides = {}) {
  return {
    id: "ob-1", source: "statute", jurisdiction: "GB",
    ownerRole: "owner", dueAt: "2027-01-15T00:00:00Z",
    status: "open", evidenceRefs: [], reviewerRole: null,
    waiverApprovalRef: null, waiverExpiresAt: null,
    ...overrides,
  };
}

test("obligations: open future ok, overdue escalates", () => {
  assert.equal(assessObligation(obligation(), NOW).overdue, false);
  const late = assessObligation(
    obligation({ dueAt: "2026-12-01T00:00:00Z" }), NOW);
  assert.equal(late.overdue, true);
  assert.equal(late.escalate, true);
  assert.equal(late.complianceClaimAuthorized, false);
});

test("obligations: satisfied needs evidence and other reviewer", () => {
  assert.equal(assessObligation(
    obligation({ status: "satisfied" }), NOW).ok, false);
  assert.equal(assessObligation(obligation({
    status: "satisfied", evidenceRefs: ["ev-1"],
    reviewerRole: "owner",
  }), NOW).reason, "self_certification_refused");
  assert.equal(assessObligation(obligation({
    status: "satisfied", evidenceRefs: ["ev-1"],
    reviewerRole: "reviewer",
  }), NOW).ok, true);
});

test("obligations: statute/court never waivable, waiver expires", () => {
  assert.equal(assessObligation(obligation({
    status: "waived", waiverApprovalRef: "ap-1",
    waiverExpiresAt: "2027-06-01T00:00:00Z",
  }), NOW).reason, "non_waivable_source");
  const waived = obligation({
    source: "contract", status: "waived",
    waiverApprovalRef: "ap-1",
    waiverExpiresAt: "2027-06-01T00:00:00Z",
  });
  assert.equal(assessObligation(waived, NOW).status, "waived");
  const expired = assessObligation(
    { ...waived, waiverExpiresAt: "2026-12-01T00:00:00Z" }, NOW);
  assert.equal(expired.status, "open");
  assert.equal(expired.escalate, true);
});

test("obligations: junk fails closed", () => {
  for (const bad of [
    { source: "vibes" }, { jurisdiction: "england" },
    { status: "done" }, { dueAt: "soon" }, { ownerRole: "" },
  ]) {
    assert.equal(assessObligation(obligation(bad), NOW).ok, false,
      JSON.stringify(bad));
  }
  assert.equal(assessObligation(undefined, NOW).ok, false);
});

function intake(overrides = {}) {
  return {
    id: "in-1", category: "privacy", channel: "email",
    receivedAt: "2026-12-23T09:00:00Z", jurisdiction: "GB",
    identityVerified: false, attachmentDigests: [],
    autoReply: false, admissionClaim: false,
    settlementClaim: false,
    ...overrides,
  };
}

test("intake: privacy unverified blocks data, ack only", () => {
  const v = assessIntake(intake(), NOW);
  assert.equal(v.ok, true);
  assert.equal(v.dataReleaseBlocked, true);
  assert.equal(v.acknowledgementAuthorized, true);
  assert.equal(v.responseAuthorized, false);
  assert.equal(assessIntake(
    intake({ identityVerified: true }), NOW).dataReleaseBlocked,
  false);
});

test("intake: court/regulator/security escalate with legal hold", () => {
  for (const category of ["court", "regulator", "security"]) {
    const v = assessIntake(intake({ category }), NOW);
    assert.equal(v.escalate, true, category);
    assert.equal(v.legalHold, true, category);
  }
});

test("intake: auto-reply, admission, settlement refused", () => {
  for (const bad of [
    { autoReply: true }, { autoReply: undefined },
    { admissionClaim: true }, { settlementClaim: true },
  ]) {
    assert.equal(assessIntake(intake(bad), NOW).ok, false,
      JSON.stringify(bad));
  }
});

test("intake: future receipt, bad category, path attachment refuse", () => {
  for (const bad of [
    { receivedAt: "2027-01-01T00:00:00Z" },
    { category: "complaint" }, { channel: "dm" },
    { attachmentDigests: ["/home/user/secret.pdf"] },
    { jurisdiction: "uk" },
  ]) {
    assert.equal(assessIntake(intake(bad), NOW).ok, false,
      JSON.stringify(bad));
  }
  assert.equal(assessIntake(
    intake({ attachmentDigests: [DIGEST] }), NOW).ok, true);
});

test("intake: stale triage escalates", () => {
  const v = assessIntake(intake({
    category: "security", receivedAt: "2026-12-01T00:00:00Z",
  }), NOW);
  assert.equal(v.triageOverdue, true);
  assert.equal(v.escalate, true);
});
