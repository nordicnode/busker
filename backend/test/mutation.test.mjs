// Adapted selective landing (Space99, nordicnode009@gmail.com): approval/
// receipt/aggregate modules are not on main (prior selective landings
// skipped them), so their describes/imports were dropped; everything else
// verbatim. Serving disabled, placeholders serve nothing.
// Mutation / security regression harness (backend ads, house-only).
//
// Purpose: kill mutants. Every assertion pins an exact boundary,
// precedence order, constant, or reason spelling, so flipping a
// comparison (< vs <=), negating a guard, swapping &&/||, moving a
// cap by one, or reordering a gate turns this file red. Security
// cases are the attack shapes those mutants would let through:
// query/body injection, disguised paid creatives, placeholder
// approval, receipt tampering, prototype pollution, and money
// appearing from non-settled sources. Placeholder-only throughout:
// nothing here serves a real ad, moves money, or touches a network.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  DAILY_VIEWABLE_CAP, ELIGIBILITY_REASONS, FIRST_TURNS_SUPPRESSED,
  FREEZE_IDLE_SECONDS, LABEL, MAX_HEADLINE, MAX_URL_BYTES, MIN_WIDTH,
  PLACEHOLDER_HOUSE_CREATIVES, ROTATE_SECONDS, VIEWABLE_FOCUS_MS,
  advance, canServe, directBlockReason, isEligible, isViewable,
  recordViewable, renderSlot, startRotation, validateCreative,
} from "../src/ads/house.mjs";
import {
  adsNext, handleAdsNextRequest, sanitizeCoarseTags,
} from "../src/ads/next.mjs";
import { decideWaterfall, pacingAllowance, pickEvenIndex }
  from "../src/ads/waterfall.mjs";
import {
  classifyCreative, guardAction, guardConfig, guardCreatives,
  guardDecision,
} from "../src/ads/suppression.mjs";
import {
  createKillSwitch, hideAdsDecision, normalizeKillSwitch,
  parseKillSwitchValue, renderSlotUnlessPaused, resolveAdsGate,
} from "../src/ads/kill-switch.mjs";
import {
  createImpressionEndpoint, handleAdsImpressionRequest,
} from "../src/ads/impression.mjs";
import {
  OUT_OF_POCKET_CAP_MINOR, PUBLIC_DELAY_DAYS, PUBLIC_MONTH_FIELDS,
  createLedger, validateLedgerEntry,
} from "../src/ads/ledger.mjs";
import { evaluateSponsorUnlock, validateUnlockDecision }
  from "../src/ads/unlock.mjs";
import { adsUsage, handleAdsUsageRequest } from "../src/ads/usage.mjs";
import { extractContextTags } from "../src/ads/context-tags.mjs";
import { createAdCommand, parseAdCommand } from "../src/ads/ad-command.mjs";

const GOOD = Object.freeze({
  id: "house-1", headline: "Hello terminal devs",
  displayDomain: "busker.dev", destinationUrl: "https://busker.dev/x",
  advertiser: "Busker", status: "approved",
  approvedBy: "hal", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: "imp-1",
});
const GOOD2 = Object.freeze({ ...GOOD, id: "house-2", impressionId: "imp-2" });
const CTX = Object.freeze({
  enabled: true, killSwitch: false, creatives: [GOOD, GOOD2],
  plan: "free", turnCount: 4, viewableTodayHouseTotal: 0, width: 80,
});
const noLeak = (value, marker = "SECRET_MARKER") =>
  assert.ok(!JSON.stringify(value).includes(marker), "marker leaked");

describe("mutation: settled constants cannot drift by one", () => {
  test("every security constant is exact", () => {
    assert.equal(LABEL, "[Ad]");
    assert.equal(MAX_HEADLINE, 80);
    assert.equal(MIN_WIDTH, 32);
    assert.equal(ROTATE_SECONDS, 60);
    assert.equal(FREEZE_IDLE_SECONDS, 30);
    assert.equal(DAILY_VIEWABLE_CAP, 6);
    assert.equal(FIRST_TURNS_SUPPRESSED, 3);
    assert.equal(VIEWABLE_FOCUS_MS, 1000);
    assert.equal(MAX_URL_BYTES, 2083);
    assert.equal(OUT_OF_POCKET_CAP_MINOR, 1000);
    assert.equal(PUBLIC_DELAY_DAYS, 15);
    assert.deepEqual({ ...ELIGIBILITY_REASONS }, {
      plan: "plan_not_free_or_guest",
      byokRoute: "byok_route_no_ads",
      unknownRoute: "route_unknown_no_ads",
      firstTurns: "first_turns_suppressed",
      dailyCap: "daily_cap_reached",
      perAdCap: "per_ad_cap_reached",
      width: "width_below_32",
      paidPrecedence: "paid_creative_takes_precedence",
    });
    assert.ok(Object.isFrozen(ELIGIBILITY_REASONS));
    assert.equal(PLACEHOLDER_HOUSE_CREATIVES.length, 4);
    for (const p of PLACEHOLDER_HOUSE_CREATIVES) {
      assert.equal(p.status, "pending");
      assert.equal(p.approvedBy, null);
      assert.ok(p.destinationUrl.includes(".example"));
      assert.ok(validateCreative(p).includes("not_approved"));
    }
  });
});

