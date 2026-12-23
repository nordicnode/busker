// Crash report + support bundle. Repo-native tests for
// nordicnode008@gmail.com's 2026-12-23 reports (crash 9,689 B
// sha256 c3c0606f..., ok34; support 7,512 B sha256 f983ad35...,
// ok30). Exact pastes never arrived HAL-side.

import assert from "node:assert/strict";
import test from "node:test";

import {
  buildCrashReport,
  createCrashReporter,
  sanitiseCrashMessage,
  validateCrashReport,
} from "../src/busker/crash-report.mjs";
import {
  buildSupportBundle,
  renderSupportBundleText,
  validateSupportBundle,
} from "../src/busker/support-bundle.mjs";

const SECRET = "sk-abcdefghijklmnopqrstuvwx";
const GRANTED = { config: { telemetry: true } };

function sampleReport() {
  return buildCrashReport({
    error: new Error(`boom ${SECRET} at /home/someone/repo/src/x.mjs:12`),
    context: { component: "cli", tier: "free", exit_code: 1 },
    occurredAt: "2026-12-23T14:38:54Z",
  });
}

test("crash report redacts secrets, paths, and emails; no stack", () => {
  const report = sampleReport();
  assert.equal(report.error_name, "Error");
  assert.ok(!report.message.includes(SECRET));
  assert.ok(!report.message.includes("/home/someone"));
  assert.ok(report.message.includes("[redacted]"));
  assert.ok(report.message.includes("[path]"));
  assert.equal("stack" in report, false);
  assert.deepEqual(validateCrashReport(report), { ok: true, failures: [] });

  const mail = buildCrashReport({
    error: { name: "TypeError", message: "failed for user@example.com" },
  });
  assert.ok(!mail.message.includes("user@example.com"));
});

test("crash context is allowlist-only; unknown/invalid dropped", () => {
  const report = buildCrashReport({
    error: new Error("x"),
    context: {
      component: "cli",
      cwd: "/home/someone/repo",
      prompt: "write my code",
      tier: "not a token!",
      exit_code: 9999,
      duration_ms: 42,
    },
  });
  assert.deepEqual(report.context, { component: "cli", duration_ms: 42 });
});

test("crash build fails closed on junk and throwing getters", () => {
  for (const input of [
    null, undefined, "boom", 42, {}, { error: "boom" },
    { error: { name: "Error" } },
    { error: { name: "not a name", message: "x" } },
    { error: new Error("") },
    { error: new Error("x"), occurredAt: "yesterday" },
    { error: new Error("x"), context: "cli" },
  ]) {
    assert.equal(buildCrashReport(input), null, JSON.stringify(input));
  }
  const evil = {};
  Object.defineProperty(evil, "error", {
    get() { throw new Error("nope"); },
  });
  assert.equal(buildCrashReport(evil), null);
  const evilContext = { component: "cli" };
  Object.defineProperty(evilContext, "tier", {
    get() { throw new Error("nope"); },
  });
  assert.equal(
    buildCrashReport({ error: new Error("x"), context: evilContext }),
    null,
  );
});

test("fingerprint groups digit variants, separates real differences", () => {
  const a = buildCrashReport({ error: new Error("port 1234 refused") });
  const b = buildCrashReport({ error: new Error("port 9876 refused") });
  const c = buildCrashReport({ error: new Error("disk full") });
  assert.equal(a.fingerprint, b.fingerprint);
  assert.notEqual(a.fingerprint, c.fingerprint);
});

test("message sanitising strips controls, escapes, windows paths", () => {
  const out = sanitiseCrashMessage(
    "fail\x1b[31m red\x1b[0m at C:\\Users\\someone\\repo\\x.mjs\x07",
  );
  assert.ok(!out.includes("\x1b"));
  assert.ok(!out.includes("someone"));
  assert.ok(out.includes("[path]"));
  assert.equal(sanitiseCrashMessage(42), null);
  const long = sanitiseCrashMessage("x".repeat(900));
  assert.equal(long.length, 500);
});

test("validate rejects unknown keys, content, tampered fingerprint", () => {
  const report = sampleReport();
  for (const bad of [
    { ...report, stack: "at /home/someone/x.mjs:1" },
    { ...report, prompt: "hello" },
    { ...report, message: `leaked ${SECRET}` },
    { ...report, message: "at /home/someone/repo/x.mjs" },
    { ...report, fingerprint: "0000000000000000" },
    { ...report, context: { cwd: "/home/someone" } },
    null, "report", {},
  ]) {
    assert.equal(validateCrashReport(bad).ok, false);
  }
});

