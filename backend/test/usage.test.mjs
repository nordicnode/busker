// /usage ads transparency: zero revenue, placeholder servable 0,
// counters separate, paused reported, privacy allowlist.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ADS_USAGE_PATH, HOUSE_REVENUE, adsUsage, formatAdsUsage,
  handleAdsUsageRequest, createAdsUsageHandler, summarizeCreatives,
} from "../src/ads/usage.mjs";
import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/ads/house.mjs";

const approved = {
  id: "waitlist", type: "house", advertiser: "Busker",
  headline: "Join the Busker waitlist",
  destinationUrl: "https://busker.dev/waitlist",
  displayDomain: "busker.dev", status: "approved",
  approvedBy: "mikey", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
};
const live = {
  enabled: true, plan: "free", turnCount: 10, localDate: "2026-12-23",
  counters: { served: 3, viewable: 2, clicked: 1 },
};

describe("placeholder launch", () => {
  test("serves nothing, servable 0, revenue exactly zero", () => {
    const r = adsUsage(live);
    assert.equal(r.state, "placeholder");
    assert.equal(r.reason, "no_approved_creative");
    assert.equal(r.creatives.house, 4);
    assert.equal(r.creatives.servable, 0);
    assert.deepEqual(r.revenue, { amount: 0, currency: "USD",
      source: "house_ads", billable: false, credit: 0 });
    assert.ok(Object.isFrozen(HOUSE_REVENUE));
    const text = JSON.stringify(r);
    assert.ok(!text.includes("busker.example"), "no destination leak");
    assert.ok(!text.includes("destinationUrl"));
  });

  test("hand-stamped approved placeholder still servable:false", () => {
    const stamped = PLACEHOLDER_HOUSE_CREATIVES.map((c) => ({
      ...c, status: "approved", approvedBy: "mikey",
      approvedAt: "2026-12-23T00:00:00Z",
    }));
    const s = summarizeCreatives(stamped);
    assert.equal(s.servable, 0);
    assert.ok(s.creatives.every((c) => !c.servable));
  });

  test("disabled by default; paused reported, not hidden", () => {
    assert.equal(adsUsage().state, "disabled");
    const r = adsUsage({ ...live, killSwitch: true });
    assert.equal(r.state, "paused");
    assert.equal(r.reason, "kill_switch");
    assert.equal(r.revenue.amount, 0);
    assert.deepEqual(r.today, { served: 3, viewable: 2, clicked: 1 });
  });
});

describe("counters and cap", () => {
  test("separate counters, remaining exact, 6th/7th boundary", () => {
    const r = adsUsage(live);
    assert.deepEqual(r.today, { served: 3, viewable: 2, clicked: 1 });
    assert.equal(r.cap.houseViewablePerDay, 6);
    assert.equal(r.cap.remaining, 4);
    assert.equal(r.cap.reached, false);
    const at5 = adsUsage({ ...live, creatives: [approved],
      counters: { served: 9, viewable: 5, clicked: 0 } });
    assert.equal(at5.state, "serving");
    assert.equal(at5.cap.remaining, 1);
    const at6 = adsUsage({ ...live, creatives: [approved],
      counters: { served: 9, viewable: 6, clicked: 0 } });
    assert.equal(at6.state, "capped");
    assert.equal(at6.cap.remaining, 0);
    const over = adsUsage({ ...live,
      counters: { served: 9, viewable: 99, clicked: 0 } });
    assert.equal(over.cap.remaining, 0, "never negative");
    assert.equal(over.cap.reached, true);
  });

  test("missing/corrupt counters fail closed to zero + flag", () => {
    for (const counters of [null, undefined, "x", [],
        { served: -1 }, { viewable: 1.5 }, { clicked: "2" },
        { served: 2_000_000 }]) {
      const r = adsUsage({ ...live, counters });
      assert.equal(r.countersValid, false, JSON.stringify(counters));
      assert.deepEqual(r.today, { served: 0, viewable: 0, clicked: 0 });
      assert.equal(r.revenue.amount, 0);
    }
  });

  test("eligibility states: Plus/BYOK none, first 3 turns none", () => {
    for (const plan of ["plus", "byok"])
      assert.equal(adsUsage({ ...live, plan, creatives: [approved] }).reason,
        "plan_not_free_or_guest");
    for (const turnCount of [1, 2, 3])
      assert.equal(adsUsage({ ...live, turnCount, creatives: [approved] })
        .reason, "first_turns_suppressed");
    assert.equal(adsUsage({ ...live, turnCount: 4, creatives: [approved] })
      .state, "serving");
    assert.equal(adsUsage({ ...live, plan: "guest", creatives: [approved] })
      .state, "serving");
  });
});

