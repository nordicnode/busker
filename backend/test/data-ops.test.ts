// DATA ops selective landing tests (nordicnode0011@gmail.com
// reports cited in src/data-ops.ts header; Space snapshot stale,
// not verbatim). Aggregate-only, fail-closed, inert.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sloBurn, dataQuality, alertDedupe, backupManifest,
  configSnapshotDiff, exportManifest, partitionPlan, capacityForecast,
} from "../src/data-ops.ts";

test("slo ok/warning/critical/unknown and junk refused", () => {
  assert.equal(sloBurn({ good: 999, total: 1000, target_bps: 9900 })?.status, "ok");
  assert.equal(sloBurn({ good: 990, total: 1000, target_bps: 9900 })?.status, "warning");
  assert.equal(sloBurn({ good: 900, total: 1000, target_bps: 9900 })?.status, "critical");
  assert.equal(sloBurn({ good: 0, total: 0, target_bps: 9900 })?.status, "unknown");
  assert.equal(sloBurn({ good: 1001, total: 1000, target_bps: 9900 }), null);
  assert.equal(sloBurn({ good: 1, total: 2, target_bps: 9900, prompt: "x" }), null);
  assert.equal(sloBurn(null), null);
});

test("data quality scores and refuses inconsistent counts", () => {
  assert.equal(dataQuality({ expected: 1000, received: 1000, duplicates: 0, nulls: 0, late: 0 })?.score_bps, 10000);
  assert.equal(dataQuality({ expected: 1000, received: 900, duplicates: 0, nulls: 0, late: 0 })?.status, "critical");
  assert.equal(dataQuality({ expected: 0, received: 0, duplicates: 0, nulls: 0, late: 0 })?.status, "unknown");
  assert.equal(dataQuality({ expected: 10, received: 11, duplicates: 0, nulls: 0, late: 0 }), null);
  assert.equal(dataQuality({ expected: 10, received: 5, duplicates: 6, nulls: 0, late: 0 }), null);
  assert.equal(dataQuality({ expected: 10, received: 5, duplicates: 0, nulls: -1, late: 0 }), null);
});

test("alert dedupe suppresses in cooldown, escalates repeats", () => {
  const ev = (at: number) => ({ kind: "pool_low", source: "pool", severity: "warning", at_minute: at });
  const r = alertDedupe({ events: [ev(0), ev(10), ev(70), ev(140)], cooldown_minutes: 60, escalate_at: 4 });
  assert.equal(r?.send.length, 3);
  assert.equal(r?.suppressed, 1);
  assert.equal(r?.send[2]?.severity, "critical");
  assert.equal(r?.delivery_authorized, false);
  assert.equal(alertDedupe({ events: [ev(10), ev(5)], cooldown_minutes: 60, escalate_at: 4 }), null);
  assert.equal(alertDedupe({ events: [{ ...ev(0), prompt: "x" }], cooldown_minutes: 60, escalate_at: 4 }), null);
});

test("backup manifest exact total, slug/sha strict", () => {
  const sha = "a".repeat(64);
  const files = [{ name: "db_main", bytes: 100, sha256: sha }, { name: "db_ads", bytes: 50, sha256: "b".repeat(64) }];
  assert.equal(backupManifest({ files, expected_total_bytes: 150 })?.ok, true);
  assert.equal(backupManifest({ files, expected_total_bytes: 151 })?.ok, false);
  assert.equal(backupManifest({ files: [{ name: "../etc", bytes: 1, sha256: sha }], expected_total_bytes: 1 }), null);
  assert.equal(backupManifest({ files: [files[0], files[0]], expected_total_bytes: 200 }), null);
  assert.equal(backupManifest({ files: [{ name: "x_y", bytes: 1, sha256: "zz" }], expected_total_bytes: 1 }), null);
});

test("config diff flags dangerous flips, never applies", () => {
  const base = { paused: true, pool_enabled: false, ads_enabled: false, signups_enabled: false, daily_cap_micro_usd: 1000000 };
  assert.deepEqual(configSnapshotDiff(base, base)?.changed, []);
  assert.equal(configSnapshotDiff(base, { ...base, paused: false })?.requires_approval, true);
  assert.equal(configSnapshotDiff(base, { ...base, ads_enabled: true })?.requires_approval, true);
  assert.equal(configSnapshotDiff({ ...base, paused: false }, base)?.requires_approval, false);
  assert.equal(configSnapshotDiff(base, { ...base, daily_cap_micro_usd: 2000000 }), null);
  assert.equal(configSnapshotDiff(base, { ...base, extra: 1 }), null);
});

test("export manifest refuses identity/content, aggregates rows", () => {
  const tables = [{ name: "daily_rollup", rows: 30 }, { name: "ads_daily", rows: 12 }];
  const r = exportManifest({ month: "2026-12", tables, contains_identity: false, contains_content: false });
  assert.equal(r?.total_rows, 42);
  assert.equal(r?.publish_authorized, false);
  assert.equal(exportManifest({ month: "2026-12", tables, contains_identity: true, contains_content: false }), null);
  assert.equal(exportManifest({ month: "2026-13", tables, contains_identity: false, contains_content: false }), null);
  assert.equal(exportManifest({ month: "2026-12", tables: [tables[0], tables[0]], contains_identity: false, contains_content: false }), null);
});

test("partition plan deterministic, bounded", () => {
  const r = partitionPlan({ total_rows: 250, rows_per_partition: 100, max_partitions: 10 });
  assert.deepEqual(r?.ranges.map((x) => [x.start, x.end]), [[0, 100], [100, 200], [200, 250]]);
  assert.equal(partitionPlan({ total_rows: 0, rows_per_partition: 100, max_partitions: 10 })?.partition_count, 0);
  assert.equal(partitionPlan({ total_rows: 250, rows_per_partition: 100, max_partitions: 2 }), null);
  assert.equal(partitionPlan({ total_rows: -1, rows_per_partition: 100, max_partitions: 2 }), null);
});

test("capacity forecast zero growth, warning, over cap", () => {
  assert.equal(capacityForecast({ current_bytes: 100, daily_growth_bytes: 0, cap_bytes: 1000, horizon_days: 30 })?.days_to_cap, null);
  const w = capacityForecast({ current_bytes: 900, daily_growth_bytes: 10, cap_bytes: 1000, horizon_days: 30 });
  assert.equal(w?.days_to_cap, 10);
  assert.equal(w?.status, "warning");
  assert.equal(capacityForecast({ current_bytes: 1000, daily_growth_bytes: 10, cap_bytes: 1000, horizon_days: 30 })?.status, "critical");
  assert.equal(capacityForecast({ current_bytes: 1.5, daily_growth_bytes: 10, cap_bytes: 1000, horizon_days: 30 }), null);
});
