import { test } from "node:test";
import assert from "node:assert/strict";
import {
  contrastRatio, assessStatusIndicator,
  assessTerminalAccessibility, renderPlainText,
} from "../src/busker/accessibility.mjs";
import { taxOnMinor, assessTaxDetermination } from "../src/busker/tax-gate.mjs";
import {
  scanForSecrets, assessEndpoint, assessReleaseSecurity,
} from "../src/busker/security-gate.mjs";

test("contrast: black on white is 21, junk is null", () => {
  assert.ok(Math.abs(contrastRatio("#000000", "#ffffff") - 21) < 0.01);
  assert.equal(contrastRatio("red", "#ffffff"), null);
  assert.equal(contrastRatio(null, "#ffffff"), null);
});

test("status needs a text label, colour alone refused", () => {
  assert.equal(assessStatusIndicator({ color: "green" }).ok, false);
  assert.equal(assessStatusIndicator({ label: "  " }).ok, false);
  assert.deepEqual(assessStatusIndicator({ label: " Pool $0 " }),
    { ok: true, label: "Pool $0" });
});

test("accessibility: NO_COLOR wins, low contrast and flashing refused", () => {
  const low = [{ foreground: "#777777", background: "#888888" }];
  assert.equal(assessTerminalAccessibility({ colorPairs: low }).ok, false);
  assert.equal(
    assessTerminalAccessibility({ colorPairs: low, noColorPresent: true })
      .colorEnabled, false);
  assert.equal(assessTerminalAccessibility({ flashesPerSecond: 4 }).ok, false);
  assert.equal(assessTerminalAccessibility({ blink: true }).ok, false);
  assert.equal(
    assessTerminalAccessibility({ animated: true, reducedMotion: true })
      .animated, false);
  assert.equal(assessTerminalAccessibility(null).ok, false);
});

test("plain text strips ANSI and box drawing, keeps words", () => {
  assert.equal(renderPlainText("\x1b[31m── Pool $0 ──\x1b[0m"), "   Pool $0");
  assert.equal(renderPlainText(42), "");
});

test("tax arithmetic is exact integer half-up", () => {
  assert.equal(taxOnMinor(10000, 2000), 2000);
  assert.equal(taxOnMinor(999, 2000), 200);
  assert.equal(taxOnMinor(1.5, 2000), null);
  assert.equal(taxOnMinor(100, 99999), null);
});

const sale = {
  jurisdiction: "GB", treatment: "vat", rateBps: 2000,
  amountMinor: 10000, taxIncludedInPrice: false,
  determinationRecorded: true,
};

test("tax determination recorded but sale never authorised", () => {
  const r = assessTaxDetermination(sale);
  assert.equal(r.ok, true);
  assert.equal(r.taxMinor, 2000);
  assert.equal(r.totalMinor, 12000);
  assert.equal(r.saleAuthorized, false);
  assert.equal(assessTaxDetermination({ ...sale, jurisdiction: "?" }).ok, false);
  assert.equal(
    assessTaxDetermination({ ...sale, determinationRecorded: false }).ok, false);
  assert.equal(
    assessTaxDetermination({ ...sale, taxIncludedInPrice: undefined }).ok, false);
});

test("reverse charge needs VAT id + evidence; exempt needs basis", () => {
  const rc = { ...sale, treatment: "reverse_charge" };
  assert.equal(assessTaxDetermination(rc).ok, false);
  assert.equal(assessTaxDetermination(
    { ...rc, vatId: "DE123456789", vatEvidenceOnFile: true }).ok, true);
  assert.equal(assessTaxDetermination(
    { ...sale, treatment: "exempt" }).ok, false);
  assert.equal(assessTaxDetermination(
    { ...sale, treatment: "exempt", exemptBasis: "charity relief" }).ok, true);
});

test("secret scan counts without echoing", () => {
  assert.equal(scanForSecrets("clean text"), 0);
  assert.ok(scanForSecrets("key sk-abcdefghijklmnopqrstuv") >= 1);
  assert.equal(scanForSecrets(null), null);
});

test("endpoints must be https named public hosts", () => {
  assert.equal(assessEndpoint("https://api.busker.dev/v1").ok, true);
  assert.equal(assessEndpoint("http://api.busker.dev").ok, false);
  assert.equal(assessEndpoint("https://user:pw@api.busker.dev").ok, false);
  assert.equal(assessEndpoint("https://127.0.0.1/x").ok, false);
  assert.equal(assessEndpoint("https://x.example.com").ok, false);
});

const release = {
  scannedText: "no secrets here",
  findings: [{ severity: "low" }],
  sbomPresent: true,
  artefactSha256: "a".repeat(64),
  endpoints: ["https://api.busker.dev"],
};

test("release gate: ready for review, never authorised", () => {
  const r = assessReleaseSecurity(release);
  assert.equal(r.ok, true);
  assert.equal(r.releaseAuthorized, false);
  assert.equal(assessReleaseSecurity(
    { ...release, findings: [{ severity: "high" }] }).ok, false);
  assert.equal(assessReleaseSecurity(
    { ...release, findings: [{ severity: "?" }] }).ok, false);
  assert.equal(assessReleaseSecurity(
    { ...release, sbomPresent: false }).ok, false);
  assert.equal(assessReleaseSecurity(
    { ...release, scannedText: "ghp_abcdefghijklmnopqrstuv" }).ok, false);
  assert.equal(assessReleaseSecurity(null).ok, false);
});
