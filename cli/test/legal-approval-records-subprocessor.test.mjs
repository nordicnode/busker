import assert from "node:assert/strict";
import test from "node:test";

import { evaluateApproval } from "../src/busker/approval-gate.mjs";
import {
  evaluateProcessingRecord,
} from "../src/busker/processing-records.mjs";
import {
  MIN_NOTICE_MS,
  evaluateSubprocessorChange,
} from "../src/busker/subprocessor-gate.mjs";

const NOW = 1_800_000_000_000;
const SHA = "a".repeat(64);
const DAY = 24 * 60 * 60 * 1000;

function approval(overrides = {}) {
  return {
    action: "open_books_publish",
    subject_sha256: SHA,
    requester: "hal",
    approvals: [{
      approver: "mikey",
      action: "open_books_publish",
      subject_sha256: SHA,
      approved_at_ms: NOW - DAY,
      expires_at_ms: NOW + DAY,
      revoked: false,
    }],
    now_ms: NOW,
    ...overrides,
  };
}

test("approval: valid scoped record approves, action still gated", () => {
  const r = evaluateApproval(approval());
  assert.equal(r.approved, true);
  assert.equal(r.action_authorized, false);
});

test("approval: self-approval, scope drift and revocation deny", () => {
  const self = approval();
  self.approvals[0].approver = "hal";
  assert.equal(evaluateApproval(self).reason,
    "self_approval_forbidden");
  const drift = approval();
  drift.approvals[0].subject_sha256 = "b".repeat(64);
  assert.equal(evaluateApproval(drift).reason, "scope_mismatch");
  const revoked = approval();
  revoked.approvals[0].revoked = true;
  assert.equal(evaluateApproval(revoked).reason, "approval_revoked");
  const unpinned = approval({ subject_sha256: "latest" });
  assert.equal(evaluateApproval(unpinned).reason, "subject_unpinned");
});

test("approval: high-risk needs 2 distinct approvers, expiry denies", () => {
  const one = approval({ action: "release_ship" });
  one.approvals[0].action = "release_ship";
  assert.equal(evaluateApproval(one).reason, "quorum_not_met");
  const two = approval({ action: "release_ship" });
  two.approvals[0].action = "release_ship";
  two.approvals.push({ ...two.approvals[0], approver: "reviewer" });
  assert.equal(evaluateApproval(two).approved, true);
  const expired = approval();
  expired.approvals[0].expires_at_ms = NOW - 1;
  expired.approvals[0].approved_at_ms = NOW - 2 * DAY;
  assert.equal(evaluateApproval(expired).reason, "approval_expired");
  const junk = approval({ approvals: "true" });
  assert.equal(evaluateApproval(junk).approved, false);
});

function record(overrides = {}) {
  return {
    activity: "usage_metering",
    purpose: "pool_accounting",
    lawful_basis: "contract",
    data_categories: ["account_id", "token_counts"],
    subject_categories: ["free_users"],
    recipients: [{ kind: "processor", name: "hosting_provider" }],
    retention_days: 400,
    deletion_method: "scheduled_purge",
    security_measures: ["encryption_at_rest", "access_control"],
    transfer: null,
    owner: "hal",
    reviewed_at_ms: NOW - DAY,
    now_ms: NOW,
    ...overrides,
  };
}

test("records: complete current entry passes, processing gated", () => {
  const r = evaluateProcessingRecord(record());
  assert.equal(r.complete, true);
  assert.equal(r.processing_authorized, false);
});

test("records: blanks, unbounded retention and stale review deny", () => {
  assert.equal(evaluateProcessingRecord(
    record({ lawful_basis: "tbd" })).reason, "lawful_basis_missing");
  assert.equal(evaluateProcessingRecord(
    record({ retention_days: 99999 })).reason, "retention_unbounded");
  assert.equal(evaluateProcessingRecord(
    record({ deletion_method: "indefinite" })).reason,
    "deletion_method_missing");
  assert.equal(evaluateProcessingRecord(
    record({ reviewed_at_ms: NOW - 400 * DAY })).reason,
    "review_stale");
  assert.equal(evaluateProcessingRecord(
    record({ data_categories: ["account_id", "account_id"] })).reason,
    "categories_incomplete");
});

test("records: code/prompts/traces never to sponsors/advertisers", () => {
  const toSponsor = record({
    data_categories: ["prompts"],
    recipients: [{ kind: "sponsor", name: "sponsor_one" }],
  });
  assert.equal(evaluateProcessingRecord(toSponsor).reason,
    "content_to_advertiser_forbidden");
  const tracesOut = record({
    data_categories: ["traces"],
    lawful_basis: "consent",
    recipients: [{ kind: "subprocessor", name: "analytics_co" }],
  });
  assert.equal(evaluateProcessingRecord(tracesOut).reason,
    "traces_recipient_forbidden");
  const transfer = record({
    transfer: { international: true, safeguard: "tbd" },
  });
  assert.equal(evaluateProcessingRecord(transfer).reason,
    "transfer_safeguard_missing");
});

function change(overrides = {}) {
  return {
    change: "add",
    subprocessor: "hosting_provider",
    purpose: "infrastructure",
    data_categories: ["account_id"],
    region: "us",
    for_advertiser: false,
    list_version: 3,
    next_list_version: 4,
    notice_at_ms: NOW - 40 * DAY,
    effective_at_ms: NOW - 40 * DAY + MIN_NOTICE_MS,
    objections: [],
    deletion_confirmed: false,
    now_ms: NOW,
    ...overrides,
  };
}

test("subprocessor: 30d notice, sequential version passes, gated", () => {
  const r = evaluateSubprocessorChange(change());
  assert.equal(r.allowed, true);
  assert.equal(r.change_authorized, false);
});

test("subprocessor: short notice, version skip, objection block", () => {
  assert.equal(evaluateSubprocessorChange(change({
    effective_at_ms: NOW - 39 * DAY,
  })).reason, "notice_too_short");
  assert.equal(evaluateSubprocessorChange(change({
    next_list_version: 5,
  })).reason, "list_version_not_sequential");
  assert.equal(evaluateSubprocessorChange(change({
    objections: [{ raised_at_ms: NOW - DAY, resolved: false }],
  })).reason, "objection_unresolved");
  assert.equal(evaluateSubprocessorChange(change({
    objections: [{ raised_at_ms: NOW - DAY, resolved: true }],
  })).allowed, true);
});

test("subprocessor: advertiser content and unconfirmed deletion deny", () => {
  assert.equal(evaluateSubprocessorChange(change({
    for_advertiser: true,
    data_categories: ["prompts"],
  })).reason, "content_to_advertiser_forbidden");
  assert.equal(evaluateSubprocessorChange(change({
    data_categories: ["all"],
  })).reason, "categories_incomplete");
  assert.equal(evaluateSubprocessorChange(change({
    change: "remove",
  })).reason, "deletion_unconfirmed");
  assert.equal(evaluateSubprocessorChange(change({
    change: "remove",
    deletion_confirmed: true,
  })).allowed, true);
});

test("all gates: junk and throwing getters fail closed", () => {
  for (const fn of [evaluateApproval, evaluateProcessingRecord,
    evaluateSubprocessorChange]) {
    assert.equal(fn(null).reason, "junk_input");
    assert.equal(fn("true").reason, "junk_input");
  }
  const hostile = {};
  Object.defineProperty(hostile, "action", {
    get() { throw new Error("boom"); },
  });
  assert.equal(evaluateApproval(hostile).reason, "throwing_getter");
});
