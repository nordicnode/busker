import { test } from "node:test";
import assert from "node:assert/strict";
import {
  planRetention, rollupDaily, type DetailRow, type RollupParams,
} from "../src/telemetry-rollup.ts";

const params: RollupParams = {
  detailRetentionDays: 30, aggregateRetentionMonths: 13, suppressionK: 25,
};
const NOW = Date.UTC(2026, 11, 23, 12, 0, 0); // today 2026-12-23
const turn = (day: string): DetailRow => ({
  day, event_type: "turn_completed", route: "house_pool",
  duration_band: "1s_10s", input_tokens_band: "100_9999",
  output_tokens_band: "1_99",
});

test("open cell >=k aggregates; small cell suppressed marker, count withheld", () => {
  const rows = [
    ...Array.from({ length: 30 }, () => turn("2026-12-22")),
    ...Array.from({ length: 3 }, () => ({
      day: "2026-12-22", event_type: "ad_click", placement: "footer",
    } as DetailRow)),
    turn("2026-12-23"), // today: skipped
  ];
  const result = rollupDaily(rows, params, NOW);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.skippedTodayRows, 1);
  assert.equal(result.rolledThroughDay, "2026-12-22");
  assert.equal(result.suppressedCells, 1);
  const open = result.aggregates.find((a) => !a.suppressed);
  assert.equal(open?.event_count, 30);
  const marker = result.aggregates.find((a) => a.suppressed);
  assert.equal(marker?.event_count, null);
  assert.equal(marker?.dimension_key, "suppressed");
  assert.ok(Object.values(marker!.dimensions).every((v) => v === null));
  assert.ok(!/"event_count":3[,}]/.test(JSON.stringify(result)));
});

test("unknown/content fields and per-type violations reject whole run", () => {
  const canary = { ...turn("2026-12-22"), prompt: "canary-secret" } as unknown as DetailRow;
  const r1 = rollupDaily([canary], params, NOW);
  assert.deepEqual(r1, { ok: false, reason: "unknown_field" });
  assert.ok(!JSON.stringify(r1).includes("canary"));
  const wrongShape = { ...turn("2026-12-22"), placement: "footer" } as DetailRow;
  assert.deepEqual(rollupDaily([wrongShape], params, NOW), { ok: false, reason: "invalid_input" });
  const badEnum = { ...turn("2026-12-22"), route: "https://evil.example" } as DetailRow;
  assert.deepEqual(rollupDaily([badEnum], params, NOW), { ok: false, reason: "invalid_input" });
  assert.deepEqual(rollupDaily([turn("2026-12-24")], params, NOW), { ok: false, reason: "future_day" });
});

test("params ceilings only tighten; unset refuses", () => {
  assert.deepEqual(
    rollupDaily([], { ...params, suppressionK: 24 }, NOW),
    { ok: false, reason: "params_unset" });
  assert.deepEqual(
    rollupDaily([], { ...params, detailRetentionDays: 31 }, NOW),
    { ok: false, reason: "params_unset" });
  assert.deepEqual(
    rollupDaily([], { ...params, aggregateRetentionMonths: 14 }, NOW),
    { ok: false, reason: "params_unset" });
});

test("retention: aggregate-first, day 30 kept / 31 deleted, 13-month clamp", () => {
  const plan = planRetention(params, NOW, "2026-12-22");
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.rollupThroughDay, "2026-12-22");
  assert.equal(plan.detailDeleteThroughDay, "2026-11-22"); // today-31
  assert.equal(plan.aggregateDeleteBeforeDay, "2025-11-23");
  // No attestation => no detail deletion.
  const unattested = planRetention(params, NOW, null);
  assert.equal(unattested.ok && unattested.detailDeleteThroughDay, null);
  // Stale attestation caps deletion at persisted day.
  const stale = planRetention(params, NOW, "2026-10-01");
  assert.equal(stale.ok && stale.detailDeleteThroughDay, "2026-10-01");
  // Month-end clamp: 2027-03-31 minus 13 months = 2026-02-28.
  const clamp = planRetention(params, Date.UTC(2027, 2, 31), null);
  assert.equal(clamp.ok && clamp.aggregateDeleteBeforeDay, "2026-02-28");
});

test("deterministic under permutation", () => {
  const rows = [
    ...Array.from({ length: 26 }, () => turn("2026-12-21")),
    ...Array.from({ length: 27 }, () => turn("2026-12-22")),
  ];
  const a = rollupDaily(rows, params, NOW);
  const b = rollupDaily([...rows].reverse(), params, NOW);
  assert.deepEqual(a, b);
});
