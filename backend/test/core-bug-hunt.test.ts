// Core bug hunt 2026-12-23 (nordicnode008@gmail.com lane, selective
// repo-native): session capacity eviction removed the
// oldest-inserted pin even when active, and expired leases were
// never purged, so they forced live sessions out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SessionTracker } from "../src/session.ts";

const pin = (t: SessionTracker, id: string, now: number, ttl = 60_000) =>
  t.pin({ session_id: id, route: "r1", now, ttl_ms: ttl });

test("expired leases are purged before a live session is evicted", () => {
  const t = new SessionTracker(2);
  assert.equal(pin(t, "live", 1_000).ok, true);
  assert.equal(pin(t, "stale", 1_000, 1_000).ok, true); // expires 2000
  // At capacity; "stale" is expired at now=5000, "live" is not.
  assert.equal(pin(t, "new", 5_000).ok, true);
  assert.notEqual(t.statsFor("live"), null);
  assert.equal(t.statsFor("stale"), null);
  assert.notEqual(t.statsFor("new"), null);
});

test("re-pinning a live session refreshes its eviction order", () => {
  const t = new SessionTracker(2);
  assert.equal(pin(t, "active", 1_000).ok, true);
  assert.equal(pin(t, "idle", 1_000).ok, true);
  assert.equal(pin(t, "active", 2_000).ok, true); // same route, touch
  assert.equal(pin(t, "new", 3_000).ok, true); // evicts oldest: idle
  assert.notEqual(t.statsFor("active"), null);
  assert.equal(t.statsFor("idle"), null);
});
