// Claims register, telemetry-absence scanner, licence allowlist.
// Repo-native tests for nordicnode008@gmail.com's 2026-12-23 legal
// reports (claims ok / banned-unregistered-expired fail; telemetry
// ok28 default-deny + ad payload code/prompt reject; licence ok31
// allowlist-only UNKNOWN/GPL/NC deny). Exact pastes never arrived.

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { validateClaims } from "../scripts/claims-register-validator.mjs";
import { ALLOW, validateAllowlist, validateInventory } from "../scripts/licence-validator.mjs";
import {
  scanDirs,
  validateAdPayload,
} from "../scripts/telemetry-absence-scanner.mjs";

const NOW = "2026-12-23";
const register = {
  claims: [
    { id: "free-tier", text: "Free tier funded by sponsors", status: "approved", evidence: "plan.md s0", expires: "2027-06-01" },
    { id: "unlimited", text: "Unlimited free inference", status: "banned" },
    { id: "old-price", text: "Plus is $5", status: "approved", evidence: "plan.md", expires: "2026-01-01" },
    { id: "soon", text: "Coming soon", status: "pending" },
  ],
};

test("claims: approved unexpired used claim passes", () => {
  const clean = { claims: register.claims.filter((c) => c.id !== "old-price") };
  assert.equal(validateClaims(clean, ["free-tier"], NOW).ok, true);
  // A register still carrying an expired approved claim is stale.
  assert.equal(validateClaims(register, ["free-tier"], NOW).ok, false);
});

test("claims: banned, unregistered, expired, pending used claims fail", () => {
  for (const id of ["unlimited", "never-registered", "old-price", "soon"]) {
    const result = validateClaims(register, [id], NOW);
    assert.equal(result.ok, false, id);
    assert.ok(result.failures.some((f) => f.startsWith(`${id}:`)), id);
  }
});

test("claims: register defects fail closed", () => {
  const bad = { claims: [
    { id: "a", text: "x", status: "approved", expires: "2027-01-01" },
    { id: "a", text: "y", status: "approved", evidence: "e", expires: "2027-01-01" },
    { id: "b", text: "", status: "weird" },
    { text: "no id", status: "approved", evidence: "e", expires: "2027-01-01" },
  ] };
  const result = validateClaims(bad, [], NOW);
  assert.equal(result.ok, false);
  assert.ok(result.failures.length >= 4);
  assert.equal(validateClaims(null, [], NOW).ok, false);
  assert.equal(validateClaims(register, [], "not-a-date").ok, false);
});

test("telemetry scanner: vendor and endpoint hits flagged, clean tree passes", () => {
  const root = mkdtempSync(join(tmpdir(), "busker-telemetry-"));
  mkdirSync(join(root, "cli/src"), { recursive: true });
  writeFileSync(join(root, "cli/src/clean.mjs"), "export const x = 1;\n");
  assert.deepEqual(scanDirs(["cli/src"], root), []);
  writeFileSync(join(root, "cli/src/bad.mjs"),
    "import dd from 'datadog';\nnavigator.sendBeacon('https://analytics.example.com/collect');\n");
  const hits = scanDirs(["cli/src"], root);
  assert.equal(hits.length, 2);
});

test("telemetry scanner: real CLI tree is clean", () => {
  assert.deepEqual(scanDirs(["cli/src", "cli/bin"]), []);
});

test("ad payload: coarse tags only pass", () => {
  assert.equal(validateAdPayload({
    lang: "gdscript", engine: "gemini", task: "gamedev",
    country: "US", tier: "free", turn: 4, placement: "house",
  }).ok, true);
  assert.equal(validateAdPayload({}).ok, true);
});

test("ad payload: code/prompt/path/repo and unknown keys rejected", () => {
  for (const key of ["code", "prompt", "path", "repo", "cwd", "diff", "email", "surprise"]) {
    const result = validateAdPayload({ lang: "rust", [key]: "x" });
    assert.equal(result.ok, false, key);
  }
  assert.equal(validateAdPayload({ lang: "my secret project name" }).ok, false);
  assert.equal(validateAdPayload({ turn: -1 }).ok, false);
  assert.equal(validateAdPayload(null).ok, false);
  assert.equal(validateAdPayload([]).ok, false);
});

test("licence allowlist: permissive expressions pass", () => {
  const inv = { packages: [
    { name: "a", licence: "MIT" },
    { name: "b", licence: "(MIT OR Apache-2.0)" },
    { name: "c", licence: "BSD-3-Clause AND ISC" },
    { name: "d", licence: "GPL-3.0-only", disposition: "excluded" },
  ] };
  assert.deepEqual(validateAllowlist(inv).bad, []);
  assert.ok(ALLOW.includes("MIT") && !ALLOW.includes("GPL-3.0-only"));
});

test("licence allowlist: UNKNOWN/GPL/NC/LGPL/CC-BY/custom fail shipped", () => {
  for (const licence of ["UNKNOWN", "GPL-3.0-only", "CC-BY-NC-4.0",
    "LGPL-3.0-or-later", "CC-BY-4.0", "LicenseRef-Proprietary",
    "MIT AND GPL-2.0-only", "Apache-2.0 WITH LLVM-exception", "", null]) {
    const { bad } = validateAllowlist({ packages: [{ name: "x", licence }] });
    assert.equal(bad.length, 1, String(licence));
  }
});

test("licence deny list unchanged: LGPL not denied as GPL", () => {
  const { bad } = validateInventory({ packages: [
    { name: "a", licence: "LGPL-3.0-or-later" },
    { name: "b", licence: "GPL-3.0-only" },
    { name: "c", licence: "UNKNOWN" },
  ] });
  assert.deepEqual(bad.map((b) => b.name), ["b", "c"]);
});
