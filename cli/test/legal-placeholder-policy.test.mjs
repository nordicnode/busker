// Legal placeholder/policy gates (selective, peer reports
// only: placeholder 10,756 B ok46; policy 16,020 B ok58).
import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyPlaceholderValue,
  evaluatePlaceholderGate,
} from "../src/busker/placeholder-gate.mjs";
import {
  evaluatePolicySet,
  policyChangeNeedsReacceptance,
  REQUIRED_DOCUMENTS,
} from "../src/busker/policy-gate.mjs";

test("placeholder tokens fail closed, values never echoed", () => {
  for (const value of [
    "https://sponsor.example.com/x",
    "REPLACE_ME",
    "TODO: write copy",
    "lorem ipsum dolor",
    "changeme-now",
    "your-domain-here",
    "<support-email>",
    "{{company_name}}",
    "https://ads.invalid/click",
  ]) {
    const v = classifyPlaceholderValue(value);
    assert.equal(v.placeholder, true, value);
    assert.ok(!JSON.stringify(v).includes(value));
  }
  assert.equal(
    classifyPlaceholderValue("https://busker.dev/support")
      .placeholder,
    false,
  );
  assert.equal(classifyPlaceholderValue("").placeholder, true);
  assert.equal(classifyPlaceholderValue(42).placeholder, true);
});

test("placeholder gate: fields, optional-empty, exemption", () => {
  const bad = evaluatePlaceholderGate({
    surface: "cli",
    fields: [
      { name: "support_url", value: "https://example.com/help" },
      { name: "tagline", value: "Real copy" },
    ],
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.placeholders, 1);
  assert.equal(bad.publish_authorized, false);
  assert.ok(bad.failures.some((f) => f.startsWith("support_url:")));

  const ok = evaluatePlaceholderGate({
    surface: "cli",
    fields: [
      { name: "support_url", value: "https://busker.dev/help" },
      { name: "subtitle", value: "", required: false },
    ],
  });
  assert.equal(ok.ok, true);

  // Optional but present placeholder still fails.
  assert.equal(evaluatePlaceholderGate({
    surface: "cli",
    fields: [{ name: "x", value: "TBD", required: false }],
  }).ok, false);

  // Example exemption is internal-docs only, and counted.
  const docs = evaluatePlaceholderGate({
    surface: "internal_docs",
    fields: [{ name: "x", value: "REPLACE_ME", example: true }],
  });
  assert.equal(docs.ok, true);
  assert.equal(docs.exempt, 1);
  assert.equal(evaluatePlaceholderGate({
    surface: "cli",
    fields: [{ name: "x", value: "REPLACE_ME", example: true }],
  }).ok, false);
});

test("placeholder gate junk denies", () => {
  assert.equal(evaluatePlaceholderGate(null).ok, false);
  assert.equal(evaluatePlaceholderGate({
    surface: "cli", fields: [],
  }).ok, false);
  assert.equal(evaluatePlaceholderGate({
    surface: "cli",
    fields: [
      { name: "x", value: "ok" },
      { name: "x", value: "ok" },
    ],
  }).ok, false);
  const evil = { name: "x" };
  Object.defineProperty(evil, "value", {
    get() { throw new Error("boom"); },
  });
  assert.equal(evaluatePlaceholderGate({
    surface: "cli", fields: [evil],
  }).ok, false);
});

const SHA = "a".repeat(64);
function policySet(overrides = {}) {
  return REQUIRED_DOCUMENTS.map((document) => ({
    document,
    version: "1.0.0",
    effective_date: "2026-12-01",
    review_by: "2027-06-01",
    owner: "legal",
    content_sha256: SHA,
    placeholder_free: true,
    counsel_reviewed: true,
    ...(overrides[document] ?? {}),
  }));
}

test("complete current policy set is ready, never publishable", () => {
  const v = evaluatePolicySet({
    policies: policySet(), now: "2026-12-23",
  });
  assert.equal(v.ok, true);
  assert.equal(v.present.length, REQUIRED_DOCUMENTS.length);
  assert.equal(v.publish_authorized, false);
});

test("policy set gaps fail closed", () => {
  const missing = evaluatePolicySet({
    policies: policySet().slice(1), now: "2026-12-23",
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.failures.some(
    (f) => f.startsWith("policy_missing:"),
  ));
  for (const [over, code] of [
    [{ version: "1.0" }, "version_invalid"],
    [{ effective_date: "2027-01-01" }, "not_yet_effective"],
    [{ effective_date: "2026-02-31" }, "effective_date_invalid"],
    [{ review_by: "2026-12-23" }, "review_stale"],
    [{ review_by: "2028-06-01" }, "review_window_too_long"],
    [{ owner: "" }, "owner_invalid"],
    [{ content_sha256: "xyz" }, "content_sha256_invalid"],
    [{ placeholder_free: "true" }, "placeholder_free_unattested"],
    [{ counsel_reviewed: false }, "counsel_review_missing"],
  ]) {
    const v = evaluatePolicySet({
      policies: policySet({ terms_of_service: over }),
      now: "2026-12-23",
    });
    assert.equal(v.ok, false, code);
    assert.ok(
      v.failures.includes(`terms_of_service:${code}`),
      `${code}: ${v.failures}`,
    );
  }
});

test("policy unknown/duplicate/junk deny; material rule shared", () => {
  const dup = policySet();
  dup.push({ ...dup[0] });
  assert.equal(evaluatePolicySet({
    policies: dup, now: "2026-12-23",
  }).ok, false);
  const unknown = policySet();
  unknown[0] = { ...unknown[0], document: "cookie_policy" };
  assert.equal(evaluatePolicySet({
    policies: unknown, now: "2026-12-23",
  }).ok, false);
  assert.equal(evaluatePolicySet({
    policies: policySet(), now: "2026-02-31",
  }).ok, false);
  assert.equal(policyChangeNeedsReacceptance("1.0.0", "1.1.0"), true);
  assert.equal(policyChangeNeedsReacceptance("1.0.0", "1.0.1"), false);
  assert.equal(policyChangeNeedsReacceptance("junk", "1.0.0"), true);
});
