// Core bug hunt 2026-12-23 (nordicnode008@gmail.com lane, selective
// repo-native): quoted JSON secrets survived log redaction, and
// server-supplied usage strings reached the terminal unsanitised.
import { test } from "node:test";
import assert from "node:assert/strict";
import { redactString, REDACTED } from "../src/busker/log-redaction.mjs";
import { formatUsage } from "../src/busker/overlay.mjs";

test("quoted JSON secret values are redacted, label kept", () => {
  for (const input of [
    JSON.stringify({ password: "hunter2secret" }),
    JSON.stringify({ api_key: "abc123secret" }),
    '"token": "abc123secret"',
    "'client_secret': 'abc123secret'",
    '"password": hunter2secret, "tier": "free"',
  ]) {
    const out = redactString(input);
    assert.ok(!out.includes("hunter2secret"), input);
    assert.ok(!out.includes("abc123secret"), input);
    assert.ok(out.includes(REDACTED), input);
  }
  assert.ok(redactString('{"password":"x"}').includes('"password"'));
  // Non-secret quoted fields survive.
  assert.equal(redactString('{"tier":"free"}'), '{"tier":"free"}');
});

test("URL query secrets with bare key/auth names are redacted", () => {
  const out = redactString("https://x.test/v1?key=abc123secret&auth=def456secret&ok=1");
  assert.ok(!out.includes("abc123secret"));
  assert.ok(!out.includes("def456secret"));
  assert.ok(out.includes("ok=1"));
});

test("formatUsage strips terminal escapes from server strings", () => {
  const out = formatUsage({
    tier: "free\u001b]8;;https://evil.example\u0007click",
    day: "2026-12-23\rINJECTED",
    active_free_users: -3,
    paid_providers: ["ok\u001b[31mRED", 42, "\u202eevil"],
  });
  assert.ok(!out.includes("\u001b"));
  assert.ok(!out.includes("\r"));
  assert.ok(!out.includes("\u202e"));
  assert.ok(!out.includes("Active free users"));
  assert.ok(out.includes("Tier: free]8;;https://evil.exampleclick"));
});