describe("mutation: eligibility boundaries and reason order", () => {
  const base = { plan: "free", turnCount: 4, viewableTodayHouseTotal: 0 };
  test("turn 3 suppressed, turn 4 eligible; cap 5 ok, cap 6 blocked", () => {
    assert.deepEqual(isEligible({ ...base, turnCount: 3 }).reasons,
      ["first_turns_suppressed"]);
    assert.deepEqual(isEligible({ ...base, turnCount: 4 }),
      { eligible: true, reasons: [] });
    assert.equal(isEligible({ ...base, viewableTodayHouseTotal: 5 }).eligible, true);
    assert.deepEqual(isEligible({ ...base, viewableTodayHouseTotal: 6 }).reasons,
      ["daily_cap_reached"]);
    assert.equal(canServe(5), true);
    assert.equal(canServe(6), false);
    assert.equal(canServe(-1), false); // negative counter is corrupt, fail closed
    assert.equal(recordViewable(5), 6);
    assert.equal(recordViewable(6), null);
  });
  test("width 31 blocks, 32 passes, absent width passes", () => {
    assert.deepEqual(isEligible({ ...base, width: 31 }).reasons, ["width_below_32"]);
    assert.equal(isEligible({ ...base, width: 32 }).eligible, true);
    assert.equal(isEligible({ ...base, width: null }).eligible, true);
    assert.deepEqual(isEligible({ ...base, width: NaN }).reasons, ["width_below_32"]);
  });
  test("plan gate: free/guest only, case/space tolerant, junk fails closed", () => {
    for (const plan of ["free", "guest", " Free ", "GUEST"])
      assert.equal(isEligible({ ...base, plan }).eligible, true, plan);
    for (const plan of ["plus", "byok", "free2", "", null, undefined, 1, ["free"]])
      assert.deepEqual(isEligible({ ...base, plan }).reasons,
        ["plan_not_free_or_guest"], String(plan));
  });
  test("all walls at once emit reasons in canonical order, no duplicates", () => {
    const out = isEligible({
      plan: "plus", turnCount: 0, viewableTodayHouseTotal: 99,
      width: 10, hasEligiblePaid: true,
    });
    assert.deepEqual(out.reasons, [
      "plan_not_free_or_guest", "first_turns_suppressed",
      "daily_cap_reached", "width_below_32",
      "paid_creative_takes_precedence",
    ]);
    assert.equal(out.eligible, false);
  });
  test("junk counters suppress instead of passing by comparison accident", () => {
    for (const turnCount of [NaN, Infinity, "4", null, undefined])
      assert.ok(isEligible({ ...base, turnCount }).reasons
        .includes("first_turns_suppressed"), String(turnCount));
    for (const viewableTodayHouseTotal of [NaN, "0", null, undefined])
      assert.ok(isEligible({ ...base, viewableTodayHouseTotal }).reasons
        .includes("daily_cap_reached"), String(viewableTodayHouseTotal));
  });
  test("viewable: 999ms no, 1000ms yes, action yes, junk focus no", () => {
    assert.equal(isViewable({ focusedContinuousMs: 999 }), false);
    assert.equal(isViewable({ focusedContinuousMs: 1000 }), true);
    assert.equal(isViewable({ focusedContinuousMs: 0, userAction: true }), true);
    assert.equal(isViewable({ focusedContinuousMs: NaN }), false);
    assert.equal(isViewable({ focusedContinuousMs: "1000" }), false);
    assert.equal(isViewable({ focusedContinuousMs: Infinity }), false);
    assert.equal(isViewable({ userAction: "false" }), false);
    assert.equal(isViewable({ userAction: 1 }), false);
    assert.equal(isViewable({}), false);
  });
});

describe("mutation: creative validation edges", () => {
  test("headline length 0/1/80/81, rejected not truncated", () => {
    assert.ok(validateCreative({ ...GOOD, headline: "" }).includes("headline_length"));
    assert.deepEqual(validateCreative({ ...GOOD, headline: "x" }), []);
    assert.deepEqual(validateCreative({ ...GOOD, headline: "x".repeat(80) }), []);
    assert.ok(validateCreative({ ...GOOD, headline: "x".repeat(81) })
      .includes("headline_length"));
    // Code points, not UTF-16 units: 80 astral chars pass, 81 fail.
    assert.deepEqual(validateCreative({ ...GOOD, headline: "𝄞".repeat(80) }), []);
    assert.ok(validateCreative({ ...GOOD, headline: "𝄞".repeat(81) })
      .includes("headline_length"));
  });
  test("URL byte boundary: 2082 ok, 2083 rejected", () => {
    const prefix = "https://busker.dev/";
    const ok = prefix + "a".repeat(2082 - prefix.length);
    const long = prefix + "a".repeat(2083 - prefix.length);
    assert.equal(new TextEncoder().encode(ok).length, 2082);
    assert.deepEqual(validateCreative({ ...GOOD, destinationUrl: ok }), []);
    assert.ok(validateCreative({ ...GOOD, destinationUrl: long })
      .includes("url_control_or_too_long"));
  });
  test("destination: https only, exact/subdomain match, confusables refused", () => {
    const cases = [
      ["https://busker.dev/x", []],
      ["https://sub.busker.dev/x", []],
      ["https://deep.sub.busker.dev/x", []],
      ["https://BUSKER.DEV/x", []],
      ["http://busker.dev/x", ["destination_not_https"]],
      ["javascript:alert(1)", ["destination_not_https"]],
      ["data:text/html,hi", ["destination_not_https"]],
      ["//busker.dev/x", ["destination_not_https"]],
      ["https://evilbusker.dev/x", ["domain_mismatch"]],
      ["https://busker.dev.evil.com/x", ["domain_mismatch"]],
      ["https://busker.dev@evil.com/x", ["domain_mismatch"]],
      ["https://evil.com#@busker.dev/", ["domain_mismatch"]],
      ["https://busker.dev./x", ["domain_mismatch"]],
      ["https://busker.dev%2e@evil.com/x", ["domain_mismatch"]],
    ];
    for (const [destinationUrl, errors] of cases)
      assert.deepEqual(validateCreative({ ...GOOD, destinationUrl }), errors,
        destinationUrl);
  });
  test("approval stamp: status, approver and timestamp all required", () => {
    assert.ok(validateCreative({ ...GOOD, status: "pending" }).includes("not_approved"));
    assert.ok(validateCreative({ ...GOOD, status: "Approved" }).includes("not_approved"));
    assert.ok(validateCreative({ ...GOOD, approvedBy: null })
      .includes("approved_without_approver"));
    assert.ok(validateCreative({ ...GOOD, approvedBy: "" })
      .includes("approved_without_approver"));
    assert.ok(validateCreative({ ...GOOD, approvedAt: null })
      .includes("approved_without_approver"));
  });
  test("mimicry and control characters, including DEL and OSC8 injection", () => {
    for (const headline of ["error: boom", " Error: boom", "WARNING: x",
      "system: x", "notice: x", "warn: x"])
      assert.ok(validateCreative({ ...GOOD, headline })
        .includes("headline_mimicry"), headline);
    assert.deepEqual(validateCreative({ ...GOOD, headline: "Errors explained" }), []);
    for (const headline of ["a\x1bb", "a\x07b", "a\x7fb", "a\nb",
      "\x1b]8;;https://evil.com\x1b\\click"])
      assert.ok(validateCreative({ ...GOOD, headline })
        .includes("headline_control_chars"), JSON.stringify(headline));
    assert.ok(validateCreative({ ...GOOD, impressionId: "a;b" })
      .includes("impression_id_invalid"));
    assert.ok(validateCreative({ ...GOOD, impressionId: "" })
      .includes("impression_id_invalid"));
    assert.deepEqual(validateCreative({ ...GOOD, impressionId: null }), []);
  });
});

