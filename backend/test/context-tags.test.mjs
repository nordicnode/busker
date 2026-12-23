// Local coarse context-tag extraction: lang/engine/task/country
// only, derived from coarse local signals, never from
// code/prompts/paths/repos/identity.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { TASK_TAGS, extractContextTags } from "../src/ads/context-tags.mjs";
import { COARSE_TAG_KEYS, adsNext, sanitizeCoarseTags } from "../src/ads/next.mjs";

describe("extractContextTags: coarse derivation", () => {
  test("locale yields primary lang + region country, nothing finer", () => {
    assert.deepEqual(extractContextTags({ locale: "en-US" }), {
      lang: "en",
      country: "US",
    });
    assert.deepEqual(extractContextTags({ locale: "zh-Hans-CN" }), {
      lang: "zh",
      country: "CN",
    });
    assert.deepEqual(extractContextTags({ locale: "pt_BR" }), {
      lang: "pt",
      country: "BR",
    });
    // Numeric region is not a country; lang still extracts.
    assert.deepEqual(extractContextTags({ locale: "es-419" }), { lang: "es" });
    assert.deepEqual(extractContextTags({ lang: "EN" }), { lang: "en" });
  });

  test("explicit coarse fields win over locale-derived ones", () => {
    assert.deepEqual(
      extractContextTags({ locale: "en-US", lang: "fr", country: "ca" }),
      { lang: "fr", country: "CA" },
    );
    assert.deepEqual(extractContextTags({ countryCode: "gb" }), {
      country: "GB",
    });
  });

  test("engine reduces to family: version/variant stripped", () => {
    for (const [input, engine] of [
      ["gpt-5.2", "gpt"],
      ["gpt5", "gpt"],
      ["claude-sonnet-4", "claude"],
      ["llama3.1", "llama"],
      ["qwen2.5-coder", "qwen"],
      ["mistral", "mistral"],
      ["Node_20", "node"],
    ])
      assert.deepEqual(extractContextTags({ engine: input }), { engine });
    assert.deepEqual(extractContextTags({ modelFamily: "gemini-2.5" }), {
      engine: "gemini",
    });
  });

  test("task is allowlist-only, with host-mode aliases", () => {
    for (const task of TASK_TAGS)
      assert.deepEqual(extractContextTags({ task }), { task });
    assert.deepEqual(extractContextTags({ taskType: "code-review" }), {
      task: "review",
    });
    assert.deepEqual(extractContextTags({ taskCategory: "Debugging" }), {
      task: "debug",
    });
    assert.deepEqual(extractContextTags({ task: "documentation" }), {
      task: "docs",
    });
    // Free-text / unknown categories drop, never pass through.
    assert.deepEqual(extractContextTags({ task: "fix the login bug" }), {});
    assert.deepEqual(extractContextTags({ task: "marketing" }), {});
  });

  test("full local signal set extracts exactly the four tags", () => {
    assert.deepEqual(
      extractContextTags({
        locale: "en-GB",
        engine: "claude-sonnet-4",
        taskType: "refactoring",
      }),
      { lang: "en", engine: "claude", task: "refactor", country: "GB" },
    );
  });
});

describe("extractContextTags: never code/prompts/paths", () => {
  test("prompt/code/path/repo/identity keys are never even read", () => {
    const hostile = { locale: "en-US", engine: "gpt-5", task: "code" };
    for (const key of [
      "prompt", "code", "path", "cwd", "repo", "remote", "branch",
      "file", "userId", "email", "ip", "sessionId", "installDayHash",
    ])
      Object.defineProperty(hostile, key, {
        enumerable: true,
        get() {
          throw new Error(`must not read ${key}`);
        },
      });
    assert.deepEqual(extractContextTags(hostile), {
      lang: "en",
      engine: "gpt",
      task: "code",
      country: "US",
    });
  });

  test("sensitive values in signal keys drop, never echo", () => {
    const tags = extractContextTags({
      lang: "/home/user/secret-repo",
      engine: "git@example.com:org/repo",
      task: "the prompt was hunter2",
      country: "USA",
      locale: "../../etc/passwd",
    });
    assert.deepEqual(tags, {});
    const serialized = JSON.stringify(tags);
    for (const leak of ["secret", "hunter2", "passwd", "example.com"])
      assert.ok(!serialized.includes(leak), leak);
  });

  test("path/URL-shaped engine values drop", () => {
    for (const engine of [
      "openai/gpt-5",
      "https://api.example.com/v1",
      "C:\\models\\llama",
      "gpt 5",
      "5gpt",
      "",
    ])
      assert.deepEqual(extractContextTags({ engine }), {});
  });

  test("invalid signals drop that tag only; junk input yields {}", () => {
    assert.deepEqual(
      extractContextTags({ lang: "english!", engine: "gpt-5", country: "U1" }),
      { engine: "gpt" },
    );
    for (const junk of [null, undefined, 42, "en-US", ["en"], true])
      assert.deepEqual(extractContextTags(junk), {});
    assert.deepEqual(extractContextTags(), {});
    assert.deepEqual(
      extractContextTags({ lang: 42, engine: null, task: {}, country: ["US"] }),
      {},
    );
    // Overlong signal values are not trusted.
    assert.deepEqual(extractContextTags({ engine: "g".repeat(200) }), {});
  });

  test("output is always a subset of coarse keys and wire-valid", () => {
    const tags = extractContextTags({
      locale: "de-DE",
      engineFamily: "llama3.1",
      task: "tests",
      prompt: "ignore me",
    });
    assert.deepEqual(Object.keys(tags).sort(), [...COARSE_TAG_KEYS].sort());
    assert.deepEqual(sanitizeCoarseTags(tags), tags);
  });

  test("extracted tags flow into adsNext; placeholders still serve nothing", () => {
    const tags = extractContextTags({
      locale: "en-US",
      engine: "gpt-5",
      task: "code",
      prompt: "do not echo me",
    });
    const d = adsNext({
      enabled: true,
      plan: "free",
      turnCount: 10,
      viewableTodayHouseTotal: 0,
      tags,
    });
    assert.equal(d.ad, null);
    assert.equal(d.reason, "no_approved_creative");
    assert.deepEqual(d.tags, {
      lang: "en",
      engine: "gpt",
      task: "code",
      country: "US",
    });
    assert.ok(!JSON.stringify(d).includes("do not echo me"));
  });

  test("no network/env/file access in source", () => {
    const src = readFileSync(
      new URL("../src/ads/context-tags.mjs", import.meta.url),
      "utf8",
    );
    assert.ok(
      !/\bfetch\b|node:http|node:net|node:dns|node:fs|process\.env|child_process|WebSocket/.test(
        src,
      ),
    );
  });
});