describe("suppression and privacy", () => {
  test("direct/affiliate counted suppressed, never echoed", () => {
    const r = adsUsage({ ...live, creatives: [approved,
      { id: "d1", type: "direct", headline: "Buy stuff",
        destinationUrl: "https://ads.example.net/x?tag=aff-1",
        cpm: 12 },
      { id: "a1", type: "affiliate",
        destinationUrl: "https://shop.example.org/?ref=busker" },
    ] });
    assert.equal(r.creatives.suppressed, 2);
    assert.equal(r.creatives.servable, 1);
    assert.equal(r.revenue.amount, 0);
    const text = JSON.stringify(r);
    for (const leak of ["ads.example.net", "shop.example.org", "aff-1",
        "Buy stuff", "cpm"])
      assert.ok(!text.includes(leak), leak);
  });

  test("sensitive fields never read; revenue cannot be injected", () => {
    const hostile = { ...live, revenueUsd: 500, revenue: { amount: 500 } };
    for (const key of ["prompt", "code", "path", "repo", "remote",
        "installDayHash", "userId", "email", "ip"])
      Object.defineProperty(hostile, key, {
        enumerable: true,
        get() { throw new Error(`read ${key}`); },
      });
    const r = adsUsage(hostile);
    assert.equal(r.revenue.amount, 0);
    assert.equal(r.revenue.credit, 0);
  });

  test("invalid date/plan/turns dropped, not echoed", () => {
    const r = adsUsage({ ...live, localDate: "2026-02-30",
      plan: "free;drop", turnCount: -1 });
    assert.equal(r.localDate, null);
    assert.equal(r.plan, null);
    assert.equal(r.turnCount, null);
    assert.equal(adsUsage(live).localDate, "2026-12-23");
  });
});

describe("HTTP adapter and text", () => {
  test("GET 200 no-store; query cannot enable/lift/inject", () => {
    const res = handleAdsUsageRequest({
      method: "GET",
      query: { enabled: "true", killSwitch: "false", revenue: "999",
        viewable: "0", plan: "free" },
      enabled: false, killSwitch: true, plan: "plus", turnCount: 10,
      counters: { served: 1, viewable: 1, clicked: 0 },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.body.state, "paused");
    assert.equal(res.body.plan, "plus");
    assert.equal(res.body.today.viewable, 1);
    assert.equal(res.body.revenue.amount, 0);
    assert.equal(ADS_USAGE_PATH, "/v1/ads/usage");
  });

  test("non-GET 405; handler deps authoritative for gates", () => {
    assert.equal(handleAdsUsageRequest({ method: "POST" }).status, 405);
    const handler = createAdsUsageHandler({
      enabled: true, killSwitch: true, creatives: [approved] });
    const res = handler({ method: "GET", enabled: true,
      killSwitch: false, plan: "free", turnCount: 10,
      counters: { served: 0, viewable: 0, clicked: 0 } });
    assert.equal(res.body.state, "paused");
  });

  test("text states explicit $0.00, counters, cap; no destination", () => {
    const text = formatAdsUsage(adsUsage(live));
    assert.match(text, /\[Ad\] House ads/);
    assert.match(text, /served 3, viewable 2, clicked 1/);
    assert.match(text, /2\/6 viewable today, 4 remaining/);
    assert.match(text, /0 servable of 4 house/);
    assert.match(text, /Revenue from ads: \$0\.00/);
    assert.ok(!text.includes("busker.example"));
    assert.match(formatAdsUsage(adsUsage()), /Counters: unavailable/);
  });

  test("no network/storage/env/clock in source", () => {
    const src = readFileSync(new URL("../src/ads/usage.mjs",
      import.meta.url), "utf8");
    for (const banned of ["fetch(", "node:http", "node:net", "node:dns",
        "child_process", "process.env", "Date.now"])
      assert.ok(!src.includes(banned), banned);
  });
});
