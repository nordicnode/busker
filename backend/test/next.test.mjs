// GET /v1/ads/next backend handler: house-only, placeholder serves
// nothing, cap 6, coarse tags only, fail-closed everywhere.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/ads/house.mjs";
import {
  ADS_NEXT_PATH,
  adsNext,
  createAdsNextHandler,
  handleAdsNextRequest,
  sanitizeCoarseTags,
} from "../src/ads/next.mjs";
import { resolveAdOpen } from "../src/ads/ad-command.mjs";
import { createMemoryRotationStore } from "../src/ads/rotation-store.mjs";

// Test-only approved creative (.example + test approver): proves the
// serving path in tests, never a shipped/production creative.
const approved = (id = "plus") => ({
  id,
  type: "house",
  headline: "Join the Busker Plus waitlist for early access",
  displayDomain: "busker.example",
  destinationUrl: `https://busker.example/${id}`,
  advertiser: "Busker",
  status: "approved",
  approvedBy: "test-approver",
  approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
});
const base = {
  enabled: true,
  plan: "guest",
  turnCount: 4,
  viewableTodayHouseTotal: 0,
};

describe("placeholder launch state", () => {
  test("path is GET /v1/ads/next; placeholders serve nothing", () => {
    assert.equal(ADS_NEXT_PATH, "/v1/ads/next");
    const d = adsNext({ ...base });
    assert.equal(d.ad, null);
    assert.equal(d.reason, "no_approved_creative");
    assert.equal(d.rejected.length, 4);
    for (const r of d.rejected) assert.deepEqual(r.errors, ["not_approved"]);
    assert.ok(!JSON.stringify(d).includes("destinationUrl"));
    assert.ok(!JSON.stringify(d).includes("busker.example"));
  });

  test("disabled by default and kill switch override, even if approved", () => {
    const creatives = [approved()];
    assert.equal(adsNext({ ...base, enabled: undefined, creatives }).reason, "ads_disabled");
    assert.equal(adsNext({ ...base, enabled: "true", creatives }).reason, "ads_disabled");
    assert.equal(
      adsNext({ ...base, killSwitch: true, creatives }).reason,
      "kill_switch",
    );
  });

  test("placeholder also never opens via /ad resolution", () => {
    for (const c of PLACEHOLDER_HOUSE_CREATIVES) {
      const r = resolveAdOpen(c);
      assert.equal(r.ok, false);
      assert.equal(r.destinationUrl, null);
      assert.ok(r.reasons.includes("not_approved"));
    }
  });
});

