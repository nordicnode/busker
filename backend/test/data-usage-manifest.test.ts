import { test } from "node:test";
import assert from "node:assert/strict";
import { usageManifest, usageManifestChain }
  from "../src/data-usage-manifest.ts";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const ROWS = [
  { route: "promo.free", requests: 10, inputTokens: 1000,
    cachedTokens: 900, outputTokens: 50, costUsdMicros: 0 },
  { route: "paid.pool", requests: 4, inputTokens: 400,
    cachedTokens: 100, outputTokens: 20, costUsdMicros: 1234 },
];
function manifest(over: Record<string, unknown> = {}) {
  return {
    dataset: "usage-daily", schema_version: 1,
    period_start: "2026-12-20", period_end: "2026-12-20",
    generated_day: "2026-12-21", sha256: SHA_A,
    contains_per_user_data: false, contains_prompt_content: false,
    rows: ROWS,
    totals: { requests: 14, input_tokens: 1400, cached_tokens: 1000,
      output_tokens: 70, cost_usd_micros: 1234 },
    ...over,
  };
}

test("manifest reconciles totals, routes sorted, canonical exact", () => {
  const m = usageManifest(manifest());
  assert.equal(m?.row_count, 2);
  assert.deepEqual(m?.routes, ["paid.pool", "promo.free"]);
  assert.equal(m?.period_days, 1);
  assert.equal(m?.totals.cost_usd_micros, 1234);
  assert.equal(m?.canonical,
    "usage-daily|1|2026-12-20|2026-12-20|2026-12-21|2|14|1400|" +
    "1000|70|1234|paid.pool:4:400:100:20:1234|" +
    "promo.free:10:1000:900:50:0");
  assert.equal(m?.checksum_verified, false);
  assert.equal(m?.publish_authorized, false);
  assert.equal(m?.spend_authorized, false);
});

test("manifest refuses totals off by one in any field", () => {
  const t = manifest().totals;
  for (const k of Object.keys(t) as (keyof typeof t)[]) {
    assert.equal(usageManifest(manifest({
      totals: { ...t, [k]: t[k] + 1 } })), null, k);
  }
  assert.equal(usageManifest(manifest({
    totals: { ...t, user_id: "x" } })), null);
});

test("manifest refuses future period, bad dates, long period", () => {
  assert.equal(usageManifest(manifest({
    period_end: "2026-12-22" })), null);
  assert.equal(usageManifest(manifest({
    period_start: "2026-12-21", period_end: "2026-12-20" })), null);
  assert.equal(usageManifest(manifest({
    period_start: "2026-02-31" })), null);
  assert.equal(usageManifest(manifest({
    period_start: "2025-01-01", period_end: "2026-12-20" })), null);
});

test("manifest privacy flags must be strictly false", () => {
  assert.equal(usageManifest(manifest({
    contains_per_user_data: true })), null);
  assert.equal(usageManifest(manifest({
    contains_prompt_content: "false" })), null);
  const missing = manifest() as Record<string, unknown>;
  delete missing.contains_per_user_data;
  assert.equal(usageManifest(missing), null);
});

test("manifest refuses junk sha, dataset, schema, rows", () => {
  assert.equal(usageManifest(manifest({ sha256: "A".repeat(64) })), null);
  assert.equal(usageManifest(manifest({ sha256: "abc" })), null);
  assert.equal(usageManifest(manifest({ dataset: "Usage Daily" })), null);
  assert.equal(usageManifest(manifest({ schema_version: 0 })), null);
  assert.equal(usageManifest(manifest({ schema_version: "1" })), null);
  assert.equal(usageManifest(manifest({
    rows: [...ROWS, ROWS[0]] })), null); // duplicate route
  assert.equal(usageManifest(manifest({
    rows: [{ ...ROWS[0], user_id: "x" }, ROWS[1]] })), null);
  assert.equal(usageManifest(null), null);
  assert.equal(usageManifest(manifest({ extra: 1 })), null);
});

test("empty manifest only with all-zero totals", () => {
  const zero = { requests: 0, input_tokens: 0, cached_tokens: 0,
    output_tokens: 0, cost_usd_micros: 0 };
  const m = usageManifest(manifest({ rows: [], totals: zero }));
  assert.equal(m?.row_count, 0);
  assert.equal(usageManifest(manifest({ rows: [] })), null);
});

function dayManifest(day: string, sha: string,
    over: Record<string, unknown> = {}) {
  return manifest({ period_start: day, period_end: day,
    generated_day: "2026-12-23", sha256: sha, ...over });
}

test("chain complete when periods tile, totals summed", () => {
  const c = usageManifestChain({ manifests: [
    dayManifest("2026-12-20", SHA_A),
    dayManifest("2026-12-21", SHA_B),
  ] });
  assert.equal(c?.complete, true);
  assert.deepEqual(c?.gaps, []);
  assert.equal(c?.covered_days, 2);
  assert.equal(c?.totals.requests, 28);
  assert.equal(c?.publish_authorized, false);
});

test("chain reports gaps instead of hiding them", () => {
  const c = usageManifestChain({ manifests: [
    dayManifest("2026-12-20", SHA_A),
    dayManifest("2026-12-23", SHA_B),
  ] });
  assert.equal(c?.complete, false);
  assert.deepEqual(c?.gaps,
    [{ from: "2026-12-21", to: "2026-12-22", days: 2 }]);
});

test("chain refuses overlap, dupe sha, mixed dataset/schema", () => {
  assert.equal(usageManifestChain({ manifests: [
    dayManifest("2026-12-20", SHA_A),
    dayManifest("2026-12-20", SHA_B),
  ] }), null);
  assert.equal(usageManifestChain({ manifests: [
    dayManifest("2026-12-20", SHA_A),
    dayManifest("2026-12-21", SHA_A),
  ] }), null);
  assert.equal(usageManifestChain({ manifests: [
    dayManifest("2026-12-20", SHA_A),
    dayManifest("2026-12-21", SHA_B, { dataset: "other" }),
  ] }), null);
  assert.equal(usageManifestChain({ manifests: [
    dayManifest("2026-12-20", SHA_A),
    dayManifest("2026-12-21", SHA_B, { schema_version: 2 }),
  ] }), null);
  assert.equal(usageManifestChain({ manifests: [] }), null);
  assert.equal(usageManifestChain(null), null);
});
