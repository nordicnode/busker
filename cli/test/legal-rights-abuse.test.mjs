import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDataRightsRequest,
  planDataRightsFulfilment,
} from "../src/busker/data-rights.mjs";
import {
  evaluateAbuseAppeal,
  scoreAbuseRisk,
} from "../src/busker/abuse-appeal.mjs";

test("export request defaults to all held categories, send never authorized", () => {
  const req = buildDataRightsRequest({ kind: "export", identity_verified: true });
  assert.equal(req.send_authorized, false);
  assert.ok(req.categories.includes("usage_ledger"));
  const plan = planDataRightsFulfilment(req);
  assert.equal(plan.action, "export_categories");
  assert.equal(plan.format, "json");
});

test("prompts/completions answered not stored, never exported", () => {
  const plan = planDataRightsFulfilment(
    buildDataRightsRequest({ kind: "export", identity_verified: true, categories: ["prompts", "account"] }),
  );
  assert.deepEqual(plan.not_stored, ["prompts"]);
  assert.deepEqual(plan.categories, ["account"]);
});

test("unverified identity blocks export/delete fulfilment", () => {
  const plan = planDataRightsFulfilment(buildDataRightsRequest({ kind: "access" }));
  assert.equal(plan.action, "verify_identity_first");
});

test("deletion needs explicit confirmation", () => {
  assert.equal(buildDataRightsRequest({ kind: "delete", identity_verified: true }), null);
  assert.ok(buildDataRightsRequest({ kind: "delete", confirmed: true, identity_verified: true }));
});

test("deletion plan names retention holds instead of silently keeping", () => {
  const plan = planDataRightsFulfilment(
    buildDataRightsRequest({ kind: "delete", confirmed: true, identity_verified: true }),
  );
  assert.ok(plan.delete.includes("account"));
  const holds = Object.fromEntries(plan.retained.map((r) => [r.category, r.hold]));
  assert.equal(holds.usage_ledger, "ledger_retained_13_months");
  assert.equal(holds.device_hmac, "device_hmac_retained_account_life_plus_90_days");
});

test("GPC alone is an immediate opt-out, no verification", () => {
  const req = buildDataRightsRequest({ gpc: true });
  assert.equal(req.kind, "opt_out_sale_share");
  const plan = planDataRightsFulfilment(req);
  assert.equal(plan.action, "apply_opt_out");
  assert.equal(plan.identity_verification_required, false);
  assert.equal(plan.effective, "immediately");
});

test("junk rights requests fail closed", () => {
  for (const junk of [
    null, [], "export", { kind: "everything" },
    { kind: "export", email: "a@example.com" },
    { kind: "export", categories: [] },
    { kind: "export", categories: ["secrets"] },
    { kind: "export", categories: ["account", "account"] },
    { kind: "export", gpc: "yes" },
    { kind: "export", jurisdiction: "x" },
    { kind: "export", format: "pdf" },
  ]) assert.equal(buildDataRightsRequest(junk), null, JSON.stringify(junk));
  const evil = { kind: "export", get categories() { throw new Error("boom"); } };
  assert.equal(buildDataRightsRequest(evil), null);
  assert.equal(planDataRightsFulfilment({ kind: "nope" }), null);
});

test("abuse weights follow plan 9.2 and dry-run enforces nothing", () => {
  const scored = scoreAbuseRisk({
    usage_spread_hours: 23, accounts_on_machine: 3, tool_signature_missing: true,
  });
  assert.equal(scored.score, 10);
  assert.equal(scored.would_action, "suspend_pending_review");
  assert.equal(scored.action, "none");
  assert.equal(scored.dry_run, true);
  assert.equal(scored.appeal_route, "/feedback");
});

test("score 5-7 would reduce cap and require phone check", () => {
  const scored = scoreAbuseRisk({ github_age_days: 60, tool_signature_missing: true });
  assert.equal(scored.score, 5);
  assert.equal(scored.would_action, "reduce_cap_50_phone_check");
  const enforced = scoreAbuseRisk(
    { github_age_days: 60, tool_signature_missing: true }, { enforce: true },
  );
  assert.equal(enforced.action, "reduce_cap_50_phone_check");
  assert.equal(enforced.dry_run, false);
});

test("old GitHub accounts score down; under 30 days is guest-level", () => {
  assert.equal(scoreAbuseRisk({ github_age_days: 400 }).score, -2);
  assert.equal(scoreAbuseRisk({ github_age_days: 1200, github_public_repos: 5 }).score, -3);
  const young = scoreAbuseRisk({ github_age_days: 10 });
  assert.equal(young.guest_level, true);
  assert.equal(young.would_action, "none");
});

test("disposable email flags only; VPN shrinks allowance, never bans", () => {
  const flagged = scoreAbuseRisk({ disposable_email: true, github_age_days: 800 });
  assert.equal(flagged.would_action, "flag");
  assert.ok(flagged.reasons.includes("disposable_email_flag_only"));
  const vpn = scoreAbuseRisk({ vpn_or_hosting: true, github_age_days: 800 });
  assert.equal(vpn.allowance_factor, 0.8);
  assert.equal(vpn.would_action, "none");
});

test("IP-keyed or junk abuse signals fail closed", () => {
  for (const junk of [
    null, [], { ip: "203.0.113.1" }, { ip_address: "x" },
    { usage_spread_hours: 25 }, { usage_spread_hours: Number.NaN },
    { alias_email: "yes" }, { accounts_on_machine: -1 },
  ]) assert.equal(scoreAbuseRisk(junk), null, JSON.stringify(junk));
  const evil = { get alias_email() { throw new Error("boom"); } };
  assert.equal(scoreAbuseRisk(evil), null);
});

test("appeals: accepted once, overturn restores and counts false positive", () => {
  assert.equal(
    evaluateAbuseAppeal({ action: "suspend_pending_review" }).status,
    "appeal_accepted_pending_review",
  );
  assert.equal(
    evaluateAbuseAppeal({ action: "suspend_pending_review", open_appeals: 1 }).status,
    "appeal_already_open",
  );
  const overturned = evaluateAbuseAppeal({ action: "suspend_pending_review", decision: "overturn" });
  assert.equal(overturned.restore, true);
  assert.equal(overturned.false_positive, true);
  assert.equal(overturned.action, "none");
  const upheld = evaluateAbuseAppeal({ action: "reduce_cap_50_phone_check", decision: "uphold" });
  assert.equal(upheld.restore, false);
  assert.equal(upheld.action, "reduce_cap_50_phone_check");
});

test("no adverse action means nothing to appeal; junk fails closed", () => {
  assert.equal(evaluateAbuseAppeal({ action: "none" }).appealable, false);
  assert.equal(evaluateAbuseAppeal({ action: "flag" }).appealable, false);
  for (const junk of [null, {}, { action: "ban" }, { action: "suspend_pending_review", decision: "maybe" }, { action: "suspend_pending_review", note: "x" }]) {
    assert.equal(evaluateAbuseAppeal(junk), null, JSON.stringify(junk));
  }
});