describe("mutation: rendering exactness", () => {
  test("plain row at width 32 is exact and label-first; 31 hides", () => {
    assert.equal(renderSlot(GOOD, { width: 32 }),
      "[Ad] Busker: Hello termin… (/ad)");
    assert.equal(renderSlot(GOOD, { width: 31 }), null);
    assert.equal(renderSlot(GOOD, { width: NaN }), null);
    assert.equal(renderSlot(PLACEHOLDER_HOUSE_CREATIVES[0], { width: 120 }), null);
  });
  test("OSC8: label outside link, id param exact, closer exact", () => {
    assert.equal(renderSlot(GOOD, { width: 80, linkMode: "osc8" }),
      "[Ad] Busker: \x1b]8;id=imp-1;https://busker.dev/x\x1b\\" +
      "Hello terminal devs\x1b]8;;\x1b\\");
    assert.equal(
      renderSlot({ ...GOOD, impressionId: null }, { width: 80, linkMode: "osc8" }),
      "[Ad] Busker: \x1b]8;;https://busker.dev/x\x1b\\" +
      "Hello terminal devs\x1b]8;;\x1b\\");
    assert.throws(() => renderSlot(GOOD, { width: 80, linkMode: "html" }),
      /unknown link_mode/);
  });
});

describe("mutation: rotation freeze/resume boundaries", () => {
  test("60s boundary, idle exactly 30.000 freezes, 29.999 rotates", () => {
    let s = startRotation(["a", "b", "c", "d"], { now: 0 });
    assert.equal(s.currentId, "a");
    s = advance(s, { now: 59.999, lastActivityAt: 59.999 });
    assert.equal(s.currentId, "a");
    s = advance(s, { now: 60, lastActivityAt: 60 });
    assert.equal(s.currentId, "b");
    s = advance(s, { now: 120, lastActivityAt: 120 });
    assert.equal(s.currentId, "c");
    const frozen = advance(s, { now: 180, lastActivityAt: 150 });
    assert.equal(frozen.currentId, "c");
    assert.equal(frozen.frozen, true);
    const still = advance(frozen, { now: 10000, lastActivityAt: 150 });
    assert.equal(still.currentId, "c"); // D withheld while idle, no burst
    const resumed = advance(frozen, { now: 240.999, lastActivityAt: 181 });
    assert.equal(resumed.currentId, "c");
    assert.equal(resumed.frozen, false);
    const d = advance(resumed, { now: 241, lastActivityAt: 181 });
    assert.equal(d.currentId, "d"); // exactly activity + 60
    const notFrozen = advance(s, { now: 180, lastActivityAt: 150.001 });
    assert.equal(notFrozen.currentId, "d");
    assert.equal(notFrozen.frozen, false);
  });
  test("busy defers with no catch-up; long sleep advances one step only", () => {
    const s = startRotation(["a", "b", "c"], { now: 0 });
    assert.equal(advance(s, { now: 10000, lastActivityAt: 10000, busy: true }), s);
    assert.equal(advance(s, { now: NaN, lastActivityAt: 0 }), s);
    assert.equal(advance(s, { now: 10000, lastActivityAt: NaN }), s);
    const after = advance(s, { now: 10000, lastActivityAt: 10000 });
    assert.equal(after.currentId, "b");
    assert.equal(after.nextRotationAt, 10060);
  });
});

describe("mutation: direct aggregate cap precedence", () => {
  test("undecided beats campaign, campaign beats aggregate, edges exact", () => {
    assert.equal(directBlockReason({ aggregateCap: null, campaignToday: 99 }),
      "aggregate_cap_undecided");
    for (const aggregateCap of [0, -1, 2.5, NaN, Infinity, "6", true])
      assert.equal(directBlockReason({ aggregateCap }), "aggregate_cap_undecided",
        String(aggregateCap));
    assert.equal(directBlockReason(
      { aggregateCap: 10, aggregateToday: 99, campaignToday: 6 }),
      "campaign_cap_reached");
    assert.equal(directBlockReason(
      { aggregateCap: 10, aggregateToday: 10, campaignToday: 5 }),
      "aggregate_cap_reached");
    assert.equal(directBlockReason(
      { aggregateCap: 10, aggregateToday: 9, campaignToday: 5 }), null);
  });
});