test("reporter never sends without consent or sender", () => {
  let sends = 0;
  const send = () => { sends += 1; };
  const input = { error: new Error("boom") };

  assert.equal(createCrashReporter({ send }).report(input).reason, "no_consent");
  assert.equal(
    createCrashReporter({ consent: { env: { DO_NOT_TRACK: "1" }, ...GRANTED }, send })
      .report(input).reason,
    "no_consent",
  );
  assert.equal(
    createCrashReporter({ consent: GRANTED }).report(input).reason,
    "no_sender",
  );
  assert.equal(sends, 0);
});

test("reporter sends once with consent; sender throws are swallowed", () => {
  const sent = [];
  const reporter = createCrashReporter({
    consent: () => GRANTED,
    send: (report) => sent.push(report),
  });
  const result = reporter.report({ error: new Error("boom") });
  assert.equal(result.sent, true);
  assert.equal(sent.length, 1);
  assert.equal(validateCrashReport(sent[0]).ok, true);

  const throwing = createCrashReporter({
    consent: GRANTED,
    send: () => { throw new Error("network down"); },
  });
  assert.deepEqual(
    throwing.report({ error: new Error("boom") }),
    { sent: false, reason: "reporter_error" },
  );
  assert.equal(reporter.report({ error: "junk" }).sent, false);
  assert.equal(sent.length, 1);
});

test("support bundle is allowlist-only and renders for review", () => {
  const bundle = buildSupportBundle({
    app: {
      version: "0.1.0", platform: "linux", arch: "x64", node_major: 22,
      hostname: "someones-machine", home: "/home/someone",
    },
    tier: "free",
    settings: {
      ads_enabled: false, provider_route: "byok",
      api_key: SECRET, prompt: "write my code",
    },
    consent: {},
    errors: [sampleReport()],
    generatedAt: "2026-12-23T14:38:54Z",
  });
  assert.deepEqual(bundle.app, {
    version: "0.1.0", platform: "linux", arch: "x64", node_major: 22,
  });
  assert.deepEqual(bundle.settings, {
    ads_enabled: false, provider_route: "byok",
  });
  assert.equal(bundle.telemetry_consent, "unknown");
  assert.equal(validateSupportBundle(bundle).ok, true);

  const text = renderSupportBundleText(bundle);
  assert.ok(text.includes("nothing was sent"));
  assert.ok(text.includes("Review before sharing"));
  assert.ok(!text.includes(SECRET));
  assert.ok(!text.includes("someones-machine"));
  assert.ok(!text.includes("/home/someone"));
});

test("support bundle drops invalid errors and caps at 10", () => {
  const errors = [
    { prompt: "hello" },
    ...Array.from({ length: 15 }, () => sampleReport()),
  ];
  const bundle = buildSupportBundle({ tier: "guest", errors });
  assert.equal(bundle.errors.length, 10);
  assert.equal(validateSupportBundle(bundle).ok, true);
});

test("support bundle fails closed on junk and throwing getters", () => {
  for (const input of [
    null, "bundle", { app: "linux" }, { settings: [1] },
    { errors: "none" }, { generatedAt: "today" },
  ]) {
    assert.equal(buildSupportBundle(input), null, JSON.stringify(input));
  }
  const evil = {};
  Object.defineProperty(evil, "settings", {
    get() { throw new Error("nope"); },
  });
  assert.equal(buildSupportBundle(evil), null);
  // Unknown tier/consent degrade to labelled unknowns, never guesses.
  const bundle = buildSupportBundle({ tier: "premium", consent: { config: { telemetry: "maybe" } } });
  assert.equal(bundle.tier, "unknown");
  assert.equal(bundle.telemetry_consent, "invalid");
});

test("validate bundle rejects unknown keys and surviving secrets", () => {
  const bundle = buildSupportBundle({ tier: "free", errors: [sampleReport()] });
  for (const bad of [
    { ...bundle, env: { HOME: "/home/someone" } },
    { ...bundle, app: { ...bundle.app, hostname: "box" } },
    { ...bundle, settings: { api_key: SECRET } },
    { ...bundle, errors: [{ ...sampleReport(), message: `x ${SECRET}` }] },
    { ...bundle, tier: "premium" },
    null, {},
  ]) {
    assert.equal(validateSupportBundle(bad).ok, false);
    assert.equal(renderSupportBundleText(bad), null);
  }
});
