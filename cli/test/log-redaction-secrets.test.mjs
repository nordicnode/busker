// Regression: any-case secret assignments and CLI secret flags must
// not survive redaction. Previously only ENV_STYLE_KEY=... and a few
// header names were caught, so "password=hunter2" reached crash
// reports and support bundles verbatim.
import test from "node:test";
import assert from "node:assert/strict";

import { redactString } from "../src/busker/log-redaction.mjs";
import { sanitiseCrashMessage } from "../src/busker/crash-report.mjs";

const SECRET = "hunter2Zq9";

test("lowercase/mixed-case secret assignments are redacted", () => {
  for (const line of [
    `password=${SECRET}`,
    `login failed, password: ${SECRET}`,
    `Password = ${SECRET}`,
    `token=${SECRET}`,
    `refresh_token=${SECRET}`,
    `client_secret: ${SECRET}`,
    `secret=${SECRET}`,
    `db_passwd=${SECRET}`,
    `aws_access_key=${SECRET}`,
    `credentials=${SECRET}`,
    `--password ${SECRET}`,
    `--password=${SECRET}`,
    `--token ${SECRET}`,
  ]) {
    const out = redactString(line);
    assert.ok(!out.includes(SECRET), `${line} -> ${out}`);
  }
});

test("crash messages do not carry lowercase secrets", () => {
  const out = sanitiseCrashMessage(`connect failed: password=${SECRET}`);
  assert.ok(!out.includes(SECRET), out);
});

test("benign counters and token counts are left alone", () => {
  for (const line of [
    "turn 42 ok, 6 ads cap",
    "input_tokens=500 output_tokens=20",
    "cached tokens: 12",
  ]) {
    assert.equal(redactString(line), line);
  }
});

// Bug hunt a3fc477..77274be: the generic header rule redacted only
// the scheme word of an Authorization value, so the credential that
// followed a non-Bearer/Basic scheme (GitHub's legacy "token <40 hex>",
// "Bot", "Api-Key") or a short Bearer survived verbatim.
test("Authorization header value is redacted whatever the scheme", () => {
  const secrets = [
    ["Authorization: token 0123456789abcdef0123456789abcdef01234567", "0123456789abcdef"],
    ["authorization: Token r8f9xk2", "r8f9xk2"],
    ["Authorization: Bearer 1234567", "1234567"],
    ["Authorization: Bot MTk4NjIyNDgzNDcxOTI1MjQ4.Cl2FMQ", "MTk4NjIy"],
    ["Proxy-Authorization: Api-Key zq7Hc2LmV", "zq7Hc2LmV"],
    ["authorization=Bearer short1", "short1"],
  ];
  for (const [line, secret] of secrets) {
    const out = redactString(line);
    assert.ok(!out.includes(secret), `${line} -> ${out}`);
    assert.ok(out.includes("[redacted]"), out);
  }
  // Only the header value goes: following lines are untouched.
  const multi = redactString("Authorization: token abc123\nstatus 200");
  assert.ok(!multi.includes("abc123"), multi);
  assert.equal(multi.split("\n")[1], "status 200");
});
