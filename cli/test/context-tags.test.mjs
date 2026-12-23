// Local coarse context tags: lang/engine/task/country only, closed
// vocabularies, never code/prompts/paths/repo/remotes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COARSE_TAG_KEYS,
  LANG_TAGS,
  ENGINE_TAGS,
  TASK_TAGS,
  extractContextTags,
  sanitizeContextTags,
  contextTagList,
  parseContextTagList,
} from "../src/busker/context-tags.mjs";

test("extracts the four coarse tags, fixed key order", () => {
  const tags = extractContextTags({
    country: "us", task: "coding", engine: "claude", lang: "javascript",
  });
  assert.deepEqual(tags, {
    lang: "javascript", engine: "claude", task: "coding", country: "US",
  });
  assert.deepEqual(Object.keys(tags), [...COARSE_TAG_KEYS]);
});

test("aliases and case/whitespace normalize to vocabulary", () => {
  assert.deepEqual(
    extractContextTags({ language: " TS ", modelFamily: "Anthropic", taskCategory: "debug", countryCode: "gb" }),
    { lang: "typescript", engine: "claude", task: "debugging", country: "GB" },
  );
  assert.equal(extractContextTags({ lang: "C++" }).lang, "cpp");
  assert.equal(extractContextTags({ lang: "golang" }).lang, "go");
  assert.equal(extractContextTags({ engine: "ollama" }).engine, "local");
});

test("unknown/free-text values drop, never pass through", () => {
  // A project name, a prompt word, a path fragment: none are vocabulary.
  assert.deepEqual(extractContextTags({ lang: "secretproject" }), {});
  assert.deepEqual(extractContextTags({ task: "fix the login bug" }), {});
  assert.deepEqual(extractContextTags({ engine: "claude-sonnet-4-5" }), {});
  assert.deepEqual(extractContextTags({ lang: "javascript;rm" }), {});
  assert.deepEqual(extractContextTags({ lang: "../javascript" }), {});
  assert.deepEqual(extractContextTags({ lang: 42, engine: null, task: {}, country: ["US"] }), {});
});

test("prompt/code/path/repo/remote fields are never accessed", () => {
  const bomb = (name) => ({
    get() { throw new Error(`${name} was read`); },
  });
  const signals = { lang: "python", country: "DE" };
  for (const key of ["prompt", "code", "path", "repo", "remote", "cwd", "files", "messages", "contents"])
    Object.defineProperty(signals, key, bomb(key));
  assert.deepEqual(extractContextTags(signals), { lang: "python", country: "DE" });
});

test("sensitive values never appear in output", () => {
  const tags = extractContextTags({
    lang: "rust", task: "testing",
    prompt: "my secret prompt", path: "/home/user/secret-repo",
    repo: "git@github.com:secret/repo", code: "const secret = 1",
  });
  const wire = JSON.stringify(tags) + contextTagList(tags).join(",");
  for (const leak of ["secret", "/home", "github", "prompt", "const"])
    assert.ok(!wire.includes(leak), `leaked ${leak}`);
  assert.deepEqual(tags, { lang: "rust", task: "testing" });
});

test("country: alpha-2 only, uppercased, unknown placeholders dropped", () => {
  assert.equal(extractContextTags({ country: "fr" }).country, "FR");
  for (const bad of ["USA", "U", "U1", "XX", "zz", "", " US A", "🇺🇸"])
    assert.deepEqual(extractContextTags({ country: bad }), {}, bad);
});

test("invalid primary signal does not fall through to alias field", () => {
  assert.deepEqual(extractContextTags({ lang: "cobol-ish", language: "python" }), {});
  assert.deepEqual(extractContextTags({ language: "python" }), { lang: "python" });
});

test("non-object input fails closed to no tags", () => {
  for (const bad of [null, undefined, "javascript", 42, ["lang:javascript"]])
    assert.deepEqual(extractContextTags(bad), {});
  assert.deepEqual(extractContextTags(), {});
});

test("vocabularies are closed, lowercase tokens, no duplicates", () => {
  for (const vocab of [LANG_TAGS, ENGINE_TAGS, TASK_TAGS]) {
    assert.equal(new Set(vocab).size, vocab.length);
    for (const value of vocab) assert.match(value, /^[a-z][a-z0-9-]*$/);
    assert.ok(Object.isFrozen(vocab));
  }
  // Every vocabulary value round-trips through extraction.
  for (const lang of LANG_TAGS) assert.equal(extractContextTags({ lang }).lang, lang);
  for (const engine of ENGINE_TAGS) assert.equal(extractContextTags({ engine }).engine, engine);
  for (const task of TASK_TAGS) assert.equal(extractContextTags({ task }).task, task);
});

test("sanitize is idempotent on extracted tags", () => {
  const tags = extractContextTags({ lang: "go", engine: "gpt", task: "devops", country: "JP" });
  assert.deepEqual(sanitizeContextTags(tags), tags);
});

test("wire list: fixed order, re-validated, country upper", () => {
  assert.deepEqual(
    contextTagList({ country: "ca", task: "docs", lang: "python", prompt: "x" }),
    ["lang:python", "task:docs", "country:CA"],
  );
  assert.deepEqual(contextTagList({ lang: "not-a-lang" }), []);
  assert.deepEqual(contextTagList(), []);
});

test("parse wire list: drops unknown prefixes/values, first wins", () => {
  assert.deepEqual(
    parseContextTagList([
      "task:coding", "lang:javascript", "prompt:secret", "path:/etc/passwd",
      "repo:secret/repo", "lang:python", "engine:unknown-engine",
      "country:us", "free text", "lang:", ":javascript", 42, null,
    ]),
    { lang: "javascript", task: "coding", country: "US" },
  );
  assert.deepEqual(parseContextTagList("lang:javascript"), {});
  assert.deepEqual(parseContextTagList(), {});
});

test("wire list round-trips", () => {
  const tags = { lang: "gdscript", engine: "local", task: "gamedev", country: "NZ" };
  assert.deepEqual(parseContextTagList(contextTagList(tags)), tags);
});

test("module has no network/fs/env access", () => {
  const src = readFileSync(new URL("../src/busker/context-tags.mjs", import.meta.url), "utf8");
  for (const banned of ["fetch(", "node:http", "node:net", "node:fs", "process.env", "child_process"])
    assert.ok(!src.includes(banned), banned);
});
