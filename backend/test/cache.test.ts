import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cacheHitRate,
  canonicalJson,
  evaluateCacheGate,
  firstDivergence,
  segmentFingerprint,
} from "../src/cache.ts";

test("hit rate is hit / (hit + miss), null on no input", () => {
  assert.equal(cacheHitRate({ hitTokens: 95, missTokens: 5 }), 0.95);
  assert.equal(cacheHitRate({ hitTokens: 0, missTokens: 0 }), null);
});

test("gate passes a DSH-shaped session: cold start, then append-only", () => {
  const turns = [
    { hitTokens: 0, missTokens: 10_000 },
    ...Array.from({ length: 19 }, (_, i) => ({
      hitTokens: 10_000 + i * 1_000,
      missTokens: 1_000,
    })),
  ];
  const gate = evaluateCacheGate(turns);
  assert.equal(gate.pass, true, gate.reasons.join("; "));
  assert.ok((gate.steadyStateRate ?? 0) >= 0.95);
});

test("gate fails when the head keeps changing (85% is a floor, not a pass)", () => {
  const turns = Array.from({ length: 20 }, () => ({
    hitTokens: 8_500,
    missTokens: 1_500,
  }));
  const gate = evaluateCacheGate(turns);
  assert.equal(gate.pass, false);
  assert.equal(gate.reasons.length, 2);
});

test("gate fails a too-short scripted session", () => {
  const gate = evaluateCacheGate([{ hitTokens: 100, missTokens: 0 }]);
  assert.equal(gate.pass, false);
});

test("canonical JSON is key-order independent, array order preserved", () => {
  const a = canonicalJson({ name: "read", input: { path: "string", offset: "number" } });
  const b = canonicalJson({ input: { offset: "number", path: "string" }, name: "read" });
  assert.equal(a, b);
  assert.notEqual(canonicalJson(["a", "b"]), canonicalJson(["b", "a"]));
});

test("fingerprints are stable and segment-sensitive", () => {
  assert.equal(segmentFingerprint("system v1"), segmentFingerprint("system v1"));
  assert.notEqual(segmentFingerprint("system v1"), segmentFingerprint("system v2"));
});

test("pure append never diverges; an edited head diverges at its index", () => {
  const prev = ["sys", "tools", "turn1", "tool-result1"];
  assert.equal(firstDivergence(prev, [...prev, "turn2"]), -1);
  // The OpenChamber compaction bug shape: tool list differs early.
  assert.equal(firstDivergence(prev, ["sys", "tools+extra", "turn1"]), 1);
  // History rewritten/truncated instead of appended.
  assert.equal(firstDivergence(prev, ["sys", "tools"]), 2);
});