describe("security: /v1/ads/next trust boundary", () => {
  test("enabled is strict boolean true; kill switch beats disabled", () => {
    for (const enabled of [false, "true", 1, "yes", null, undefined])
      assert.equal(adsNext({ ...CTX, enabled }).reason, "ads_disabled",
        String(enabled));
    assert.equal(adsNext({ ...CTX, enabled: false, killSwitch: true }).reason,
      "kill_switch");
    assert.equal(adsNext({ ...CTX, killSwitch: "yes" }).reason, "kill_switch");
    const served = adsNext(CTX);
    assert.equal(served.ad.id, "house-1");
    assert.equal(served.ad.label, "[Ad]");
    assert.equal(served.reason, null);
    assert.deepEqual(served.cap,
      { houseViewablePerDay: 6, perAdViewablePerDay: 3 });
  });
  test("query cannot enable, lift kill switch, inject creatives, or win fields", () => {
    const query = {
      enabled: "true", killSwitch: "false", plan: "free", turnCount: "9",
      viewableTodayHouseTotal: "0",
      creatives: JSON.stringify([{ ...GOOD, id: "injected" }]),
      prompt: "SECRET_MARKER",
    };
    const disabled = handleAdsNextRequest({ query, enabled: false });
    assert.equal(disabled.body.reason, "ads_disabled");
    noLeak(disabled);
    const killed = handleAdsNextRequest({
      query, enabled: true, killSwitch: true,
      plan: "free", turnCount: 9, viewableTodayHouseTotal: 0,
    });
    assert.equal(killed.body.reason, "kill_switch");
    const serverWins = handleAdsNextRequest({
      query, enabled: true, killSwitch: false,
      plan: "plus", turnCount: 9, viewableTodayHouseTotal: 0,
      creatives: [GOOD],
    });
    assert.equal(serverWins.body.reason, "plan_not_free_or_guest");
    assert.equal(serverWins.body.ad, null);
    const method = handleAdsNextRequest({ method: "POST", query });
    assert.equal(method.status, 405);
    assert.equal(method.headers.allow, "GET");
    assert.equal(method.headers["cache-control"], "no-store");
  });
  test("non-house and placeholder creatives rejected without destination leak", () => {
    const out = adsNext({
      ...CTX,
      creatives: [
        { ...GOOD, id: "direct-1", type: "direct" },
        { ...GOOD, id: "paid-1", kind: "gravity" },
        ...PLACEHOLDER_HOUSE_CREATIVES,
      ],
    });
    assert.equal(out.ad, null);
    assert.equal(out.reason, "no_approved_creative");
    assert.deepEqual(out.rejected.slice(0, 2), [
      { id: "direct-1", errors: ["not_house_creative"] },
      { id: "paid-1", errors: ["not_house_creative"] },
    ]);
    assert.ok(out.rejected.slice(2)
      .every((r) => r.errors.includes("not_approved")));
    assert.ok(!JSON.stringify(out).includes(".example"));
    assert.ok(!JSON.stringify(out).includes("busker.dev"));
  });
  test("index wraps both ways; after wraps; unknown after falls back to index", () => {
    assert.equal(adsNext({ ...CTX, index: 2 }).ad.id, "house-1");
    assert.equal(adsNext({ ...CTX, index: -1 }).ad.id, "house-2");
    assert.equal(adsNext({ ...CTX, after: "house-2" }).ad.id, "house-1");
    assert.equal(adsNext({ ...CTX, after: "nope", index: 1 }).ad.id, "house-2");
    assert.equal(adsNext({ ...CTX, index: 0.5 }).reason, "invalid_index");
    assert.equal(adsNext({ ...CTX, turnCount: 3.5 }).reason, "invalid_turn_count");
    assert.equal(adsNext({ ...CTX, viewableTodayHouseTotal: -1 }).reason,
      "invalid_viewable_counter");
  });
  test("coarse tags: allowlist, token length 32 ok / 33 dropped, no pollution", () => {
    assert.deepEqual(sanitizeCoarseTags({
      lang: "EN", engine: "gpt-5", task: "code", country: "us",
      prompt: "SECRET_MARKER", path: "/SECRET_MARKER", repo: "SECRET_MARKER",
    }), { lang: "en", engine: "gpt-5", task: "code", country: "US" });
    assert.deepEqual(sanitizeCoarseTags({ lang: "a".repeat(32) }),
      { lang: "a".repeat(32) });
    assert.deepEqual(sanitizeCoarseTags({ lang: "a".repeat(33) }), {});
    assert.deepEqual(sanitizeCoarseTags({ country: "USA" }), {});
    assert.deepEqual(sanitizeCoarseTags({ country: "u1" }), {});
    const polluted = JSON.parse(
      '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}},"lang":"en"}');
    assert.deepEqual(sanitizeCoarseTags(polluted), { lang: "en" });
    assert.equal({}.polluted, undefined);
    assert.deepEqual(extractContextTags({
      locale: "zh-Hans-CN", engine: "claude-sonnet-4", task: "code review",
      prompt: "SECRET_MARKER", path: "/SECRET_MARKER",
    }), { lang: "zh", engine: "claude", task: "review", country: "CN" });
    assert.deepEqual(extractContextTags({
      locale: "es-419", engine: "https://evil.example/x", task: "free text",
    }), { lang: "es" });
  });
});

describe("security: suppression is by signal, not label", () => {
  test("disguised paid/affiliate signals suppress a house-labelled creative", () => {
    const disguised = [
      { type: "house", advertiser: "Acme" },
      { type: "house", cpm: 0 },
      { type: "house", commissionRate: 0 },
      { type: "house", affiliateTag: "x" },
      { type: "house", network: "gravity" },
      { type: "house", source: "ethicalads" },
      { type: "mystery" },
      { destinationUrl: "https://busker.dev/x?tag=abc" },
      { destinationUrl: "https://busker.dev/x?ref=abc" },
      { destinationUrl: "https://busker.dev/ref/abc" },
    ];
    for (const patch of disguised) {
      const out = classifyCreative({ ...GOOD, ...patch });
      assert.equal(out.suppressed, true, JSON.stringify(patch));
      assert.ok(!JSON.stringify(out).includes("busker.dev"));
    }
    assert.equal(classifyCreative({
      ...GOOD, destinationUrl: "https://busker.dev/x?utm_source=launch",
    }).suppressed, false); // analytics is not an affiliate placement
    assert.equal(classifyCreative({ ...GOOD, advertiser: " busker " }).kind, "house");
    assert.equal(classifyCreative(null).suppressed, true);
    const guarded = guardCreatives([GOOD, { ...GOOD2, type: "direct" }]);
    assert.deepEqual(guarded.house.map((c) => c.id), ["house-1"]);
    assert.deepEqual(guarded.suppressed.map((c) => c.id), ["house-2"]);
    assert.equal(guardCreatives("nope").ok, false);
  });
  test("config/action/decision guards strip and refuse, input unmutated", () => {
    const input = {
      enabled: true, directEnabled: true, gravityEnabled: "yes",
      affiliateEnabled: 1, sponsorEnabled: false, cpm: 500,
      note: "keep",
    };
    const out = guardConfig(input);
    assert.equal(out.config.directEnabled, false);
    assert.equal(out.config.gravityEnabled, false);
    assert.equal(out.config.affiliateEnabled, false);
    assert.equal(out.config.sponsorEnabled, false);
    assert.ok(!out.stripped.includes("sponsorEnabled"));
    assert.equal("cpm" in out.config, false);
    assert.equal(input.directEnabled, true);
    assert.equal(input.cpm, 500);
    for (const action of ["outreach", "contact", "apply", "pricing",
      "negotiate", "invoice", "Out-Reach", "teleport"])
      assert.equal(guardAction(action).allowed, false, action);
    for (const action of ["serve", "approve", "record", "render"])
      assert.equal(guardAction(action).allowed, true, action);
    const decision = guardDecision({
      tier: "direct", ad: { ...GOOD, type: "direct" }, reason: null,
    });
    assert.equal(decision.ad, null);
    assert.equal(decision.tier, null);
    assert.ok(!JSON.stringify(decision).includes("busker.dev"));
    const houseDecision = { tier: "house", ad: GOOD };
    assert.equal(guardDecision(houseDecision), houseDecision);
  });
});

