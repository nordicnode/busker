// Backend impression endpoint tests: placeholder-only, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ADS_IMPRESSION_METHOD,
  ADS_IMPRESSION_PATH,
  createAdsImpressionHandler,
  createImpressionEndpoint,
  handleAdsImpressionRequest,
  sanitizeImpressionEvent,
  validateImpressionEvent,
} from "../src/ads/impression.mjs";
import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/ads/house.mjs";

const ev = (over = {}) => ({
  type: "served",
  impressionId: "imp-1",
  creativeId: "waitlist",
  localDate: "2026-12-23",
  installDayHash: "bucket-a",
  ...over,
});
const viewable = (id, over = {}) =>
  ev({ type: "viewable", impressionId: id, focusedContinuousMs: 1000, ...over });

test("route constants", () => {
  assert.equal(ADS_IMPRESSION_PATH, "/v1/ads/impression");
  assert.equal(ADS_IMPRESSION_METHOD, "POST");
});

test("served/viewable/clicked counted separately, 202", () => {
  const ep = createImpressionEndpoint();
  assert.deepEqual(ep.handle(ev()),
    { status: 202, counted: true, counters: { served: 1, viewable: 0, clicked: 0 } });
  assert.equal(ep.handle(viewable("imp-1")).counters.viewable, 1);
  const click = ep.handle(ev({ type: "clicked" }));
  assert.deepEqual(click.counters, { served: 1, viewable: 1, clicked: 1 });
  assert.deepEqual(ep.snapshot(),
    { "bucket-a:2026-12-23": { served: 1, viewable: 1, clicked: 1 } });
});

test("dedupe replay is 200 no-op, incl. one click per impression", () => {
  const ep = createImpressionEndpoint();
  ep.handle(viewable("imp-1"));
  ep.handle(ev({ type: "clicked" }));
  for (const e of [viewable("imp-1"), ev({ type: "clicked" })]) {
    const r = ep.handle(e);
    assert.equal(r.status, 200);
    assert.equal(r.counted, false);
    assert.equal(r.duplicate, true);
    assert.deepEqual(r.counters, { served: 0, viewable: 1, clicked: 1 });
  }
});

test("viewable requires >=1000ms focus or user action", () => {
  const ep = createImpressionEndpoint();
  const low = ep.handle(viewable("a", { focusedContinuousMs: 999 }));
  assert.equal(low.status, 422);
  assert.deepEqual(low.errors, ["viewable_below_1000ms"]);
  assert.equal(ep.handle(viewable("a")).status, 202); // not consumed
  assert.equal(ep.handle(viewable("b",
    { focusedContinuousMs: 0, userAction: true })).status, 202);
});

test("cap 6/day/user total across creatives; 7th 409, served/clicked never cap", () => {
  const ep = createImpressionEndpoint();
  const ids = PLACEHOLDER_HOUSE_CREATIVES.map((c) => c.id);
  for (let i = 0; i < 6; i++) {
    const r = ep.handle(viewable(`imp-${i}`, { creativeId: ids[i % 4] }));
    assert.equal(r.status, 202, `viewable ${i + 1}`);
    assert.equal(r.counters.viewable, i + 1);
  }
  const seventh = ep.handle(viewable("imp-6"));
  assert.equal(seventh.status, 409);
  assert.deepEqual(seventh.errors, ["daily_cap_reached"]);
  assert.equal(seventh.counters.viewable, 6);
  // Duplicate at cap is a no-op, not an error.
  assert.equal(ep.handle(viewable("imp-0")).status, 200);
  // Served/clicked still count at cap.
  assert.equal(ep.handle(ev({ impressionId: "imp-6" })).status, 202);
  assert.equal(ep.handle(ev({ type: "clicked", impressionId: "imp-6" })).status, 202);
  // New day / new bucket resets by key.
  assert.equal(ep.handle(viewable("imp-7", { localDate: "2026-12-24" })).status, 202);
  assert.equal(ep.handle(viewable("imp-8", { installDayHash: "bucket-b" })).status, 202);
});

