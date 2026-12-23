// Legal keychain/route/sponsor gates (selective landing,
// nordicnode008@gmail.com 2026-12-23; see module headers).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyKeyReference, auditKeyConfig, keyStoragePlan, keyResolutionOrder,
} from "../src/busker/keychain.mjs";
import { evaluateRoute, isDirectOnly } from "../src/busker/route-legal.mjs";
import { validateSponsorDisclosure } from "../src/busker/sponsor-disclosure.mjs";

test("env and keychain references classify; raw keys do not", () => {
  assert.deepEqual(classifyKeyReference("{env:ANTHROPIC_API_KEY}"), { kind: "env", name: "ANTHROPIC_API_KEY" });
  assert.deepEqual(classifyKeyReference("keychain:busker/deepseek"), { kind: "keychain", provider: "deepseek" });
  assert.equal(classifyKeyReference("sk-ant-1234567890"), null);
  assert.equal(classifyKeyReference("/home/user/.key"), null);
  assert.equal(classifyKeyReference(""), null);
  assert.equal(classifyKeyReference(42), null);
});

test("config audit flags plaintext, counts references, never echoes values", () => {
  const audit = auditKeyConfig({
    provider: {
      anthropic: { options: { apiKey: "{env:ANTHROPIC_API_KEY}" } },
      openai: { options: { apiKey: "sk-plaintextvalue" } },
    },
    note: "AIzaSyRawKeyMaterial",
  });
  assert.equal(audit.ok, false);
  assert.equal(audit.references, 1);
  assert.deepEqual([...audit.violations].sort(), ["note", "provider.openai.options.apiKey"]);
  assert.ok(!JSON.stringify(audit).includes("sk-plaintextvalue"));
  assert.ok(!JSON.stringify(audit).includes("AIzaSyRawKeyMaterial"));
});

test("clean config passes; junk and throwing getters fail closed", () => {
  assert.equal(auditKeyConfig({ a: { apiKey: "keychain:busker/google" } }).ok, true);
  assert.equal(auditKeyConfig(null).ok, false);
  const evil = {};
  Object.defineProperty(evil, "apiKey", { enumerable: true, get() { throw new Error("x"); } });
  assert.equal(auditKeyConfig(evil).ok, false);
});

test("storage plans keep the secret out of argv; unknown platform is null", () => {
  for (const platform of ["darwin", "linux", "win32"]) {
    const plan = keyStoragePlan("anthropic", platform);
    assert.equal(plan.reference, "keychain:busker/anthropic");
    assert.ok(!JSON.stringify(plan).includes("sk-"));
  }
  assert.equal(keyStoragePlan("anthropic", "plan9"), null);
  assert.equal(keyStoragePlan("../evil", "linux"), null);
});

test("resolution order: env ref wins, plaintext config refuses, default keychain", () => {
  assert.deepEqual(keyResolutionOrder("anthropic", "{env:ANTHROPIC_API_KEY}"), [{ kind: "env", name: "ANTHROPIC_API_KEY" }]);
  assert.equal(keyResolutionOrder("anthropic", "sk-raw"), null);
  assert.deepEqual(keyResolutionOrder("anthropic", undefined), [{ kind: "keychain", provider: "anthropic" }]);
  assert.equal(keyResolutionOrder("anthropic", "keychain:busker/openai"), null);
});

test("anthropic/deepseek are BYOK direct only", () => {
  assert.equal(evaluateRoute({ provider: "anthropic", mode: "byok", auth: "api_key" }).allow, true);
  assert.equal(evaluateRoute({ provider: "anthropic", mode: "pool", auth: "api_key", poolFunded: true }).allow, false);
  assert.equal(evaluateRoute({ provider: "deepseek", mode: "promo", auth: "api_key", promoAllowlisted: true, region: "US", badgeAcknowledged: true }).allow, false);
  assert.equal(isDirectOnly("Anthropic"), true);
  assert.equal(isDirectOnly("openai"), false);
});

test("subscription OAuth and bundled keys are never accepted", () => {
  for (const auth of ["subscription_oauth", "bundled", "shared", "", undefined]) {
    assert.equal(evaluateRoute({ provider: "openai", mode: "byok", auth }).allow, false, String(auth));
  }
});

test("deepseek needs badge acknowledgement and a non-excluded region", () => {
  const base = { provider: "deepseek", mode: "byok", auth: "api_key" };
  assert.equal(evaluateRoute({ ...base, region: "US", badgeAcknowledged: true }).allow, true);
  assert.ok(evaluateRoute({ ...base, region: "US" }).reasons.includes("badge_not_acknowledged"));
  assert.ok(evaluateRoute({ ...base, region: "UK", badgeAcknowledged: true }).reasons.includes("region_excluded"));
  assert.ok(evaluateRoute({ ...base, badgeAcknowledged: true }).reasons.includes("region_unknown"));
  assert.ok(evaluateRoute({ ...base, region: "US", badgeAcknowledged: true }).badges.length > 0);
});

test("promo needs allowlist, pool needs funding, unknown fails closed", () => {
  assert.equal(evaluateRoute({ provider: "google", mode: "promo", auth: "api_key", promoAllowlisted: true }).allow, true);
  assert.equal(evaluateRoute({ provider: "google", mode: "promo", auth: "api_key" }).allow, false);
  assert.equal(evaluateRoute({ provider: "openai", mode: "pool", auth: "api_key" }).allow, false);
  assert.equal(evaluateRoute({ provider: "openai", mode: "pool", auth: "api_key", poolFunded: true }).allow, true);
  assert.equal(evaluateRoute({ provider: "mystery", mode: "byok", auth: "api_key" }).allow, false);
  assert.equal(evaluateRoute(null).allow, false);
});

const GOOD_SPONSOR = {
  enabled: true, label: "Sponsored", advertiser: "Example Tools Co",
  line: "Supports Busker development", destination: "https://tools.example.org/busker",
  approver: "mikey", flatFee: true, modelGenerated: false, targeted: false,
  fundsReceivedCleared: true,
};

test("a fully cleared flat sponsor line renders labelled", () => {
  const v = validateSponsorDisclosure(GOOD_SPONSOR);
  assert.equal(v.renderable, true);
  assert.match(v.disclosure.text, /^\[Ad\] Sponsored — /);
});

test("serving disabled, uncleared funds, or missing approver render nothing", () => {
  for (const patch of [{ enabled: false }, { fundsReceivedCleared: false }, { approver: "" }, { label: "Partner" }]) {
    assert.equal(validateSponsorDisclosure({ ...GOOD_SPONSOR, ...patch }).renderable, false, JSON.stringify(patch));
  }
});

test("placeholder destinations, CPM, targeting, model copy render nothing", () => {
  for (const patch of [
    { destination: "https://sponsor.example/landing" },
    { destination: "http://tools.example.org/" },
    { flatFee: false }, { targeted: true }, { modelGenerated: true },
    { line: "Visit https://spam.example.org now" },
  ]) {
    assert.equal(validateSponsorDisclosure({ ...GOOD_SPONSOR, ...patch }).renderable, false, JSON.stringify(patch));
  }
  assert.equal(validateSponsorDisclosure(null).renderable, false);
});
