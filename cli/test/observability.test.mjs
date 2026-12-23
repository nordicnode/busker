import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  createAdsObserver, formatAdsMetrics, observeAdsDecision,
  sanitizeAdsEvent, toJsonLines,
} from "../src/busker/observability.mjs";

const MARKER = "SECRET_MARKER_PROMPT_CODE_PATH";

test("sanitizes to allowlist only, revenue 0, buckets numbers", () => {
  const e = sanitizeAdsEvent({
    type: "decision", outcome: "suppressed", reason: "kill_switch",
    plan: "free", linkMode: "plain", terminalFamily: "gnome",
    creativeId: "waitlist", viewableTodayHouseTotal: 99,
    durationMs: 250, width: 100, turnCount: 2, servable: false,
    paused: true, atMs: 1700000123456, revenue: 500, credit: 9,
    prompt: MARKER, code: MARKER, path: `/home/x/${MARKER}`,
    repo: MARKER, destination: `https://x.example/${MARKER}`,
    headline: MARKER, email: `${MARKER}@x.example`,
  });
  assert.equal(e.revenue, 0);
  assert.equal(e.houseOnly, true);
  assert.equal(e.viewableToday, 6); // clamped to cap
  assert.equal(e.durationBucketMs, "le300");
  assert.equal(e.widthBucket, "80_119");
  assert.equal(e.turnBucket, "le3");
  assert.equal(e.atMinute % 60000, 0);
  assert.ok(!JSON.stringify(e).includes(MARKER));
  assert.ok(!("prompt" in e) && !("destination" in e));
});

test("never accesses sensitive fields (throwing getters)", () => {
  const input = { type: "served", outcome: "counted" };
  for (const k of ["prompt", "code", "path", "repo", "remote", "cwd",
    "destination", "headline", "url", "email", "installDayHash",
    "messages", "env", "token"])
    Object.defineProperty(input, k, {
      get() { throw new Error(`touched ${k}`); },
    });
  const e = sanitizeAdsEvent(input);
  assert.equal(e.type, "served");
});

test("closed taxonomies: junk reason/outcome/plan/link/terminal fold", () => {
  const e = sanitizeAdsEvent({
    type: "suppressed", reason: MARKER, outcome: MARKER,
    plan: MARKER, linkMode: MARKER, terminalFamily: MARKER,
    creativeId: `../${MARKER}`,
  });
  assert.equal(e.reason, "unknown_reason");
  assert.equal(e.outcome, "ok");
  assert.ok(!("plan" in e) && !("linkMode" in e) &&
    !("terminalFamily" in e) && !("creativeId" in e));
  assert.ok(!JSON.stringify(e).includes(MARKER));
});

test("invalid type/null/junk dropped, not recorded", () => {
  const o = createAdsObserver();
  for (const bad of [null, undefined, 42, "x", {}, { type: MARKER },
    { type: "prompt" }]) assert.equal(o.record(bad), null);
  const s = o.snapshot();
  assert.equal(s.recorded, 0);
  assert.equal(s.droppedInvalid, 7);
});

test("coarse tags only via closed vocabularies", () => {
  const e = sanitizeAdsEvent({
    type: "decision",
    tags: { lang: "js", task: "coding", country: "us",
      prompt: MARKER, lang2: MARKER },
  });
  assert.deepEqual([...e.tags],
    ["lang:javascript", "task:coding", "country:US"]);
});

test("observer aggregates, bounded ring, sink gets sanitized only", () => {
  const seen = [];
  const o = createAdsObserver({ sink: (e) => seen.push(e), maxEvents: 3 });
  for (let i = 0; i < 5; i++)
    o.record({ type: "viewable", outcome: "counted",
      creativeId: "waitlist", prompt: MARKER });
  o.record({ type: "cap", reason: "daily_cap_reached",
    outcome: "refused" });
  const s = o.snapshot();
  assert.equal(s.recorded, 6);
  assert.equal(s.buffered, 3);
  assert.equal(s.evicted, 3);
  assert.equal(s.byType.viewable, 5);
  assert.equal(s.byReason.daily_cap_reached, 1);
  assert.equal(s.byCreative.waitlist, 5);
  assert.equal(seen.length, 6);
  assert.ok(!JSON.stringify(seen).includes(MARKER));
});

test("sink failure swallowed and counted, slot unaffected", () => {
  const o = createAdsObserver({ sink: () => { throw new Error(MARKER); } });
  const e = o.record({ type: "served", outcome: "counted" });
  assert.equal(e.type, "served");
  assert.equal(o.snapshot().sinkErrors, 1);
  assert.ok(!JSON.stringify(o.snapshot()).includes(MARKER));
});

test("creative cardinality capped, overflow folds to other", () => {
  const o = createAdsObserver();
  for (let i = 0; i < 40; i++)
    o.record({ type: "served", creativeId: `c${i}` });
  const s = o.snapshot();
  assert.ok(Object.keys(s.byCreative).length <= 33);
  assert.ok(s.byCreative.other >= 8);
});

test("placeholder decision observes suppressed servable path, $0", () => {
  const o = createAdsObserver();
  observeAdsDecision(o,
    { row: null, reason: "no_approved_creative" },
    { plan: "free", width: 80, turnCount: 9, prompt: MARKER });
  const s = o.snapshot();
  assert.equal(s.byOutcome.suppressed, 1);
  assert.equal(s.revenue, 0);
  assert.ok(!JSON.stringify(o.events()).includes(MARKER));
});

test("duration/width/turn bucket boundaries", () => {
  const b = (x) => sanitizeAdsEvent({ type: "decision", ...x });
  assert.equal(b({ durationMs: 300 }).durationBucketMs, "le300");
  assert.equal(b({ durationMs: 301 }).durationBucketMs, "le1000");
  assert.equal(b({ durationMs: 5000 }).durationBucketMs, "gt1000");
  assert.equal(b({ durationMs: NaN }).durationBucketMs, undefined);
  assert.equal(b({ width: 31 }).widthBucket, "lt32");
  assert.equal(b({ width: 32 }).widthBucket, "32_79");
  assert.equal(b({ turnCount: 3 }).turnBucket, "le3");
  assert.equal(b({ turnCount: 4 }).turnBucket, "4_10");
});

test("format + json lines contain no marker, re-sanitize raw", () => {
  const o = createAdsObserver();
  o.record({ type: "clicked", outcome: "counted", prompt: MARKER });
  const text = formatAdsMetrics(o.snapshot());
  assert.match(text, /revenue=0/);
  assert.match(text, /ads_type\{type="clicked"\} 1/);
  const lines = toJsonLines([{ type: "served", prompt: MARKER },
    { type: MARKER }]);
  assert.ok(!text.includes(MARKER) && !lines.includes(MARKER));
  assert.equal(lines.trim().split("\n").length, 2);
});

test("prototype pollution shapes cannot pollute snapshot", () => {
  const o = createAdsObserver();
  o.record(JSON.parse('{"type":"served","__proto__":{"x":1},' +
    '"constructor":{"prototype":{"x":1}}}'));
  assert.equal({}.x, undefined);
  assert.equal(o.snapshot().byType.served, 1);
});

test("no network/env/clock/storage surface in source", () => {
  const src = readFileSync(
    new URL("../src/busker/observability.mjs", import.meta.url), "utf8");
  for (const bad of ["fetch(", "process.env", "Date.now", "Math.random",
    "node:fs", "node:http", "WebSocket"])
    assert.ok(!src.includes(bad), bad);
});