test("validation fails closed 422, nothing counted", () => {
  const ep = createImpressionEndpoint();
  const bad = [
    [ev({ type: "seen" }), "type_invalid"],
    [ev({ impressionId: "" }), "impression_id_invalid"],
    [ev({ impressionId: "a;b" }), "impression_id_invalid"],
    [ev({ impressionId: 42 }), "impression_id_invalid"],
    [ev({ creativeId: "nope" }), "creative_unknown"],
    [ev({ localDate: "2026-02-30" }), "local_date_invalid"],
    [ev({ localDate: "23-12-2026" }), "local_date_invalid"],
    [ev({ installDayHash: "" }), "install_day_hash_invalid"],
    [null, "event_invalid"],
    ["x", "event_invalid"],
  ];
  for (const [input, code] of bad) {
    const r = ep.handle(input);
    assert.equal(r.status, 422, code);
    assert.ok(r.errors.includes(code), `${code} in ${r.errors}`);
  }
  assert.deepEqual(ep.snapshot(), {});
  assert.deepEqual(validateImpressionEvent(ev()), []);
});

test("allowlist: prompt/path/repo/identity dropped, never echoed/stored", () => {
  const dirty = ev({
    prompt: "secret prompt", code: "x", path: "/home/u/repo",
    repo: "r", remote: "git@x", user: "u", email: "e@x",
  });
  assert.deepEqual(Object.keys(sanitizeImpressionEvent(dirty)).sort(),
    ["creativeId", "impressionId", "installDayHash", "localDate", "type"]);
  const ep = createImpressionEndpoint();
  const r = ep.handle(dirty);
  assert.equal(r.status, 202);
  assert.ok(!JSON.stringify([r, ep.snapshot()]).includes("secret"));
});

test("placeholder creatives pending/not_approved; counting grants no eligibility", () => {
  for (const c of PLACEHOLDER_HOUSE_CREATIVES) {
    assert.equal(c.status, "pending");
    assert.ok(c.destinationUrl.includes(".example"));
  }
  // Events count for shape only; response carries no destination.
  const r = createImpressionEndpoint().handle(ev());
  assert.ok(!JSON.stringify(r).includes("busker.example"));
});

test("HTTP adapter: disabled by default, kill switch, method, headers", () => {
  const off = handleAdsImpressionRequest({ body: ev() });
  assert.equal(off.status, 200);
  assert.deepEqual(off.body, { counted: false, errors: ["ads_disabled"] });
  const kill = handleAdsImpressionRequest(
    { body: ev(), enabled: true, killSwitch: true });
  assert.deepEqual(kill.body.errors, ["kill_switch"]);
  const get = handleAdsImpressionRequest(
    { method: "GET", body: ev(), enabled: true });
  assert.equal(get.status, 405);
  assert.equal(get.headers.allow, "POST");
  assert.equal(get.headers["cache-control"], "no-store");
  // Body cannot enable ads or lift kill switch.
  const sneaky = handleAdsImpressionRequest(
    { body: ev({ enabled: true, killSwitch: false }) });
  assert.deepEqual(sneaky.body.errors, ["ads_disabled"]);
});

test("HTTP adapter: shared endpoint persists counters across requests", () => {
  const endpoint = createImpressionEndpoint();
  const handler = createAdsImpressionHandler({ enabled: true, endpoint });
  assert.equal(handler({ body: ev() }).status, 202);
  assert.equal(handler({ body: viewable("imp-1") }).body.counters.viewable, 1);
  assert.equal(handler({ body: viewable("imp-1") }).body.duplicate, true);
  const bad = handler({ body: ev({ creativeId: "nope" }) });
  assert.equal(bad.status, 422);
  assert.deepEqual(bad.body.errors, ["creative_unknown"]);
});

test("custom creatives context: only supplied ids known", () => {
  const ep = createImpressionEndpoint({ creatives: [{ id: "house-x" }] });
  assert.equal(ep.handle(ev({ creativeId: "house-x" })).status, 202);
  assert.equal(ep.handle(ev({ impressionId: "i2" })).status, 422);
  const badCtx = handleAdsImpressionRequest(
    { body: ev(), enabled: true, creatives: "nope" });
  assert.equal(badCtx.status, 422);
  assert.deepEqual(badCtx.body.errors, ["invalid_creatives"]);
});

test("no network primitives in source", () => {
  const src = readFileSync(
    new URL("../src/ads/impression.mjs", import.meta.url), "utf8");
  for (const needle of ["fetch(", "node:http", "node:net", "node:dns",
    "child_process", "WebSocket"])
    assert.ok(!src.includes(needle), needle);
});
