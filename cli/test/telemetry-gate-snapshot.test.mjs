// Regression: the telemetry gate must send exactly the values it
// validated. It used to validate, then re-read payload[key] to build
// the event, so a getter (or a caller mutating the object) could
// swap a validated token for content, and a getter that threw on
// the second read crashed emit() despite "telemetry must never break
// the CLI".
import test from "node:test";
import assert from "node:assert/strict";

import {
  createTelemetryGate,
  gateTelemetryEvent,
} from "../src/busker/telemetry-consent.mjs";

const CONSENT = { env: { BUSKER_TELEMETRY: "1" } };

function flipping(after, late) {
  let reads = 0;
  const payload = {};
  Object.defineProperty(payload, "event", {
    enumerable: true,
    get() {
      reads += 1;
      if (reads > after) {
        if (late instanceof Error) throw late;
        return late;
      }
      return "turn";
    },
  });
  return payload;
}

test("gate sends the validated value, never a later re-read", () => {
  const gated = gateTelemetryEvent(
    flipping(1, "PROMPT: secret source code"), CONSENT);
  assert.equal(gated.send, true);
  assert.deepEqual({ ...gated.event }, { event: "turn" });
});

test("emit never throws on a payload whose getter throws", () => {
  let sent = null;
  const gate = createTelemetryGate({
    consent: CONSENT, send: (event) => { sent = event; },
  });
  const result = gate.emit(flipping(1, new Error("boom")));
  assert.equal(result.sent, true);
  assert.deepEqual({ ...sent }, { event: "turn" });
  // A getter that throws on the very first read is refused, not thrown.
  const refused = gate.emit(flipping(0, new Error("boom")));
  assert.equal(refused.sent, false);
});