describe("eligibility and cap 6", () => {
  const creatives = [approved()];
  test("approved house serves with [Ad] label as separate field", () => {
    const d = adsNext({ ...base, creatives });
    assert.equal(d.reason, null);
    assert.deepEqual(d.ad, {
      type: "house",
      label: "[Ad]",
      id: "plus",
      advertiser: "Busker",
      headline: "Join the Busker Plus waitlist for early access",
      displayDomain: "busker.example",
      destinationUrl: "https://busker.example/plus",
      impressionId: null,
      expiresAt: null,
    });
    assert.equal(d.cap.houseViewablePerDay, 6);
  });

  test("Free/Guest only; Plus/BYOK/unknown never", () => {
    for (const plan of ["free", "guest", "Free", " GUEST "])
      assert.ok(adsNext({ ...base, plan, creatives }).ad, plan);
    for (const plan of ["plus", "byok", "", null, undefined]) {
      const d = adsNext({ ...base, plan, creatives });
      assert.equal(d.ad, null);
      assert.ok(d.reasons.includes("plan_not_free_or_guest"), String(plan));
    }
  });

  test("first 3 turns suppressed, turn 4 first eligible", () => {
    for (const turnCount of [0, 1, 2, 3])
      assert.equal(adsNext({ ...base, turnCount, creatives }).ad, null);
    assert.ok(adsNext({ ...base, turnCount: 4, creatives }).ad);
  });

  test("cap: total 5 serves (6th), total 6 blocked (7th)", () => {
    assert.ok(
      adsNext({ ...base, viewableTodayHouseTotal: 5, creatives }).ad,
    );
    const d = adsNext({ ...base, viewableTodayHouseTotal: 6, creatives });
    assert.equal(d.ad, null);
    assert.ok(d.reasons.includes("daily_cap_reached"));
    assert.equal(
      adsNext({ ...base, viewableTodayHouseTotal: 99, creatives }).ad,
      null,
    );
  });

  test("invalid counters/width/index/creatives fail closed", () => {
    const cases = [
      [{ turnCount: NaN }, "invalid_turn_count"],
      [{ turnCount: 3.5 }, "invalid_turn_count"],
      [{ turnCount: "4" }, "invalid_turn_count"],
      [{ viewableTodayHouseTotal: -1 }, "invalid_viewable_counter"],
      [{ viewableTodayHouseTotal: 1.5 }, "invalid_viewable_counter"],
      [{ viewableTodayHouseTotal: "0" }, "invalid_viewable_counter"],
      [{ width: "80" }, "invalid_width"],
      [{ index: 0.5 }, "invalid_index"],
      [{ creatives: "plus" }, "invalid_creatives"],
    ];
    for (const [patch, reason] of cases) {
      const d = adsNext({ ...base, creatives, ...patch });
      assert.equal(d.ad, null, reason);
      assert.equal(d.reason, reason);
    }
  });

  test("width 31 hides, 32 shows; paid precedence suppresses house", () => {
    assert.equal(adsNext({ ...base, width: 31, creatives }).ad, null);
    assert.ok(adsNext({ ...base, width: 32, creatives }).ad);
    const d = adsNext({ ...base, hasEligiblePaid: true, creatives });
    assert.equal(d.ad, null);
    assert.ok(d.reasons.includes("paid_creative_takes_precedence"));
  });

  test("corrupt rotation store fails closed at cap; restored 5 serves", () => {
    const ids = ["waitlist", "github", "plus", "sponsor"];
    const corrupt = createMemoryRotationStore("{not json").load({
      creativeIds: ids,
      now: 0,
      localDate: "2026-12-23",
    });
    assert.equal(corrupt.status, "corrupt_fail_closed");
    assert.equal(corrupt.viewableTodayHouseTotal, 6);
    assert.equal(
      adsNext({
        ...base,
        viewableTodayHouseTotal: corrupt.viewableTodayHouseTotal,
        creatives,
      }).ad,
      null,
    );
    const store = createMemoryRotationStore();
    const fresh = store.load({ creativeIds: ids, now: 0, localDate: "2026-12-23" });
    store.save({
      state: fresh.state,
      localDate: "2026-12-23",
      viewableTodayHouseTotal: 5,
    });
    const restored = store.load({
      creativeIds: ids,
      now: 10,
      localDate: "2026-12-23",
    });
    assert.equal(restored.viewableTodayHouseTotal, 5);
    assert.ok(
      adsNext({
        ...base,
        viewableTodayHouseTotal: restored.viewableTodayHouseTotal,
        creatives,
      }).ad,
    );
  });
});

describe("house-only and selection", () => {
  test("direct/paid/network creatives rejected, never serve", () => {
    for (const type of ["direct", "paid", "network", "affiliate", "sponsor"]) {
      const d = adsNext({ ...base, creatives: [{ ...approved(), type }] });
      assert.equal(d.ad, null, type);
      assert.deepEqual(d.rejected[0].errors, ["not_house_creative"]);
    }
    // Untyped defaults to house (existing creative shape).
    const { type, ...untyped } = approved();
    assert.ok(adsNext({ ...base, creatives: [untyped] }).ad);
  });

  test("unapproved/http/domain-mismatch approved-shaped never serve", () => {
    const variants = [
      { ...approved(), status: "pending" },
      { ...approved(), approvedBy: null },
      { ...approved(), destinationUrl: "http://busker.example/plus" },
      { ...approved(), destinationUrl: "https://evil.example/plus" },
      { ...approved(), headline: "x".repeat(81) },
    ];
    for (const c of variants)
      assert.equal(adsNext({ ...base, creatives: [c] }).ad, null);
  });

  test("index/after pick among approved only", () => {
    const creatives = [approved("a"), { ...approved("b"), status: "pending" }, approved("c")];
    assert.equal(adsNext({ ...base, creatives, index: 0 }).ad.id, "a");
    assert.equal(adsNext({ ...base, creatives, index: 1 }).ad.id, "c");
    assert.equal(adsNext({ ...base, creatives, index: -1 }).ad.id, "c");
    assert.equal(adsNext({ ...base, creatives, after: "a" }).ad.id, "c");
    assert.equal(adsNext({ ...base, creatives, after: "c" }).ad.id, "a");
  });

  test("impression id factory: valid carried, invalid fails closed", () => {
    const creatives = [approved()];
    assert.equal(
      adsNext({ ...base, creatives, impressionIdFactory: () => "imp-1" }).ad
        .impressionId,
      "imp-1",
    );
    for (const bad of ["", "a;b", "a\nb", 42, null]) {
      const d = adsNext({ ...base, creatives, impressionIdFactory: () => bad });
      assert.equal(d.ad, null);
      assert.equal(d.reason, "impression_id_invalid");
    }
  });
});

