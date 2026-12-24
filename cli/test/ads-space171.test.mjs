// ADS Space171 selective (nordicnode009@gmail.com, CLI923/backend772
// vs f406ec6; exact Space source not received HAL-side, repo-native
// port, not verbatim): slot/rotation/kill-pool enforcement, house
// expiry next-slot, first-turns remainder. Serving disabled.
import test from "node:test";
import assert from "node:assert/strict";
import { createCoreSlot } from "../src/busker/core-slot.mjs";
import { createOverlaySession } from "../src/busker/overlay-session.mjs";
import { nextAd } from "../src/busker/ads-command.mjs";
import { creativeExpiryReason } from "../src/busker/overlay.mjs";

const ok = { enabled: true, tier: "free", turnCount: 4, viewableToday: 0,
  width: 80, slotId: "s1", creativeId: "h1", nowMs: 1000 };
const creative = (id, extra = {}) => ({
  id, headline: "Hi there", displayDomain: "busker.dev",
  destinationUrl: `https://busker.dev/${id}`, advertiser: "Busker",
  status: "approved", approvedBy: "hal", approvedAt: "2026-12-01",
  type: "house", ...extra,
});
const NOW = Date.parse("2026-12-23T12:00:00Z");

test("core slot: junk kill/route/pool fail closed, $0 pool allowed", () => {
  for (const [patch, reason] of [
    [{ killSwitch: "yes" }, "kill_switch"],
    [{ killSwitch: 1 }, "kill_switch"],
    [{ killSwitch: {} }, "kill_switch"],
    [{ route: "byok" }, "byok_route_no_ads"],
    [{ route: "junk" }, "route_unknown_no_ads"],
    [{ route: 42 }, "route_unknown_no_ads"],
    [{ poolUsdMicros: -5 }, "pool_invalid"],
    [{ poolUsdMicros: 1.5 }, "pool_invalid"],
    [{ poolUsdMicros: 2_000_000 }, "pool_invalid"],
    [{ poolUsdMicros: "0" }, "pool_invalid"],
  ]) {
    assert.equal(createCoreSlot().reserve({ ...ok, ...patch }).reason,
      reason, JSON.stringify(patch));
  }
  // House ads fund the pool: a valid $0 pool still reserves.
  assert.equal(createCoreSlot().reserve(
    { ...ok, killSwitch: false, route: "pool", poolUsdMicros: 0 }).state,
    "reserved");
  assert.equal(createCoreSlot().reserve(
    { ...ok, route: "promo", poolUsdMicros: 500_000 }).state, "reserved");
});

test("core slot: kill/enabled/route/pool flip after reserve blocks render+count", () => {
  const s = createCoreSlot();
  s.reserve(ok);
  assert.equal(s.render({ slotId: "s1", nowMs: 2000, killSwitch: true }).reason,
    "kill_switch");
  assert.equal(s.render({ slotId: "s1", nowMs: 2000, enabled: false }).reason,
    "ads_disabled");
  assert.equal(s.render({ slotId: "s1", nowMs: 2000, route: "byok" }).reason,
    "byok_route_no_ads");
  assert.equal(s.render({ slotId: "s1", nowMs: 2000, poolUsdMicros: -1 }).reason,
    "pool_invalid");
  assert.equal(s.render({ slotId: "s1", nowMs: 2000 }).state, "rendered");
  const v = s.viewable({ slotId: "s1", nowMs: 3000, killSwitch: "yes",
    userAction: true });
  assert.equal(v.counted, false);
  assert.equal(v.reason, "kill_switch");
  assert.equal(s.viewable({ slotId: "s1", nowMs: 3000,
    userAction: true }).counted, true);
});

