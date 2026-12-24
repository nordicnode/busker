import { test } from "node:test";
import assert from "node:assert/strict";
import {
  incidentDecision, REGULATOR_CLOCK_MS,
} from "../src/busker/incident.mjs";
import {
  ageDecision, AGE_ATTESTATION_VERSION, ATTESTATION_MAX_AGE_MS,
} from "../src/busker/age-gate.mjs";

const T = 1_800_000_000_000;

test("credential leak declares critical, rotate + deadlines", () => {
  const d = incidentDecision({
    category: "credential_leak", aware_at_ms: T, now_ms: T + 1000,
    affected_users: 0,
  });
  assert.equal(d.declared, true);
  assert.equal(d.severity, "critical");
  assert.ok(d.actions.includes("rotate_secrets"));
  assert.ok(d.actions.includes("contain"));
  assert.equal(d.regulator_deadline_ms, T + REGULATOR_CLOCK_MS);
  assert.equal(d.overdue, false);
  assert.equal(d.send_authorized, false);
  assert.equal(d.publish_authorized, false);
});

test("contained + rotated drops those actions", () => {
  const d = incidentDecision({
    category: "provider_compromise", aware_at_ms: T, now_ms: T,
    contained: true, secrets_rotated: true,
    evidence_preserved: true,
  });
  assert.ok(!d.actions.includes("contain"));
  assert.ok(!d.actions.includes("rotate_secrets"));
});

test("overspend pauses kill switch; severity scales with spend", () => {
  const small = incidentDecision({
    category: "pool_overspend", aware_at_ms: T, now_ms: T,
    spend_at_risk_cents: 500,
  });
  assert.equal(small.severity, "medium");
  assert.ok(small.actions.includes("pause_kill_switch"));
  const big = incidentDecision({
    category: "pool_overspend", aware_at_ms: T, now_ms: T,
    spend_at_risk_cents: 10000,
  });
  assert.equal(big.severity, "critical");
});

test("no-impact other_security does not declare", () => {
  const d = incidentDecision({
    category: "other_security", aware_at_ms: T, now_ms: T,
  });
  assert.equal(d.declared, false);
  assert.deepEqual(d.actions, ["log_only"]);
});

test("overdue past the 72h clock", () => {
  const d = incidentDecision({
    category: "personal_data_breach", aware_at_ms: T,
    now_ms: T + REGULATOR_CLOCK_MS + 1, affected_users: 5,
  });
  assert.equal(d.overdue, true);
  assert.equal(d.severity, "critical");
});

test("junk, forbidden keys and throwing getters escalate", () => {
  for (const bad of [
    null, [], "x", {},
    { category: "nope", aware_at_ms: T, now_ms: T },
    { category: "credential_leak", aware_at_ms: T, now_ms: T - 1 },
    { category: "credential_leak", aware_at_ms: T, now_ms: T,
      prompt: "hi" },
    { category: "credential_leak", aware_at_ms: T, now_ms: T,
      affected_users: -1 },
    { category: "credential_leak", aware_at_ms: 1.5, now_ms: T },
  ]) {
    const d = incidentDecision(bad);
    assert.equal(d.declared, true, JSON.stringify(bad));
    assert.equal(d.severity, "high");
  }
  const evil = { category: "other_security", aware_at_ms: T,
    now_ms: T };
  Object.defineProperty(evil, "affected_users", {
    enumerable: true, get() { throw new Error("boom"); },
  });
  assert.equal(incidentDecision(evil).declared, true);
});

const okAge = {
  tier: "free", attested_adult: true,
  attestation_version: AGE_ATTESTATION_VERSION,
  attested_at_ms: T, now_ms: T + 1000,
};

test("attested adult passes gated tiers; byok ungated", () => {
  for (const tier of ["guest", "free", "plus", "lab_opt_in"]) {
    assert.equal(ageDecision({ ...okAge, tier }).allowed, true);
  }
  assert.equal(ageDecision({ tier: "byok" }).allowed, true);
});

test("unattested, revoked, stale, expired all deny", () => {
  assert.equal(ageDecision({ ...okAge, attested_adult: false })
    .allowed, false);
  assert.equal(ageDecision({ ...okAge, attested_adult: "yes" })
    .allowed, false);
  assert.equal(ageDecision({ ...okAge, revoked: true }).reason,
    "attestation_revoked");
  assert.equal(ageDecision({ ...okAge, attestation_version: 0 })
    .allowed, false);
  assert.equal(ageDecision({
    ...okAge, now_ms: T + ATTESTATION_MAX_AGE_MS + 1,
  }).reason, "attestation_expired");
});

test("guardian consent claim does not open the gate", () => {
  assert.equal(ageDecision({
    tier: "free", attested_adult: false, guardian_consent: true,
    attestation_version: AGE_ATTESTATION_VERSION,
    attested_at_ms: T, now_ms: T,
  }).allowed, false);
});

test("date of birth is refused, never read", () => {
  const d = ageDecision({ ...okAge, date_of_birth: "2000-01-01" });
  assert.equal(d.allowed, false);
  assert.equal(ageDecision({ ...okAge, age: 30 }).allowed, false);
  assert.equal(ageDecision({ ...okAge, tier: "enterprise" })
    .allowed, false);
  assert.equal(ageDecision(null).allowed, false);
  const evil = { ...okAge };
  Object.defineProperty(evil, "revoked", {
    enumerable: true, get() { throw new Error("boom"); },
  });
  assert.equal(ageDecision(evil).allowed, false);
});
