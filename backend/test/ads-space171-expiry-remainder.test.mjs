// ADS Space171 expiry remainder selective (nordicnode009@gmail.com
// CLI928/backend777 expiry f1cf1470 vs c1415ed; exact Space source
// not received HAL-side, repo-native port, not verbatim): expiry
// enforcement on the surfaces PR #231 did not reach. Serving
// disabled, pool $0.
import test from "node:test";
import assert from "node:assert/strict";
import {
  creativeExpiryReason, isEligible, renderSlot, validateCreative,
} from "../src/ads/house.mjs";
import { resolveAdOpen } from "../src/ads/ad-command.mjs";
import { adsNext } from "../src/ads/next.mjs";
import { summarizeCreatives } from "../src/ads/usage.mjs";
import { handleAdsImpressionRequest } from "../src/ads/impression.mjs";
import {
  createSharedAdsHandlers, createSharedHouseStore,
} from "../src/ads/shared-store.mjs";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const creative = (id, extra = {}) => ({
  id, headline: "Hi there", displayDomain: "busker.dev",
  destinationUrl: `https://busker.dev/${id}`, advertiser: "Busker",
  status: "approved", approvedBy: "hal", approvedAt: "2026-12-01",
  type: "house", ...extra,
});
const base = { enabled: true, killSwitch: false, plan: "free",
  route: "pool", turnCount: 4, viewableTodayHouseTotal: 0, index: 0 };

test("expiry parse: earliest spelling governs, junk never hidden", () => {
  assert.equal(creativeExpiryReason(
    creative("a", { expiresAt: NOW + 99_999, expires_at: NOW - 1 }), NOW),
    "creative_expired");
  assert.equal(creativeExpiryReason(
    creative("a", { expiresAt: NOW + 99_999, expires_at: "soon" }), NOW),
    "creative_expiry_invalid");
  assert.equal(creativeExpiryReason(
    creative("a", { expiresAt: null, expires_at: NOW + 1 }), NOW), null);
});

test("expiry parse: real calendar, timezone required for datetime", () => {
  for (const junk of ["2026-02-31", "2026-04-31", "2026-12-23 12:00",
    "2026-12-23T25:00:00Z", "2026-12-23T12:60:00Z",
    "2026-12-23T12:00:00+15:00", "2026-12-23T12:00:00+14:01"]) {
    assert.equal(creativeExpiryReason(
      creative("a", { expiresAt: junk }), NOW),
      "creative_expiry_invalid", junk);
  }
  assert.equal(creativeExpiryReason(
    creative("a", { expiresAt: "2027-01-01" }), NOW), null);
  assert.equal(creativeExpiryReason(
    creative("a", { expiresAt: "2026-12-23T13:00:00+01:00" }), NOW),
    "creative_expired");
  assert.equal(creativeExpiryReason(
    creative("a", { expiresAt: "2026-12-23T12:00:00.500Z" }), NOW), null);
});

test("validate/isEligible/renderSlot/summarize enforce expiry", () => {
  assert.ok(validateCreative(creative("a", { expiresAt: "soon" }))
    .includes("creative_expiry_invalid"));
  const expired = creative("a", { expiresAt: NOW - 1 });
  assert.deepEqual(isEligible({ plan: "free", route: "pool",
    turnCount: 4, viewableTodayHouseTotal: 0, creative: expired,
    nowMs: NOW }).reasons, ["creative_expired"]);
  assert.equal(renderSlot(expired, { width: 80, nowMs: NOW }), null);
  assert.equal(renderSlot(creative("a", { expiresAt: NOW + 1 }),
    { width: 80 }), null); // no clock: unprovable
  assert.ok(renderSlot(creative("a", { expiresAt: NOW + 1 }),
    { width: 80, nowMs: NOW }));
  assert.equal(summarizeCreatives([expired], NOW).servable, 0);
  assert.equal(summarizeCreatives(
    [creative("a", { expiresAt: NOW + 1 })]).servable, 0);
  assert.equal(summarizeCreatives(
    [creative("a", { expiresAt: NOW + 1 })], NOW).servable, 1);
});

