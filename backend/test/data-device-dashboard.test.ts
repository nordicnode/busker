import { test } from "node:test";
import assert from "node:assert/strict";
import { deviceAggregate, dashboardSnapshot }
  from "../src/data-device-dashboard.ts";

test("device aggregate sums platforms, shares in bps", () => {
  const r = deviceAggregate({ total_devices: 100, platforms: [
    { platform: "linux", devices: 60, sessions: 180 },
    { platform: "macos", devices: 40, sessions: 80 },
  ] });
  assert.equal(r?.total_sessions, 260);
  assert.equal(r?.sessions_per_device_bps, 26000);
  assert.deepEqual(r?.cells.map((c) => c.share_bps), [6000, 4000]);
  assert.equal(r?.suppressed_cells, 0);
  assert.equal(r?.publish_authorized, false);
});
test("device aggregate suppresses small cells, withholds count", () => {
  const r = deviceAggregate({ total_devices: 103, platforms: [
    { platform: "linux", devices: 100, sessions: 100 },
    { platform: "other", devices: 3, sessions: 3 },
  ] });
  assert.equal(r?.suppressed_cells, 1);
  assert.deepEqual(r?.cells[1],
    { platform: "other", devices: null, share_bps: null,
      suppressed: true });
});
test("device aggregate refuses junk, dupes, identity, bad sums", () => {
  const row = { platform: "linux", devices: 10, sessions: 10 };
  assert.equal(deviceAggregate(
    { total_devices: 11, platforms: [row] }), null);
  assert.equal(deviceAggregate(
    { total_devices: 20, platforms: [row, row] }), null);
  assert.equal(deviceAggregate({ total_devices: 10, platforms: [
    { ...row, platform: "plan9" }] }), null);
  assert.equal(deviceAggregate({ total_devices: 10, platforms: [
    { ...row, device_id: "x" }] }), null);
  assert.equal(deviceAggregate({ total_devices: 10, platforms: [
    { ...row, sessions: 9 }] }), null);
  assert.equal(deviceAggregate({ total_devices: -1, platforms: [] }),
    null);
  assert.equal(deviceAggregate(null), null);
});
const NOW = 1_800_000_000_000;
function panels(ageMs: number) {
  return ["traffic", "cost", "campaign", "device"].map((panel) => ({
    panel, updated_ms: NOW - ageMs, rows: 1 }));
}
test("dashboard fresh only when every panel is within max age", () => {
  const r = dashboardSnapshot(
    { now_ms: NOW, max_age_ms: 60_000, panels: panels(30_000) });
  assert.equal(r?.fresh, true);
  assert.deepEqual(r?.stale_panels, []);
  assert.equal(r?.oldest_age_ms, 30_000);
  assert.equal(r?.publish_authorized, false);
  assert.equal(r?.alert_authorized, false);
  const mixed = panels(0).map((p) => p.panel === "campaign"
    ? { ...p, updated_ms: NOW - 60_001 } : p);
  const s = dashboardSnapshot(
    { now_ms: NOW, max_age_ms: 60_000, panels: mixed });
  assert.equal(s?.fresh, false);
  assert.deepEqual(s?.stale_panels, ["campaign"]);
});
test("dashboard refuses future, missing, dupe, junk panels", () => {
  const future = panels(0).map((p) => p.panel === "traffic"
    ? { ...p, updated_ms: NOW + 1 } : p);
  assert.equal(dashboardSnapshot(
    { now_ms: NOW, max_age_ms: 1, panels: future }), null);
  assert.equal(dashboardSnapshot(
    { now_ms: NOW, max_age_ms: 1, panels: panels(0).slice(1) }), null);
  const dupe = panels(0).map((p) => p.panel === "device"
    ? { ...p, panel: "traffic" } : p);
  assert.equal(dashboardSnapshot(
    { now_ms: NOW, max_age_ms: 1, panels: dupe }), null);
  assert.equal(dashboardSnapshot(
    { now_ms: NOW, max_age_ms: 0, panels: panels(0) }), null);
  assert.equal(dashboardSnapshot(
    { now_ms: NOW, max_age_ms: 8 * 86_400_000, panels: panels(0) }),
    null);
  assert.equal(dashboardSnapshot(null), null);
});
