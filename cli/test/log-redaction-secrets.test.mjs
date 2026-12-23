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