describe("security: kill switch precedence and hiding", () => {
  test("parse table exact; any true/invalid wins over false", () => {
    for (const v of [true, 1, "true", " YES ", "on", "paused", "kill", "offline"])
      assert.equal(parseKillSwitchValue(v), true, String(v));
    for (const v of [false, 0, "false", "no", "off", "active", "live"])
      assert.equal(parseKillSwitchValue(v), false, String(v));
    for (const v of [null, undefined, 2, "maybe", "", {}, []])
      assert.equal(parseKillSwitchValue(v), null, String(v));
    assert.equal(normalizeKillSwitch({ paused: false, killSwitch: true }).paused, true);
    assert.equal(normalizeKillSwitch({ paused: false, killSwitch: "junk" }).paused, true);
    assert.equal(normalizeKillSwitch({ paused: false }).paused, false);
    assert.equal(normalizeKillSwitch({}).paused, false);
    assert.equal(normalizeKillSwitch(null).paused, true);
    assert.deepEqual({ ...resolveAdsGate({ enabled: true }) }, {
      allowed: true, enabled: true, paused: false,
      killSwitch: false, reason: null,
    });
    assert.equal(resolveAdsGate({ enabled: "true" }).reason, "ads_disabled");
    assert.equal(resolveAdsGate({ enabled: true, paused: true }).reason, "kill_switch");
  });
  test("paused hides decision copy and both render modes; controller forces gate", () => {
    const decision = adsNext(CTX);
    const hidden = hideAdsDecision(decision, true);
    assert.equal(hidden.ad, null);
    assert.equal(hidden.reason, "kill_switch");
    assert.ok(!JSON.stringify(hidden).includes("busker.dev"));
    assert.ok(!JSON.stringify(hidden).includes(GOOD.headline));
    assert.equal(hideAdsDecision(decision, false), decision);
    assert.equal(renderSlotUnlessPaused(GOOD, { width: 80 }, true), null);
    assert.equal(renderSlotUnlessPaused(GOOD, { width: 80, linkMode: "osc8" }, "yes"),
      null);
    const ks = createKillSwitch({ paused: true, enabled: true });
    assert.equal(ks.decideNext(CTX).ad, null);
    assert.equal(ks.pause({}).ok, false); // actor required
    assert.equal(ks.resume({ actor: "hal", at: "2026-12-23" }).ok, true);
    assert.equal(ks.decideNext(CTX).ad.id, "house-1");
    // Client claim cannot lift the pause through the wrapper.
    ks.pause({ actor: "hal", at: "2026-12-23" });
    assert.equal(ks.decideNext({ ...CTX, killSwitch: false }).reason, "kill_switch");
  });
});

describe("security: impression counting cannot be inflated", () => {
  const event = (patch = {}) => ({
    type: "viewable", impressionId: "imp-a", creativeId: "house-1",
    localDate: "2026-12-23", installDayHash: "bucket-1",
    focusedContinuousMs: 1000, prompt: "SECRET_MARKER", ...patch,
  });
  test("cap: 6th counts, 7th 409, replay at cap 200, served/clicked uncapped", () => {
    // Alternate creatives: per-ad cap 3 (Space165) must not bind
    // before the total cap this test pins.
    const ep = createImpressionEndpoint({ creatives: [GOOD, GOOD2] });
    for (let i = 1; i <= 6; i++) {
      const out = ep.handle(event({ impressionId: `imp-${i}`,
        creativeId: i % 2 ? "house-1" : "house-2" }));
      assert.equal(out.status, 202, `viewable ${i}`);
      assert.equal(out.counters.viewable, i);
      noLeak(out);
    }
    const seventh = ep.handle(event({ impressionId: "imp-7" }));
    assert.equal(seventh.status, 409);
    assert.deepEqual(seventh.errors, ["daily_cap_reached"]);
    assert.equal(seventh.counters.viewable, 6);
    const replay = ep.handle(event({ impressionId: "imp-1" }));
    assert.equal(replay.status, 200);
    assert.equal(replay.duplicate, true);
    assert.equal(ep.handle(event({ type: "clicked", impressionId: "imp-1" }))
      .counters.clicked, 1);
    assert.equal(ep.handle(event({ type: "clicked", impressionId: "imp-1" }))
      .duplicate, true);
    assert.equal(ep.handle(event({ type: "served", impressionId: "imp-9" }))
      .status, 202);
    // A different day bucket has its own cap.
    assert.equal(ep.handle(event({ impressionId: "imp-8", localDate: "2026-12-24" }))
      .status, 202);
  });
  test("999ms refused and does not consume id; token/date edges exact", () => {
    const ep = createImpressionEndpoint({ creatives: [GOOD] });
    assert.equal(ep.handle(event({ focusedContinuousMs: 999 })).status, 422);
    assert.equal(ep.handle(event({ focusedContinuousMs: 1000 })).status, 202);
    assert.equal(ep.handle(event({
      impressionId: "x".repeat(128), type: "served",
    })).status, 202);
    assert.equal(ep.handle(event({
      impressionId: "x".repeat(129), type: "served",
    })).status, 422);
    assert.equal(ep.handle(event({ impressionId: "a;b", type: "served" })).status, 422);
    assert.equal(ep.handle(event({ localDate: "2026-02-30", type: "served" })).status, 422);
    assert.equal(ep.handle(event({ creativeId: "nope", type: "served" })).status, 422);
  });
  test("body cannot enable or lift kill switch", () => {
    const body = { ...event(), enabled: true, killSwitch: false };
    const disabled = handleAdsImpressionRequest({
      body, enabled: false, creatives: [GOOD],
    });
    assert.deepEqual(disabled.body.errors, ["ads_disabled"]);
    const killed = handleAdsImpressionRequest({
      body, enabled: true, killSwitch: true, creatives: [GOOD],
    });
    assert.deepEqual(killed.body.errors, ["kill_switch"]);
    assert.equal(handleAdsImpressionRequest({
      method: "GET", body, enabled: true, creatives: [GOOD],
    }).status, 405);
  });
});

