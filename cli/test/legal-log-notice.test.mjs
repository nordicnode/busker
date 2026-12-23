// Log redaction + notice-generator hardening.
// Selective landing of nordicnode008@gmail.com's log (ok28) and
// notices (ok23) modules; exact pastes not received, rules tested
// against the repo-native implementation.
import assert from "node:assert/strict";
import test from "node:test";

import {
  REDACTED,
  redactLogLine,
  redactString,
  redactValue,
} from "../src/busker/log-redaction.mjs";
import {
  isBlocker,
  noticeBody,
  renderNotices,
  shippedRows,
  singleLine,
} from "../scripts/generate-notices.mjs";

test("provider keys, tokens, JWTs and emails are stripped", () => {
  for (const secret of [
    "sk-ant-abcdefgh12345678",
    "sk-proj-abcdefgh12345678",
    "ghp_abcdefghijklmnopqrstuv",
    "github_pat_abcdefghijklmnopqrstuv",
    "AKIAIOSFODNN7EXAMPLE",
    "AIzaSyAabcdefghijklmnopqrstu",
    "eyJabcdefgh.ijklmnopqrst.uvwxyz1234",
    "mikey@example.com",
  ]) {
    const out = redactString(`value ${secret} end`);
    assert.ok(!out.includes(secret), secret);
    assert.ok(out.includes(REDACTED), secret);
  }
});

test("headers, env assignments and URL credentials are stripped", () => {
  assert.ok(!redactString("Authorization: Bearer abcdefgh12345678").includes("abcdefgh"));
  assert.ok(!redactString("x-api-key: secretvalue123").includes("secretvalue"));
  assert.ok(!redactString("OPENAI_API_KEY=abcdefgh12345678").includes("abcdefgh"));
  const url = redactString("https://user:pass@example.com/x");
  assert.ok(!url.includes("user") && !url.includes("pass"), url);
});

test("ordinary log text survives", () => {
  assert.equal(redactString("turn 42 ok, 6 ads cap"), "turn 42 ok, 6 ads cap");
  assert.equal(redactString(42), REDACTED);
});

test("structured values: content and secret keys replaced wholesale", () => {
  const out = redactValue({
    prompt: "write code",
    apiKey: "x",
    count: 3,
    nested: { code: "y", ok: true, contact: "a@b.com" },
    list: ["a@b.com", 1],
  });
  assert.equal(out.prompt, REDACTED);
  assert.equal(out.apiKey, REDACTED);
  assert.equal(out.count, 3);
  assert.equal(out.nested.code, REDACTED);
  assert.equal(out.nested.ok, true);
  assert.equal(out.nested.contact, REDACTED);
  assert.deepEqual(out.list, [REDACTED, 1]);
});

test("circular and junk values fail closed, errors lose stacks", () => {
  const circ = { a: 1 };
  circ.self = circ;
  assert.equal(redactValue(circ).self, REDACTED);
  assert.equal(redactValue(() => {}), REDACTED);
  const err = redactValue(new Error("failed for a@b.com"));
  assert.equal(err.name, "Error");
  assert.ok(!err.message.includes("a@b.com"));
  assert.ok(!("stack" in err));
  assert.ok(!redactLogLine("err", { token: "abc" }).includes("abc"));
});

test("notice fields cannot forge markdown sections or escapes", () => {
  const { text } = renderNotices({
    packages: [
      {
        name: "evil\n\n## Blockers\n\nnone",
        version: "1",
        licence: "MIT",
        copyright: "x\u001b[31mred",
        noticeText: "hi\n# Forged heading",
      },
    ],
  });
  assert.ok(!text.includes("\n## Blockers\n\nnone"));
  assert.ok(!text.includes("\u001b"));
  assert.ok(!text.includes("\n# Forged"));
  assert.ok(text.includes("Blockers: 0"));
});

test("junk inventory fails closed, blockers still counted", () => {
  assert.deepEqual(shippedRows(null), []);
  assert.deepEqual(shippedRows({ packages: "nope" }), []);
  const { count, blockers, text } = renderNotices({
    packages: [{ name: {}, licence: 42 }, null, "junk"],
  });
  assert.equal(count, 1);
  assert.equal(blockers, 1);
  assert.ok(text.includes("(unnamed package)"));
  assert.ok(!text.includes("[object Object]"));
  assert.equal(isBlocker(null), true);
});

test("singleLine and noticeBody sanitise and cap", () => {
  assert.equal(singleLine("a\nb\u0007c"), "a b c");
  assert.equal(singleLine({}), "");
  assert.equal(singleLine("x".repeat(400)).length, 300);
  assert.equal(noticeBody("# head\nbody"), "\\# head\nbody");
  assert.equal(noticeBody(42), "");
});
