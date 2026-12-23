import assert from "node:assert/strict";
import test from "node:test";

import {
  REQUIRED_DOCUMENTS,
  evaluateTermsAcceptance,
  isMaterialVersionChange,
} from "../src/busker/terms-acceptance.mjs";
import {
  GRACE_PERIOD_MS,
  planDeletion,
} from "../src/busker/deletion-request.mjs";

const NOW = 1_800_000_000_000;
const CURRENT = Object.fromEntries(
  REQUIRED_DOCUMENTS.map((doc) => [doc, "1.2.0"]));

function record(overrides = {}) {
  return {
    withdrawn: false,
    acceptances: REQUIRED_DOCUMENTS.map((doc) => ({
      document: doc,
      version: "1.2.0",
      action: "explicit_accept",
      accepted_at_ms: NOW - 1000,
    })),
    ...overrides,
  };
}

function terms(overrides = {}) {
  return evaluateTermsAcceptance({
    tier: "free",
    current_versions: CURRENT,
    record: record(),
    now_ms: NOW,
    ...overrides,
  });
}

test("terms: all required docs accepted at current version allows", () => {
  const result = terms();
  assert.equal(result.allowed, true);
  assert.deepEqual(result.missing, []);
});

test("terms: no record denies with every doc missing", () => {
  const result = terms({ record: null });
  assert.equal(result.allowed, false);
  assert.deepEqual([...result.missing], [...REQUIRED_DOCUMENTS]);
});

test("terms: material bump forces re-acceptance, patch does not", () => {
  assert.equal(isMaterialVersionChange("1.2.0", "1.3.0"), true);
  assert.equal(isMaterialVersionChange("1.2.0", "2.0.0"), true);
  assert.equal(isMaterialVersionChange("1.2.0", "1.2.1"), false);
  assert.equal(isMaterialVersionChange("junk", "1.2.0"), true);
  const bumped = { ...CURRENT, privacy_policy: "1.3.0" };
  const result = terms({ current_versions: bumped });
  assert.equal(result.allowed, false);
  assert.deepEqual([...result.missing], ["privacy_policy"]);
  const patched = { ...CURRENT, privacy_policy: "1.2.9" };
  assert.equal(terms({ current_versions: patched }).allowed, true);
});

test("terms: pre-ticked/implied acceptance never counts", () => {
  const rec = record();
  rec.acceptances[0] = { ...rec.acceptances[0], action: "pre_ticked" };
  assert.equal(terms({ record: rec }).allowed, false);
});

test("terms: withdrawal wins over stored acceptances", () => {
  const result = terms({ record: record({ withdrawn: true }) });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, "terms_withdrawn");
});

test("terms: BYOK direct is not gated, unknown tier denies", () => {
  assert.equal(terms({ tier: "byok_direct", record: null }).allowed,
    true);
  assert.equal(terms({ tier: "enterprise" }).allowed, false);
  assert.equal(terms({ tier: "guest", record: null }).allowed, false);
});

test("terms: junk, duplicate, future-dated and throwing records deny", () => {
  assert.equal(terms({ record: "yes" }).allowed, false);
  const dup = record();
  dup.acceptances.push({ ...dup.acceptances[0] });
  assert.equal(terms({ record: dup }).allowed, false);
  const future = record();
  future.acceptances[0] = {
    ...future.acceptances[0],
    accepted_at_ms: NOW + 1,
  };
  assert.equal(terms({ record: future }).allowed, false);
  const evil = {};
  Object.defineProperty(evil, "withdrawn", {
    get() { throw new Error("boom"); },
  });
  assert.equal(terms({ record: evil }).allowed, false);
  assert.equal(terms({ current_versions: {} }).allowed, false);
});

const REQUESTED = NOW - GRACE_PERIOD_MS - 1000;

function deletion(overrides = {}) {
  return planDeletion({
    categories: ["account", "sessions", "usage_ledger", "lab_traces"],
    identity_verified: true,
    confirmed: true,
    cancelled: false,
    requested_at_ms: REQUESTED,
    now_ms: NOW,
    lab_recipients: ["lab-a", "lab-b"],
    lab_deletion_acknowledged: ["lab-a"],
    completed_categories: [],
    ...overrides,
  });
}

test("deletion: retention categories disclosed, never in to_delete", () => {
  const plan = deletion();
  assert.equal(plan.ok, true);
  assert.deepEqual([...plan.to_delete],
    ["account", "lab_traces", "sessions"]);
  assert.deepEqual(
    plan.retained_disclosure.map((entry) => entry.category),
    ["usage_ledger"]);
  assert.equal(plan.retained_disclosure[0].basis, "ledger_13_months");
});

test("deletion: nothing executes before verify/confirm/grace", () => {
  assert.equal(deletion({ identity_verified: false })
    .execution_authorized, false);
  assert.equal(deletion({ confirmed: false })
    .execution_authorized, false);
  const early = deletion({ requested_at_ms: NOW - 1000 });
  assert.equal(early.reason, "grace_period");
  assert.equal(early.execution_authorized, false);
  assert.equal(deletion().execution_authorized, true);
});

test("deletion: cancellation wins", () => {
  const plan = deletion({ cancelled: true });
  assert.equal(plan.reason, "deletion_cancelled");
  assert.equal(plan.execution_authorized, false);
});

test("deletion: lab propagation blocks completion, untraining disclosed", () => {
  const plan = deletion({
    completed_categories: ["account", "sessions", "lab_traces"],
  });
  assert.deepEqual([...plan.pending_lab_propagation], ["lab-b"]);
  assert.equal(plan.complete, false);
  assert.equal(plan.untraining_disclosure_required, true);
  const done = deletion({
    completed_categories: ["account", "sessions", "lab_traces"],
    lab_deletion_acknowledged: ["lab-a", "lab-b"],
  });
  assert.equal(done.complete, true);
  assert.equal(done.reason, "deletion_complete");
});

test("deletion: junk categories/clock/acks fail closed", () => {
  assert.equal(deletion({ categories: ["everything"] }).ok, false);
  assert.equal(deletion({ categories: [] }).ok, false);
  assert.equal(deletion({ now_ms: REQUESTED - 1 }).ok, false);
  assert.equal(deletion({
    lab_deletion_acknowledged: ["lab-unknown"],
  }).ok, false);
  assert.equal(deletion({
    completed_categories: ["waitlist"],
  }).ok, false);
  const evil = {};
  Object.defineProperty(evil, "categories", {
    get() { throw new Error("boom"); },
  });
  assert.equal(planDeletion(evil).ok, false);
});