describe("security: ledger money only from settled, reconciled sources", () => {
  const entry = (patch = {}) => ({
    entryId: "e1", month: "2026-12", date: "2026-12-23",
    kind: "cash_received", status: "received", amountMinor: 10000,
    currency: "USD", recordedBy: "hal", recordedAt: "2026-12-23",
    ...patch,
  });
  const reconciled = (extra = []) => createLedger({
    entries: [
      entry(),
      entry({ entryId: "rec", kind: "reconciliation", amountMinor: 0 }),
      ...extra,
    ],
  });
  test("entry validation: house zero, suppressed kinds, never-collect, bounds", () => {
    assert.deepEqual(validateLedgerEntry(entry()), []);
    assert.ok(validateLedgerEntry(entry({ kind: "house_delivery", amountMinor: 1 }))
      .includes("house_delivery_not_zero"));
    assert.ok(validateLedgerEntry(entry({
      kind: "house_delivery", amountMinor: 0, served: 1, viewable: 2,
    })).includes("viewable_exceeds_served"));
    for (const kind of ["direct_revenue", "affiliate_revenue", "sponsor_revenue",
      "network_revenue", "gravity_revenue", "ethicalads_revenue", "carbon_revenue"])
      assert.ok(validateLedgerEntry(entry({ kind }))
        .includes("suppressed_revenue_kind"), kind);
    assert.ok(validateLedgerEntry(entry({ surprise: 1 }))
      .some((r) => r.startsWith("unknown_field:")));
    for (const notes of ["mail me at a@b.example", "see /home/mikey/x",
      "key sk-abc123", "card 4111111111111111"])
      assert.ok(validateLedgerEntry(entry({ notes }))
        .includes("never_collect_field"), notes);
    assert.deepEqual(validateLedgerEntry(entry({ amountMinor: 100_000_000 })), []);
    assert.ok(validateLedgerEntry(entry({ amountMinor: 100_000_001 }))
      .includes("amount_invalid"));
    assert.ok(validateLedgerEntry(entry({ amountMinor: 1.5 })).includes("amount_invalid"));
    assert.ok(validateLedgerEntry(entry({ amountMinor: -1 })).includes("amount_invalid"));
    assert.ok(validateLedgerEntry(entry({ currency: "EUR" })).includes("currency_not_usd"));
    assert.ok(validateLedgerEntry(entry({ date: "2026-11-30" }))
      .includes("date_month_mismatch"));
  });
  test("budget: exact settled arithmetic, every fail-closed gate", () => {
    assert.deepEqual(reconciled().paidInferenceBudget("2026-12"),
      { budgetMinor: 10000, reason: null });
    assert.deepEqual(reconciled().paidInferenceBudget("2026-12",
      { committedMinor: 2500 }), { budgetMinor: 7500, reason: null });
    assert.equal(reconciled().paidInferenceBudget("2026-12",
      { committedMinor: 10000 }).reason, "no_received_funds");
    const pendingOnly = createLedger({ entries: [
      entry({ status: "pending" }),
      entry({ entryId: "rec", kind: "reconciliation", amountMinor: 0 }),
    ] });
    assert.equal(pendingOnly.paidInferenceBudget("2026-12").budgetMinor, 0);
    const unverified = reconciled([
      entry({ entryId: "u1", status: "unverified", amountMinor: 1 })]);
    assert.equal(unverified.paidInferenceBudget("2026-12").reason, "unverified_entries");
    const variance = createLedger({ entries: [
      entry(),
      entry({ entryId: "rec", kind: "reconciliation", amountMinor: 1 }),
    ] });
    assert.equal(variance.paidInferenceBudget("2026-12").reason, "variance_nonzero");
    const unreconciled = createLedger({ entries: [entry()] });
    assert.equal(unreconciled.paidInferenceBudget("2026-12").reason, "not_reconciled");
    // Out-of-pocket is a ceiling, never a budget: $10 in, budget still $0.
    const oop = createLedger({ entries: [
      entry({ kind: "out_of_pocket", amountMinor: 1000 }),
      entry({ entryId: "rec", kind: "reconciliation", amountMinor: 0 }),
    ] });
    assert.equal(oop.monthSummary("2026-12").outOfPocketCapBreached, false);
    assert.equal(oop.paidInferenceBudget("2026-12").budgetMinor, 0);
    const breached = reconciled([
      entry({ entryId: "oop", kind: "out_of_pocket", amountMinor: 1001 })]);
    assert.equal(breached.monthSummary("2026-12").outOfPocketCapBreached, true);
    assert.equal(breached.paidInferenceBudget("2026-12").reason,
      "out_of_pocket_cap_breached");
  });
  test("append-only: duplicates and reversal rules exact", () => {
    const ledger = createLedger({ entries: [entry({ externalRef: "ref-1" })] });
    assert.deepEqual(ledger.append(entry()).reasons, ["duplicate_entry_id"]);
    assert.deepEqual(ledger.append(entry({ entryId: "e2", externalRef: "ref-1" })).reasons,
      ["duplicate_external_ref"]);
    assert.deepEqual(ledger.append(entry({
      entryId: "r1", kind: "reversal", reversesEntryId: "e1", amountMinor: 9999,
    })).reasons, ["reversal_amount_mismatch"]);
    assert.equal(ledger.append(entry({
      entryId: "r1", kind: "reversal", reversesEntryId: "e1",
    })).ok, true);
    assert.equal(ledger.monthSummary("2026-12").cashReceivedNetMinor, 0);
    assert.deepEqual(ledger.append(entry({
      entryId: "r2", kind: "reversal", reversesEntryId: "r1",
    })).reasons, ["cannot_reverse_reversal"]);
    assert.deepEqual(ledger.append(entry({
      entryId: "r3", kind: "reversal", reversesEntryId: "ghost",
    })).reasons, ["reversal_target_missing"]);
  });
  test("public summary: Mikey gate, 15-day delay edge, allowlist keys only", () => {
    const ledger = reconciled([
      entry({ entryId: "note", kind: "house_delivery", amountMinor: 0,
        served: 3, viewable: 2, clicked: 1, counterparty: "SECRET_MARKER" }),
    ]);
    assert.equal(ledger.publicSummary("2026-12", { asOf: "2027-01-15" }).reason,
      "public_fields_mikey_decision_pending");
    const approved = { publicApprovedBy: "mikey", publicApprovedAt: "2027-01-01" };
    assert.equal(ledger.publicSummary("2026-12",
      { ...approved, asOf: "2027-01-14" }).reason, "month_not_closed_or_delay");
    const out = ledger.publicSummary("2026-12", { ...approved, asOf: "2027-01-15" });
    assert.equal(out.ok, true);
    assert.deepEqual(Object.keys(out.summary).sort(), [...PUBLIC_MONTH_FIELDS].sort());
    assert.equal(out.summary.cashReceivedNetUsd, 100);
    assert.equal(out.summary.outOfPocketCapUsd, 10);
    assert.equal(out.summary.varianceUsd, 0);
    noLeak(out);
  });
});

