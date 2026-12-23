// Telemetry consent gate. Repo-native tests for
// nordicnode008@gmail.com's 2026-12-23 report (telemetry-consent.ts
// 11172B sha256 09261450..., test 5783B ok45, default-off unknown
// deny opt-out wins). Exact paste never arrived.

import assert from "node:assert/strict";
import test from "node:test";

import {
  createTelemetryGate,
  gateTelemetryEvent,
  parseConsentValue,
  resolveTelemetryConsent,
  telemetryAllowed,
  validateTelemetryPayload,
} from "../src/busker/telemetry-consent.mjs";

const EVENT = {
  event: "command_run", version: "0.1.0", platform: "linux",
  arch: "x64", tier: "free", lang: "gdscript", turn: 4,
  cache_hit_bps: 9100, success: true,
};

test("default off: no consent anywhere denies", () => {
  for (const input of [{}, { env: {} }, { config: {} }, { stored: null },
    { env: {}, config: {}, stored: {} }, undefined]) {
    const result = resolveTelemetryConsent(input);
    assert.equal(result.allowed, false);
    assert.equal(result.state, "unknown");
    assert.equal(result.reason, "no_consent_default_off");
  }
  assert.equal(telemetryAllowed({}), false);
});

test("explicit opt-in in any source grants", () => {
  for (const input of [
    { env: { BUSKER_TELEMETRY: "on" } },
    { env: { BUSKER_TELEMETRY_CONSENT: "granted" } },
    { config: { telemetry: true } },
    { config: { telemetry_consent: "opt-in" } },
    { config: { telemetry: { consent: "yes" } } },
    { stored: { consent: "1" } },
    { stored: true },
  ]) {
    assert.equal(resolveTelemetryConsent(input).allowed, true,
      JSON.stringify(input));
  }
});

test("opt-out wins over a grant in any other source", () => {
  for (const input of [
    { env: { BUSKER_TELEMETRY: "off" }, config: { telemetry: true } },
    { env: { BUSKER_TELEMETRY: "on" }, config: { telemetry: false } },
    { config: { telemetry: true }, stored: { opted_out: true } },
    { env: { BUSKER_TELEMETRY: "on", DO_NOT_TRACK: "1" } },
    { config: { telemetry: { consent: "yes", opt_out: true } } },
  ]) {
    const result = resolveTelemetryConsent(input);
    assert.equal(result.allowed, false, JSON.stringify(input));
    assert.equal(result.state, "denied");
    assert.equal(result.reason, "opted_out");
  }
});

test("DO_NOT_TRACK honoured; 0 is not consent", () => {
  for (const value of ["1", "true", "yes", "on", true, 1]) {
    assert.equal(
      resolveTelemetryConsent({ env: { DO_NOT_TRACK: value } }).allowed,
      false, String(value));
  }
  // DO_NOT_TRACK=0 alone still default-off, and does not block a
  // separate explicit opt-in.
  assert.equal(
    resolveTelemetryConsent({ env: { DO_NOT_TRACK: "0" } }).allowed, false);
  assert.equal(resolveTelemetryConsent({
    env: { DO_NOT_TRACK: "0", BUSKER_TELEMETRY: "on" },
  }).allowed, true);
});

test("unknown and garbled consent fail closed", () => {
  for (const input of [
    { env: { BUSKER_TELEMETRY: "maybe" } },
    { env: { BUSKER_TELEMETRY: "2" }, config: { telemetry: true } },
    { config: { telemetry: "sometimes" } },
    { config: { telemetry: ["yes"] } },
    { stored: { opted_out: "yes" } },
    { env: "on" },
    "on",
    42,
  ]) {
    assert.equal(resolveTelemetryConsent(input).allowed, false,
      JSON.stringify(input));
  }
  assert.equal(parseConsentValue(""), "unknown");
  assert.equal(parseConsentValue(undefined), "unknown");
  assert.equal(parseConsentValue(" ON "), "granted");
  assert.equal(parseConsentValue("off"), "denied");
  assert.equal(parseConsentValue({}), "invalid");
});