describe("coarse tags only, outside model", () => {
  test("sanitizer keeps lang/engine/task/country tokens only", () => {
    assert.deepEqual(
      sanitizeCoarseTags({
        lang: "EN-us",
        engine: "Node_20",
        task: "code-review",
        country: "us",
        prompt: "secret prompt text",
        code: "const x = 1",
        path: "/home/user/repo",
        repo: "org/repo",
        remote: "git@example.com:org/repo",
        userId: "u-123",
      }),
      { lang: "en-us", engine: "node_20", task: "code-review", country: "US" },
    );
  });

  test("non-token tag values dropped, never echoed in decision", () => {
    const d = adsNext({
      ...base,
      creatives: [approved()],
      tags: {
        lang: "en us; DROP",
        task: "../../etc/passwd",
        country: "USA",
        prompt: "do not echo me",
      },
    });
    assert.deepEqual(d.tags, {});
    assert.ok(!JSON.stringify(d).includes("do not echo me"));
    assert.ok(!JSON.stringify(d).includes("passwd"));
  });
});

describe("HTTP-shaped adapter", () => {
  test("GET 200 no-store; non-GET 405 with allow", () => {
    const ok = handleAdsNextRequest({ method: "GET", ...base, creatives: [approved()] });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers["cache-control"], "no-store");
    assert.equal(ok.body.ad.id, "plus");
    for (const method of ["POST", "PUT", "DELETE"]) {
      const r = handleAdsNextRequest({ method, ...base });
      assert.equal(r.status, 405);
      assert.equal(r.headers.allow, "GET");
      assert.equal(r.body.ad, null);
      assert.equal(r.body.reason, "method_not_allowed");
    }
  });

  test("query fills gaps, parses ints/tags, drops prompt/code/path", () => {
    const r = handleAdsNextRequest({
      method: "GET",
      enabled: true,
      creatives: [approved()],
      query: {
        plan: "free",
        turn_count: "4",
        viewable_today_house_total: "0",
        width: "80",
        lang: "en",
        country: "gb",
        prompt: "secret",
        code: "secret",
        path: "/secret",
      },
    });
    assert.equal(r.body.ad.id, "plus");
    assert.deepEqual(r.body.tags, { lang: "en", country: "GB" });
    assert.ok(!JSON.stringify(r.body).includes("secret"));
  });

  test("query cannot enable, inject creatives, or override server context", () => {
    const disabled = handleAdsNextRequest({
      method: "GET",
      query: { enabled: "true", plan: "free", turnCount: "9", viewableTodayHouseTotal: "0" },
    });
    assert.equal(disabled.body.reason, "ads_disabled");

    const serverWins = handleAdsNextRequest({
      method: "GET",
      ...base,
      plan: "plus",
      viewableTodayHouseTotal: 6,
      creatives: [approved()],
      query: { plan: "free", viewableTodayHouseTotal: "0", killSwitch: "false" },
    });
    assert.equal(serverWins.body.ad, null);
    assert.ok(serverWins.body.reasons.includes("plan_not_free_or_guest"));
    assert.ok(serverWins.body.reasons.includes("daily_cap_reached"));
  });

  test("bad query ints fail closed, not 500", () => {
    const r = handleAdsNextRequest({
      method: "GET",
      enabled: true,
      creatives: [approved()],
      query: { plan: "free", turnCount: "four", viewableTodayHouseTotal: "0" },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.ad, null);
    assert.equal(r.body.reason, "invalid_turn_count");
  });

  test("createAdsNextHandler: object and function deps", () => {
    const handler = createAdsNextHandler({ ...base, creatives: [approved()] });
    assert.equal(handler({ method: "GET" }).body.ad.id, "plus");
    const dynamic = createAdsNextHandler((req) => ({
      ...base,
      plan: req.sessionPlan,
      creatives: [approved()],
    }));
    assert.equal(dynamic({ method: "GET", sessionPlan: "plus" }).body.ad, null);
    assert.ok(dynamic({ method: "GET", sessionPlan: "free" }).body.ad);
  });
});

describe("no network surface", () => {
  test("backend ads sources import no http/net/dns/child_process, no fetch", () => {
    const dir = new URL("../src/ads/", import.meta.url);
    for (const name of readdirSync(dir)) {
      const src = readFileSync(new URL(name, dir), "utf8");
      assert.ok(!/node:(http|https|net|dns|child_process)/.test(src), name);
      assert.ok(!/\bfetch\s*\(/.test(src), name);
      assert.ok(!/XMLHttpRequest|WebSocket/.test(src), name);
    }
  });
});