describe("security: sponsor unlock pool arithmetic and decision edges", () => {
  const entry = (patch = {}) => ({
    entryId: "e1", month: "2026-12", date: "2026-12-23",
    kind: "cash_received", status: "received", amountMinor: 10000,
    currency: "USD", recordedBy: "hal", recordedAt: "2026-12-23",
    ...patch,
  });
  const ledgerWith = (extra = []) => createLedger({ entries: [
    entry(),
    entry({ entryId: "rec", kind: "reconciliation", amountMinor: 0 }),
    ...extra,
  ] });
  const decision = {
    approvedBy: "mikey", approvedAt: "2026-12-23", allowanceCapMinor: 4000,
  };
  const evaluate = (ledger, patch = {}) => evaluateSponsorUnlock({
    ledger, month: "2026-12", decision, asOf: "2026-12-23", ...patch,
  });
  test("pool = min(cap, settled - spent - committed - reserve), exact", () => {
    assert.equal(evaluate(ledgerWith()).poolMinor, 4000); // cap binds
    const spent = ledgerWith([
      entry({ entryId: "cost", kind: "inference_cost", amountMinor: 7000 })]);
    assert.equal(evaluate(spent).poolMinor, 3000); // available binds
    assert.equal(evaluate(spent, { committedMinor: 3000 }).reason, "pool_exhausted");
    assert.equal(evaluate(spent, { committedMinor: 2999 }).poolMinor, 1);
    const reserved = ledgerWith([
      entry({ entryId: "res", kind: "reserve_held", amountMinor: 9000 }),
      entry({ entryId: "rel", kind: "reserve_released", amountMinor: 3000 }),
    ]);
    assert.equal(evaluate(reserved).poolMinor, 4000);
    assert.equal(evaluate(reserved).reserveHeldNetMinor, 6000);
  });
  test("non-settled money and out-of-pocket never unlock; credits received do", () => {
    for (const status of ["pending", "forecast", "void"]) {
      const ledger = createLedger({ entries: [
        entry({ status }),
        entry({ entryId: "rec", kind: "reconciliation", amountMinor: 0 }),
      ] });
      const out = evaluate(ledger);
      assert.equal(out.unlocked, false, status);
      assert.equal(out.poolMinor, 0, status);
    }
    const credits = createLedger({ entries: [
      entry({ kind: "credit_granted", amountMinor: 5000 }),
      entry({ entryId: "exp", kind: "credit_expired", amountMinor: 2000 }),
      entry({ entryId: "rec", kind: "reconciliation", amountMinor: 0 }),
    ] });
    assert.equal(evaluate(credits).poolMinor, 3000);
    assert.equal(evaluate(credits).creditsNetMinor, 3000);
    const oop = createLedger({ entries: [
      entry({ kind: "out_of_pocket", amountMinor: 1000 }),
      entry({ entryId: "rec", kind: "reconciliation", amountMinor: 0 }),
    ] });
    assert.equal(evaluate(oop).reason, "no_settled_funds");
    const clawed = ledgerWith([
      entry({ entryId: "claw", kind: "fee_refund_clawback", amountMinor: 10000 })]);
    assert.equal(evaluate(clawed).poolMinor, 0);
  });
  test("decision record edges: future, expiry equality, cap 0, unknown field", () => {
    assert.equal(validateUnlockDecision(decision, "2026-12-23"), null);
    assert.equal(validateUnlockDecision(decision, "2026-12-22"),
      "decision_not_yet_effective");
    assert.equal(validateUnlockDecision(
      { ...decision, validUntil: "2026-12-23" }, "2026-12-23"), null);
    assert.equal(validateUnlockDecision(
      { ...decision, validUntil: "2026-12-23" }, "2026-12-24"),
      "decision_expired");
    assert.equal(validateUnlockDecision(
      { ...decision, allowanceCapMinor: 0 }, "2026-12-23"),
      "allowance_formula_undecided");
    assert.equal(validateUnlockDecision(
      { ...decision, allowanceCapMinor: 1.5 }, "2026-12-23"),
      "allowance_formula_undecided");
    assert.equal(validateUnlockDecision(
      { ...decision, pricing: "cpm" }, "2026-12-23"), "unknown_field:pricing");
    assert.equal(validateUnlockDecision(null, "2026-12-23"),
      "sponsor_unlock_decision_pending");
    assert.equal(evaluate(ledgerWith(), { decision: null }).poolMinor, 0);
  });
});