test("throwing getters deny instead of granting", () => {
  const hostile = {};
  Object.defineProperty(hostile, "telemetry", {
    enumerable: true,
    get() { throw new Error("boom"); },
  });
  assert.equal(
    resolveTelemetryConsent({ config: hostile }).allowed, false);
  const hostileEnv = {};
  Object.defineProperty(hostileEnv, "BUSKER_TELEMETRY", {
    enumerable: true,
    get() { throw new Error("boom"); },
  });
  assert.equal(resolveTelemetryConsent({
    env: hostileEnv, config: { telemetry: true },
  }).allowed, false);
});

test("payload: coarse aggregate passes, copy is allowlisted", () => {
  assert.equal(validateTelemetryPayload(EVENT).ok, true);
  const gated = gateTelemetryEvent(EVENT, { config: { telemetry: true } });
  assert.equal(gated.send, true);
  assert.deepEqual({ ...gated.event }, EVENT);
  assert.equal(Object.isFrozen(gated.event), true);
});

test("payload: code/prompt/path/repo/identity rejected, not stripped", () => {
  for (const key of ["code", "prompt", "path", "repo", "cwd", "diff",
    "message", "content", "email", "user_id", "ip", "api_key",
    "session_id", "hostname", "stack", "surprise"]) {
    const payload = { ...EVENT, [key]: "x" };
    assert.equal(validateTelemetryPayload(payload).ok, false, key);
    const gated = gateTelemetryEvent(payload,
      { config: { telemetry: true } });
    assert.equal(gated.send, false, key);
    assert.equal(gated.event, null, key);
  }
});

test("payload: junk values, nesting, missing event fail", () => {
  for (const payload of [
    { ...EVENT, event: "my secret project" },
    { ...EVENT, platform: "/home/user/project" },
    { ...EVENT, turn: -1 },
    { ...EVENT, turn: 1.5 },
    { ...EVENT, cache_hit_bps: 10001 },
    { ...EVENT, success: "yes" },
    { ...EVENT, lang: { nested: true } },
    { version: "0.1.0" },
    {},
    null,
    [],
    "command_run",
  ]) {
    assert.equal(validateTelemetryPayload(payload).ok, false,
      JSON.stringify(payload));
  }
});

test("gate: no consent means sender is never called", () => {
  let calls = 0;
  const gate = createTelemetryGate({
    consent: {},
    send: () => { calls += 1; },
  });
  const result = gate.emit(EVENT);
  assert.equal(result.sent, false);
  assert.equal(result.reason, "no_consent_default_off");
  assert.equal(calls, 0);
});

test("gate: consented valid event sent once; opt-out stops it at once", () => {
  const sent = [];
  const gate = createTelemetryGate({
    consent: { config: { telemetry: true } },
    send: (event) => sent.push(event),
  });
  assert.equal(gate.emit(EVENT).sent, true);
  assert.equal(sent.length, 1);
  assert.deepEqual({ ...sent[0] }, EVENT);
  const stopped = gate.emit(EVENT, { env: { DO_NOT_TRACK: "1" } });
  assert.equal(stopped.sent, false);
  assert.equal(stopped.reason, "opted_out");
  assert.equal(sent.length, 1);
});

test("gate: invalid payload and throwing sender never throw", () => {
  const gate = createTelemetryGate({
    consent: { config: { telemetry: true } },
    send: () => { throw new Error("network down"); },
  });
  assert.equal(gate.emit({ ...EVENT, prompt: "secret" }).sent, false);
  const result = gate.emit(EVENT);
  assert.equal(result.sent, false);
  assert.equal(result.reason, "send_failed");
  const noSender = createTelemetryGate({
    consent: { config: { telemetry: true } },
  });
  assert.equal(noSender.emit(EVENT).reason, "no_sender");
});
