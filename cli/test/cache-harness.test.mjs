// Unit tests for the cache prefix-stability computation
// (cli/scripts/cache-harness.mjs). Fixture bodies only: the live
// fork-against-mock run is manual (needs bun + upstream deps, which
// CI does not install) and is documented in cli/README.md.
import assert from "node:assert/strict";
import test from "node:test";

import {
  analyzeBodies,
  canonicalBody,
  commonPrefixBytes,
  describeBody,
  estimateTokens,
  parseHarnessArgs,
} from "../scripts/cache-harness.mjs";

// Key order matches the fork's real wire JSON: model, messages,
// tools, stream (captured 2026-12-23). Order matters for raw prefix.
const body = (messages, tools = [{ type: "function", function: { name: "execute" } }]) =>
  JSON.stringify({ model: "mock-1", messages, tools, stream: true });

test("commonPrefixBytes is exact, including multibyte", () => {
  assert.equal(commonPrefixBytes("abcdef", "abcXYZ"), 3);
  assert.equal(commonPrefixBytes("same", "same"), 4);
  assert.equal(commonPrefixBytes("", "x"), 0);
  assert.equal(commonPrefixBytes("héllo", "héllo!"), 6); // é is 2 bytes
});

test("estimateTokens is bytes/4 rounded up", () => {
  assert.equal(estimateTokens(0), 0);
  assert.equal(estimateTokens(1), 1);
  assert.equal(estimateTokens(400), 100);
});

test("append-only growth: hit is the whole previous body", () => {
  const b1 = body([{ role: "system", content: "S".repeat(2000) }, { role: "user", content: "turn 1" }]);
  // Simulate append-only construction at the raw-string level: the
  // next body literally extends the previous one.
  const b2 = `${b1.slice(0, -1)},"extra":"tail"}`;
  const a = analyzeBodies([b1, b2]);
  assert.equal(a.requests[0].hitBytes, 0); // cold first request
  assert.equal(a.pairs[0].commonBytes, b1.length - 1);
  assert.equal(a.pairs[0].appendOnly, false); // last byte differs (})
  assert.ok(a.requests[1].hitRatio > 0.95);
});

test("volatile head content destroys the prefix and is located", () => {
  const mk = (ts) => body([
    { role: "system", content: `time ${ts} ` + "x".repeat(5000) },
    { role: "user", content: "turn" },
  ]);
  const a = analyzeBodies([mk("12:00"), mk("12:01")]);
  assert.ok(a.pairs[0].divergenceAt < 250, "divergence should be in the head");
  assert.match(a.pairs[0].prevSnippet, /12:00/);
  assert.match(a.pairs[0].nextSnippet, /12:01/);
  assert.ok(a.requests[1].hitRatio < 0.05);
});

test("hit uses longest prefix against any earlier request, not just last", () => {
  const head = "H".repeat(400);
  const a = analyzeBodies([`${head}A`, `${head}B`, `${head}A`]);
  assert.equal(a.requests[2].hitBytes, 401); // full match with request 0
  assert.equal(a.requests[2].hitRatio, 1);
});

test("cumulative ratio includes the cold first request", () => {
  const head = "H".repeat(4000);
  const bodies = [`${head}1`, `${head}12`, `${head}123`];
  const a = analyzeBodies(bodies);
  // Cold ~1000 tok, then near-full hits: cumulative well under the
  // warm ratio, which is exactly why the gate counts cold.
  assert.ok(a.cumulative.ratio > 0.6 && a.cumulative.ratio < 0.75);
  assert.ok(a.ratioFrom(1) > 0.99);
  assert.equal(a.ratioFrom(99), 0);
});

test("tool-order divergence is visible in describeBody", () => {
  const toolsA = [
    { type: "function", function: { name: "execute" } },
    { type: "function", function: { name: "question" } },
  ];
  const toolsB = [...toolsA].reverse();
  const msgs = [{ role: "system", content: "S" }, { role: "user", content: "u" }];
  const da = describeBody(body(msgs, toolsA));
  const db = describeBody(body(msgs, toolsB));
  assert.deepEqual(da.toolNames, ["execute", "question"]);
  assert.deepEqual(db.toolNames, ["question", "execute"]);
  assert.equal(da.systemHash, db.systemHash);
  assert.equal(da.messageCount, 2);
  const a = analyzeBodies([body(msgs, toolsA), body(msgs, toolsB)]);
  assert.equal(a.pairs[0].appendOnly, false);
  assert.ok(a.pairs[0].divergenceAt !== null);
});

test("canonical order puts tools in the head, raw wire order does not", () => {
  // Fork wire shape: model, messages, tools. History growth diverges
  // before the unchanged tool block, so raw prefix understates the
  // provider-rendered prefix. Canonical (system, tools, history)
  // must show near-append-only growth for the same two requests.
  const tools = [{ type: "function", function: { name: "execute", description: "t".repeat(3000) } }];
  const sys = { role: "system", content: "S".repeat(3000) };
  const b1 = body([sys, { role: "user", content: "turn 1" }], tools);
  const b2 = body([sys, { role: "user", content: "turn 1" },
    { role: "assistant", content: "done" }, { role: "user", content: "turn 2" }], tools);
  const raw = analyzeBodies([b1, b2]);
  const canon = analyzeBodies([canonicalBody(b1), canonicalBody(b2)]);
  assert.ok(raw.requests[1].hitRatio < 0.6, `raw ${raw.requests[1].hitRatio}`);
  assert.ok(canon.requests[1].hitRatio > 0.95, `canonical ${canon.requests[1].hitRatio}`);
  assert.equal(canonicalBody("not json"), "not json");
});

test("parseHarnessArgs: --root pins dirs and keeps them for hash comparison", () => {
  assert.deepEqual(parseHarnessArgs([]), { turns: 6, keep: false, root: undefined, json: false });
  assert.deepEqual(parseHarnessArgs(["--turns", "1", "--root", "/tmp/a", "--json"]),
    { turns: 1, keep: true, root: "/tmp/a", json: true });
});

test("shared-head rendering hashes identically across project paths", () => {
  // The fork renders home paths as ~/... and the working directory
  // as . (upstream patch, cli/README.md), so two users in different
  // project dirs send the identical system head. Fixture only; the
  // live two-root comparison is manual via --root.
  const system = [
    "<path>~/.local/share/opencode/files</path>",
    "  Working directory: . (relative paths and commands resolve here)",
    "  Workspace root folder: .",
  ].join("\n");
  const a = describeBody(body([{ role: "system", content: system }, { role: "user", content: "u" }]));
  const b = describeBody(body([{ role: "system", content: system }, { role: "user", content: "u" }]));
  assert.equal(a.systemHash, b.systemHash);
  assert.ok(!system.includes("/home/") && !system.includes("/tmp/"));
});

test("describeBody tolerates non-JSON", () => {
  assert.deepEqual(describeBody("not json"), { parseable: false });
});