describe("mutation: waterfall pacing and tier order", () => {
  test("pacing formula exact: ceil(remaining/days x 1.2), capped, invalid null", () => {
    assert.equal(pacingAllowance({ remaining: 10, daysRemaining: 10 }), 2);
    assert.equal(pacingAllowance({ remaining: 5, daysRemaining: 10 }), 1);
    assert.equal(pacingAllowance({ remaining: 100, daysRemaining: 10 }), 6);
    assert.equal(pacingAllowance({ remaining: 3, daysRemaining: 1 }), 3);
    assert.equal(pacingAllowance({ remaining: 0, daysRemaining: 5 }), 0);
    assert.equal(pacingAllowance({ remaining: 10, daysRemaining: 0 }), null);
    assert.equal(pacingAllowance({ remaining: -1, daysRemaining: 5 }), null);
    assert.equal(pacingAllowance({ remaining: 10.5, daysRemaining: 5 }), null);
    assert.equal(pacingAllowance({ remaining: 10, daysRemaining: 5, hardCap: 0 }), 0);
  });
  test("tiers suppressed in order; paid never suppresses house; pacing gate edge", () => {
    const out = decideWaterfall({ ...CTX, paidCandidates: [{ id: "d1" }] });
    assert.equal(out.tier, "house");
    assert.deepEqual(out.tiers.map((t) => [t.tier, t.status]), [
      ["direct", "suppressed"], ["gravity", "suppressed"],
      ["ethicalads", "suppressed"], ["carbon", "suppressed"],
      ["house", "selected"],
    ]);
    assert.equal(out.decisionBudgetMs, 300);
    const pacing = { remaining: 10, daysRemaining: 10 }; // allowance 2
    assert.equal(decideWaterfall({
      ...CTX, pacing, viewableTodayHouseTotal: 1,
    }).tier, "house");
    const blocked = decideWaterfall({
      ...CTX, pacing, viewableTodayHouseTotal: 2,
    });
    assert.equal(blocked.ad, null);
    assert.equal(blocked.reason, "pacing_limit_reached");
    assert.equal(decideWaterfall({
      ...CTX, pacing: { remaining: -1, daysRemaining: 1 },
    }).reason, "pacing_invalid");
    assert.equal(pickEvenIndex([GOOD, GOOD2],
      { shownCounts: { "house-1": 5, "house-2": 5 }, index: 1 }), 1);
    assert.equal(pickEvenIndex([GOOD, GOOD2],
      { shownCounts: { "house-1": 5, "house-2": 4 }, index: 0 }), 1);
    assert.equal(pickEvenIndex([GOOD, GOOD2],
      { shownCounts: { "house-1": -1 } }), null);
  });
});

describe("security: usage transparency and /ad stored-only", () => {
  test("usage gate order, remaining edges, revenue always exactly zero", () => {
    const report = (patch = {}) => adsUsage({
      enabled: true, plan: "free", turnCount: 9,
      counters: { served: 10, viewable: 5, clicked: 2 },
      creatives: [GOOD], revenue: 99999, credit: 99999, ...patch,
    });
    assert.equal(report().state, "serving");
    assert.equal(report().cap.remaining, 1);
    assert.equal(report().revenue.amount, 0);
    assert.equal(report().revenue.credit, 0);
    assert.equal(report({ killSwitch: true, enabled: false }).reason, "kill_switch");
    assert.equal(report({ enabled: "true" }).reason, "ads_disabled");
    assert.equal(report({ plan: "plus" }).reason, "plan_not_free_or_guest");
    assert.equal(report({ plan: "unknown" }).reason, "plan_not_free_or_guest");
    assert.equal(report({ turnCount: 3 }).reason, "first_turns_suppressed");
    assert.equal(report({ turnCount: 4 }).state, "serving");
    const capped = report({ counters: { served: 9, viewable: 6, clicked: 0 } });
    assert.equal(capped.reason, "daily_cap_reached");
    assert.equal(capped.cap.remaining, 0);
    const over = report({ counters: { served: 9, viewable: 99, clicked: 0 } });
    assert.equal(over.cap.remaining, 0); // never negative
    const corrupt = report({ counters: { viewable: -1 } });
    assert.equal(corrupt.countersValid, false);
    assert.deepEqual(corrupt.today, { served: 0, viewable: 0, clicked: 0 });
    const placeholder = report({ creatives: PLACEHOLDER_HOUSE_CREATIVES });
    assert.equal(placeholder.state, "placeholder");
    assert.equal(placeholder.creatives.servable, 0);
    assert.ok(!JSON.stringify(placeholder).includes(".example"));
    const stamped = report({
      creatives: PLACEHOLDER_HOUSE_CREATIVES.map((p) => ({
        ...p, status: "approved", approvedBy: "x", approvedAt: "2026-12-23",
      })),
    });
    assert.equal(stamped.creatives.servable, 0);
    const viaHttp = handleAdsUsageRequest({
      query: { enabled: "true", revenue: "999" }, enabled: false,
    });
    assert.equal(viaHttp.body.reason, "ads_disabled");
    assert.equal(viaHttp.body.revenue.amount, 0);
  });
  test("/ad exact command, stored destination only, one open, expiry edge", () => {
    assert.deepEqual(parseAdCommand("/ad"), { matched: true });
    assert.deepEqual(parseAdCommand("  /ad  "), { matched: true });
    assert.equal(parseAdCommand("/ad https://evil.example").error,
      "/ad takes no arguments");
    assert.deepEqual(parseAdCommand("/ads"), { matched: false });
    assert.deepEqual(parseAdCommand("/AD"), { matched: false });
    const opened = [];
    const command = createAdCommand({ open: (url) => opened.push(url) });
    assert.equal(command.invoke("/ad").opened, false);
    command.remember(PLACEHOLDER_HOUSE_CREATIVES[0]);
    assert.equal(command.invoke("/ad").opened, false);
    command.remember({ ...GOOD, expiresAt: 2000 });
    assert.equal(command.invoke("/ad", { now: 1999 }).opened, true);
    assert.deepEqual(opened, ["https://busker.dev/x"]);
    assert.equal(command.invoke("/ad", { now: 1999 }).duplicate, true);
    assert.equal(opened.length, 1);
    command.remember({ ...GOOD, impressionId: "imp-9", expiresAt: 2000 });
    const expired = command.invoke("/ad", { now: 2000 });
    assert.equal(expired.opened, false);
    assert.deepEqual(expired.reasons, ["stored_creative_expired"]);
    assert.equal(opened.length, 1);
  });
  test("prototype pollution attempts leave Object.prototype clean", () => {
    const attacks = [
      () => sanitizeCoarseTags(JSON.parse('{"__proto__":{"polluted":1}}')),
      () => guardConfig(JSON.parse('{"__proto__":{"polluted":1}}')),
      () => adsNext({ ...CTX, tags: JSON.parse('{"__proto__":{"polluted":1}}') }),
      () => validateLedgerEntry(JSON.parse('{"__proto__":{"polluted":1}}')),
      () => classifyCreative(JSON.parse('{"__proto__":{"polluted":1}}')),
    ];
    for (const attack of attacks) attack();
    assert.equal({}.polluted, undefined);
    assert.equal(Object.prototype.polluted, undefined);
  });
});