test("/ad: junk, ISO, and unprovable expiry never open", () => {
  assert.deepEqual(resolveAdOpen(
    creative("a", { expiresAt: "soon" }), { now: NOW }).reasons,
    ["creative_expiry_invalid"]);
  assert.deepEqual(resolveAdOpen(
    creative("a", { expiresAt: NOW - 1 }), {}).reasons,
    ["creative_expiry_unknown"]);
  assert.deepEqual(resolveAdOpen(
    creative("a", { expiresAt: "2020-01-01T00:00:00Z" }),
    { now: NOW }).reasons, ["stored_creative_expired"]);
  assert.equal(resolveAdOpen(
    creative("a", { expiresAt: NOW + 1 }), { now: NOW }).ok, true);
});

test("adsNext carries earliest expiry in the served ad", () => {
  const d = adsNext({ ...base, nowMs: NOW, creatives: [
    creative("a", { expiresAt: NOW + 99_999, expires_at: NOW + 88_888 })] });
  assert.equal(d.ad?.expiresAt, NOW + 88_888);
  const junk = adsNext({ ...base, nowMs: NOW, creatives: [
    creative("a", { expiresAt: NOW + 99_999, expires_at: "soon" })] });
  assert.equal(junk.ad, null);
  assert.deepEqual(junk.rejected,
    [{ id: "a", errors: ["creative_expiry_invalid"] }]);
});

test("impression: expired creative counts nothing, cap unconsumed", () => {
  const body = { type: "viewable", impressionId: "i1", creativeId: "a",
    localDate: "2026-12-23", installDayHash: "h1", userAction: true };
  const dead = handleAdsImpressionRequest({ ...base, nowMs: NOW,
    creatives: [creative("a", { expiresAt: NOW - 1 })], body });
  assert.equal(dead.status, 422);
  assert.deepEqual(dead.body.errors, ["creative_expired"]);
  const noClock = handleAdsImpressionRequest({ ...base,
    creatives: [creative("a", { expiresAt: NOW + 99_999 })], body });
  assert.deepEqual(noClock.body.errors, ["creative_expiry_unknown"]);
});

test("shared handlers: host clock reaches next and impression", async () => {
  const creatives = [creative("a", { expiresAt: NOW + 60_000 })];
  const store = createSharedHouseStore({ creatives });
  const handlers = createSharedAdsHandlers({
    store, enabled: true, killSwitch: false, creatives,
    nowMs: () => NOW,
  });
  const next = await handlers.next({ plan: "free", route: "pool",
    turnCount: 4, installDayHash: "h1", localDate: "2026-12-23" });
  assert.equal(next.body.ad?.id, "a");
  assert.equal(next.body.ad?.expiresAt, NOW + 60_000);
  const imp = await handlers.impression({ plan: "free", route: "pool",
    turnCount: 4, body: { type: "viewable", impressionId: "i1",
      creativeId: "a", localDate: "2026-12-23",
      installDayHash: "h1", userAction: true } });
  assert.equal(imp.body.counted, true);
  // Same store, clock past expiry: next serves nothing.
  const late = createSharedAdsHandlers({
    store, enabled: true, killSwitch: false, creatives,
    nowMs: NOW + 61_000,
  });
  const deadNext = await late.next({ plan: "free", route: "pool",
    turnCount: 4, installDayHash: "h1", localDate: "2026-12-23" });
  assert.equal(deadNext.body.ad, null);
  const deadImp = await late.impression({ plan: "free", route: "pool",
    turnCount: 4, body: { type: "viewable", impressionId: "i2",
      creativeId: "a", localDate: "2026-12-23",
      installDayHash: "h1", userAction: true } });
  assert.equal(deadImp.body.counted, false);
  assert.deepEqual(deadImp.body.errors, ["creative_expired"]);
});
