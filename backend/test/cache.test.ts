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

// DATA lane (nordicnode0011@gmail.com) cache selective landing: the
// Space snapshot carries no cache group, so only verified gaps in
// main's helpers land — garbled usage must fail the gate closed
// (NaN comparisons previously passed), the steady-state window is
// turns 5-20 exactly, and canonical JSON must not silently collide
// distinct tool definitions.
test("garbled usage fails closed, never passes the gate", () => {
  for (const bad of [
    { hitTokens: Number.NaN, missTokens: 0 },
    { hitTokens: Number.POSITIVE_INFINITY, missTokens: 0 },
    { hitTokens: -5, missTokens: 10 },
    { hitTokens: 9.5, missTokens: 0.5 },
  ]) {
    assert.equal(cacheHitRate(bad), null);
    const turns = Array.from({ length: 20 }, () => bad);
    const gate = evaluateCacheGate(turns);
    assert.equal(gate.pass, false);
    assert.equal(gate.cumulativeRate, null);
  }
});

test("steady-state window is turns 5-20, later turns cannot rescue it", () => {
  const turns = [
    ...Array.from({ length: 20 }, () => ({ hitTokens: 9_000, missTokens: 1_000 })),
    ...Array.from({ length: 20 }, () => ({ hitTokens: 1_000_000, missTokens: 0 })),
  ];
  const gate = evaluateCacheGate(turns);
  assert.equal(gate.steadyStateRate, 0.9);
  assert.equal(gate.pass, false);
});

test("canonical JSON refuses values that would collide or vanish", () => {
  assert.throws(() => canonicalJson({ limit: Number.NaN }), TypeError);
  assert.throws(() => canonicalJson({ limit: Number.POSITIVE_INFINITY }), TypeError);
  assert.throws(() => canonicalJson({ limit: 10n }), TypeError);
  assert.throws(() => canonicalJson({ when: new Date(0) }), TypeError);
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.throws(() => canonicalJson(circular), TypeError);
  // Shared (non-circular) references still encode fine.
  const shared = { type: "string" };
  assert.equal(
    canonicalJson({ a: shared, b: shared }),
    '{"a":{"type":"string"},"b":{"type":"string"}}',
  );
});

// Startup/cache suite selective landing (nordicnode008@gmail.com
// cache ok116; exact source unavailable HAL-side, verified gaps).
test("throwing/flipping usage getters fail closed, never throw or pass", () => {
  const evil = {};
  Object.defineProperty(evil, "hitTokens", {
    get() { throw new Error("boom"); },
  });
  assert.equal(cacheHitRate(evil as never), null);
  assert.equal(evaluateCacheGate(Array.from({ length: 20 }, () => evil as never)).pass, false);
  let reads = 0;
  const flip = {
    get hitTokens() { return reads++ === 0 ? 10_000 : 0; },
    missTokens: 0,
  };
  const gate = evaluateCacheGate(Array.from({ length: 20 }, () => flip));
  assert.equal(gate.cumulativeRate, 1); // snapshot, not re-read
});

test("later turns cannot dilute the cold turn out of cumulative", () => {
  const turns = [
    { hitTokens: 0, missTokens: 100_000 },
    ...Array.from({ length: 99 }, () => ({ hitTokens: 10_000, missTokens: 0 })),
  ];
  const gate = evaluateCacheGate(turns);
  assert.equal(gate.pass, false);
  assert.ok(gate.cumulativeRate !== null && gate.cumulativeRate < 0.9);
});