test("house expiry: expired skipped to next slot, junk/unprovable rejected", () => {
  const expired = creative("old", { expiresAt: "2020-01-01T00:00:00Z" });
  const fresh = creative("new", { expiresAt: "2999-01-01T00:00:00Z" });
  const base = { enabled: true, killSwitch: false, plan: "free",
    route: "pool", turnCount: 4, viewableTodayHouseTotal: 0, index: 0 };
  const d = nextAd({ ...base, creatives: [expired, fresh], nowMs: NOW });
  assert.equal(d.creativeId, "new");
  assert.deepEqual(d.rejected,
    [{ id: "old", errors: ["creative_expired"] }]);
  // No host clock: expiry cannot be proved, fails closed.
  const noClock = nextAd({ ...base, creatives: [fresh] });
  assert.equal(noClock.creativeId, null);
  assert.deepEqual(noClock.rejected,
    [{ id: "new", errors: ["creative_expiry_unknown"] }]);
  for (const junk of ["soon", 0, -1, 1.5, {}, "2026-13-40"]) {
    assert.equal(creativeExpiryReason(
      creative("x", { expiresAt: junk }), NOW),
      "creative_expiry_invalid", String(junk));
  }
  assert.equal(creativeExpiryReason(creative("x"), null), null);
  assert.equal(creativeExpiryReason(
    creative("x", { expires_at: NOW }), NOW), "creative_expired");
  assert.equal(creativeExpiryReason(
    creative("x", { expiresAt: NOW + 1 }), NOW), null);
});

test("session: stored creative expiring while shown is dropped, never opened", () => {
  const soon = creative("soon", { expiresAt: NOW + 60_000 });
  const sess = createOverlaySession({ creatives: [soon], enabled: true,
    plan: "free", route: "pool", turnCount: 4, width: 80, nowMs: NOW,
    open: () => { throw new Error("must not open"); } });
  assert.equal(sess.render().creativeId, "soon");
  sess.tick({ nowMs: NOW + 61_000, lastActivityMs: NOW + 61_000 });
  assert.equal(sess.snapshot().storedCreativeId, null);
  assert.equal(sess.invokeAd().opened, false);
  assert.equal(sess.render({ nowMs: NOW + 61_000 }).eligible, false);
});

test("session: rotation does not advance while paused or ineligible", () => {
  const sess = createOverlaySession({
    creatives: [creative("a"), creative("b")], enabled: true,
    plan: "free", route: "pool", turnCount: 4, width: 80, nowMs: 0 });
  assert.equal(sess.render().creativeId, "a");
  sess.pause();
  assert.equal(sess.tick({ nowMs: 120_000, lastActivityMs: 120_000 }).rotated,
    false);
  assert.equal(sess.rotate().rotationIndex, 0);
  sess.resume();
  sess.update({ plan: "plus" });
  assert.equal(sess.tick({ nowMs: 240_000, lastActivityMs: 240_000 }).rotated,
    false);
  assert.equal(sess.snapshot().rotationIndex, 0);
  sess.update({ plan: "free" });
  assert.equal(sess.render().creativeId, "a");
});

test("session: /ad does not open when eligibility was lost since render", () => {
  let opened = 0;
  const sess = createOverlaySession({ creatives: [creative("a")],
    enabled: true, plan: "free", route: "pool", turnCount: 4, width: 80,
    open: () => { opened += 1; } });
  assert.equal(sess.render().creativeId, "a");
  // Shared-cap style loss is a cap refusal (still opens); a plan
  // loss via update drops stored, so simulate route loss the same
  // way the host would: update drops it and /ad finds nothing.
  sess.update({ route: "byok" });
  assert.equal(sess.invokeAd().opened, false);
  assert.equal(opened, 0);
});

test("first-turns remainder: junk turnCount recovers conservatively", () => {
  for (const junk of [-5, "4", 3.5, NaN, null]) {
    const sess = createOverlaySession({ creatives: [creative("a")],
      enabled: true, plan: "free", route: "pool", turnCount: junk,
      width: 80 });
    assert.equal(sess.render().eligible, false, String(junk));
    assert.equal(sess.recordTurn(), 1);
    sess.recordTurn(); sess.recordTurn();
    assert.equal(sess.render().eligible, false, "first 3 still hidden");
    sess.recordTurn();
    assert.equal(sess.render().eligible, true);
  }
});
