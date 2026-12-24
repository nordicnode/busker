// /usage ads transparency: exact parse, zero revenue always,
// placeholder creatives never servable, allowlist report (no
// destination/headline/prompt/path leak), counters/cap exact.
// Adapted on landing (HAL): placeholders imported from usage.mjs
// (mirror of backend house.mjs) instead of missing ads.mjs;
// everything else verbatim from the Space package.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PLACEHOLDER_HOUSE_CREATIVES,
  USAGE_ADS_COMMAND, USAGE_COMMAND, USAGE_HELP,
  buildAdsUsageReport, createUsageCommand, formatAdsUsageReport,
  isUsageCommand, parseUsageCommand, runUsage, summarizeCreative,
} from "../src/busker/usage.mjs";
import { createKillSwitch } from "../src/busker/kill-switch.mjs";

const approved = {
  id: "waitlist-real", headline: "Join the Busker waitlist",
  displayDomain: "busker.dev",
  destinationUrl: "https://busker.dev/waitlist",
  advertiser: "Busker", status: "approved",
  approvedBy: "mikey", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
};

describe("parse", () => {
  test("exact /usage and /usage ads only", () => {
    assert.equal(USAGE_COMMAND, "/usage");
    assert.equal(USAGE_ADS_COMMAND, "/usage ads");
    for (const ok of ["/usage", " /usage ", "/usage ads", "/usage  ads"])
      assert.deepEqual(parseUsageCommand(ok),
        { matched: true, section: "ads" }, ok);
    for (const help of ["/usage --help", "/usage -h", "/usage ads --help"])
      assert.equal(parseUsageCommand(help).help, true, help);
    for (const no of ["/usage foo", "/usageads", "/ad", "usage", "",
                      "/usage ads extra", null, 42, undefined])
      assert.equal(isUsageCommand(no), false, String(no));
  });
});

describe("zero revenue placeholder", () => {
  test("default report: placeholders, servable 0, revenue $0", () => {
    const r = buildAdsUsageReport();
    assert.equal(r.houseOnly, true);
    assert.equal(r.directAffiliateNetwork, "suppressed");
    assert.deepEqual(r.revenue, {
      amount: 0, currency: "USD", credit: 0,
      source: "house_only_placeholder",
    });
    assert.equal(r.creatives.length, 4);
    assert.equal(r.servableCreatives, 0);
    assert.ok(r.creatives.every(
      (c) => c.placeholder && !c.servable && c.status === "pending"));
    assert.deepEqual(r.counters, { served: 0, viewable: 0, clicked: 0 });
    assert.deepEqual(r.cap, {
      viewablePerDayTotalHouse: 6, viewableToday: 0, remainingToday: 6,
    });
    assert.equal(r.paused, false);
  });

  test("revenue-shaped input is ignored, never echoed", () => {
    const r = buildAdsUsageReport({
      revenue: 999, revenueUsd: 12.5, credit: 50, cpm: 3,
      earnings: { amount: 7 }, payout: "x",
    });
    assert.equal(r.revenue.amount, 0);
    assert.equal(r.revenue.credit, 0);
    const text = formatAdsUsageReport(r) + JSON.stringify(r);
    for (const leak of ["999", "12.5", "cpm", "payout", "earnings"])
      assert.ok(!text.includes(leak), leak);
    assert.ok(formatAdsUsageReport(r).includes("Revenue: $0"));
  });

  test("placeholder stamped approved still not servable", () => {
    const stamped = {
      ...PLACEHOLDER_HOUSE_CREATIVES[0], status: "approved",
      approvedBy: "mikey", approvedAt: "2026-12-23T00:00:00Z",
    };
    const s = summarizeCreative(stamped);
    assert.equal(s.placeholder, true);
    assert.equal(s.servable, false);
    assert.equal(buildAdsUsageReport({ creatives: [stamped] })
      .servableCreatives, 0);
    // A real approved house creative does report servable.
    assert.equal(summarizeCreative(approved).servable, true);
  });
});

describe("counters, cap, eligibility, pause", () => {
  test("counters separate; remaining from cap counter", () => {
    const r = buildAdsUsageReport({
      plan: "free", turnCount: 9, localDate: "2026-12-23",
      counters: { served: 5, viewable: 4, clicked: 1 },
      viewableTodayHouseTotal: 4,
    });
    assert.deepEqual(r.counters, { served: 5, viewable: 4, clicked: 1 });
    assert.equal(r.cap.remainingToday, 2);
    assert.equal(r.eligible, true);
    const text = formatAdsUsageReport(r);
    assert.ok(text.includes(
      "Today (2026-12-23): served 5, viewable 4, clicked 1"));
    assert.ok(text.includes("Cap: 4/6 viewable today, 2 remaining"));
  });

  test("cap reached / over-cap clamps; invalid counters zero", () => {
    const full = buildAdsUsageReport({
      plan: "guest", turnCount: 9, viewableTodayHouseTotal: 99,
      counters: { served: -1, viewable: 2.5, clicked: "3" },
    });
    assert.deepEqual(full.counters, { served: 0, viewable: 0, clicked: 0 });
    assert.equal(full.cap.viewableToday, 6);
    assert.equal(full.cap.remainingToday, 0);
    assert.equal(full.eligible, false);
    assert.ok(full.eligibilityReasons.includes("daily_cap_reached"));
  });

  test("Plus/BYOK and first 3 turns report not eligible", () => {
    for (const state of [
      { plan: "plus", turnCount: 9 },
      { plan: "byok", turnCount: 9 },
      { plan: "free", turnCount: 3 },
    ]) {
      const r = buildAdsUsageReport(state);
      assert.equal(r.eligible, false, JSON.stringify(state));
      assert.ok(formatAdsUsageReport(r).includes("not eligible"));
    }
    assert.equal(buildAdsUsageReport(
      { plan: "free", turnCount: 4 }).eligible, true);
    assert.equal(buildAdsUsageReport().eligible, null);
  });

  test("kill switch paused hides, fail-closed spellings", () => {
    const sw = createKillSwitch({ paused: true });
    assert.equal(buildAdsUsageReport({ killSwitch: sw }).paused, true);
    assert.equal(buildAdsUsageReport({ paused: "typo" }).paused, true);
    assert.equal(buildAdsUsageReport({ paused: false }).paused, false);
    assert.ok(formatAdsUsageReport(buildAdsUsageReport({ paused: true }))
      .includes("Paused (kill switch): yes — ads hidden"));
  });
});

describe("allowlist / no leak", () => {
  test("sensitive state never read into report or text", () => {
    const hostile = {
      plan: "free", turnCount: 9,
      prompt: "SECRET PROMPT", code: "SECRET CODE",
      path: "/home/user/secret-repo", repo: "secret-repo",
      destinationUrl: "https://busker.example/waitlist",
      creatives: [approved],
      tags: {
        lang: "javascript", engine: "claude", task: "coding",
        country: "US", prompt: "SECRET", path: "/secret",
      },
    };
    const r = buildAdsUsageReport(hostile);
    const all = formatAdsUsageReport(r) + JSON.stringify(r);
    for (const leak of ["SECRET", "secret-repo", "busker.dev",
                        "busker.example", "Join the Busker waitlist",
                        "destinationUrl", "displayDomain", "headline"])
      assert.ok(!all.includes(leak), leak);
    assert.deepEqual(r.tags,
      ["lang:javascript", "engine:claude", "task:coding", "country:US"]);
    assert.ok(!all.includes("\x1b"));
  });

  test("wire tag list re-validated; junk state fails soft", () => {
    const r = buildAdsUsageReport({
      tags: ["lang:python", "prompt:secret", "path:/x", "country:GB"],
    });
    assert.deepEqual(r.tags, ["lang:python", "country:GB"]);
    for (const junk of [null, 42, "x", [], { counters: "x" }]) {
      const report = buildAdsUsageReport(junk);
      assert.equal(report.revenue.amount, 0);
      assert.equal(report.servableCreatives, 0);
    }
  });

  test("exact default text", () => {
    assert.equal(formatAdsUsageReport(buildAdsUsageReport()), [
      "Ads transparency (house ads only)",
      "Label: [Ad] shown before every ad; /ad opens the shown ad",
      "Paused (kill switch): no",
      "Plan: unknown",
      "First 3 turns: no ads",
      "Today: served 0, viewable 0, clicked 0",
      "Cap: 0/6 viewable today, 6 remaining",
      "Daily paid pool: $0.00 (fail-closed: paid Free off until a sponsor has actually paid)",
      "Revenue: $0 (house ads only; no paid, direct, affiliate or " +
        "network ads, no credit)",
      "Context tags: none (coarse only; never prompts, code or paths)",
      "House creatives: 4 (0 servable)",
      "  - waitlist (Busker, pending, placeholder, not servable)",
      "  - github (Busker, pending, placeholder, not servable)",
      "  - plus (Busker, pending, placeholder, not servable)",
      "  - sponsor (Busker, pending, placeholder, not servable)",
      "",
    ].join("\n"));
  });
});

describe("command surface", () => {
  test("createUsageCommand claims exact forms, fresh state", () => {
    let viewable = 1;
    const cmd = createUsageCommand({
      getState: () => ({
        plan: "free", turnCount: 9,
        counters: { served: 2, viewable, clicked: 0 },
        viewableTodayHouseTotal: viewable,
      }),
    });
    const first = cmd.invoke("/usage ads");
    assert.equal(first.handled, true);
    assert.equal(first.report.cap.remainingToday, 5);
    viewable = 6;
    assert.equal(cmd.invoke("/usage").report.cap.remainingToday, 0);
    assert.equal(cmd.invoke("/usage --help").text, USAGE_HELP);
    assert.deepEqual(cmd.invoke("/usage tokens"), { handled: false });
    assert.deepEqual(cmd.invoke("hello"), { handled: false });
  });

  test("runUsage: text/json/help exit 0, bad usage exit 2", () => {
    const io = () => {
      const out = [], err = [];
      return { out, err, stdout: (s) => out.push(s),
               stderr: (s) => err.push(s) };
    };
    let a = io();
    assert.equal(runUsage([], a), 0);
    assert.ok(a.out.join("").startsWith("Ads transparency"));
    a = io();
    assert.equal(runUsage(["ads", "--json"], a), 0);
    const parsed = JSON.parse(a.out.join(""));
    assert.equal(parsed.revenue.amount, 0);
    assert.equal(parsed.servableCreatives, 0);
    a = io();
    assert.equal(runUsage(["--help"], a), 0);
    assert.equal(a.out.join(""), USAGE_HELP);
    a = io();
    assert.equal(runUsage(["tokens"], a), 2);
    assert.ok(a.err.join("").includes(USAGE_HELP));
    assert.equal(a.out.length, 0);
  });

  test("no network/env/clock in source", () => {
    const src = readFileSync(
      new URL("../src/busker/usage.mjs", import.meta.url), "utf8");
    for (const bad of ["fetch(", "node:http", "node:net", "node:dns",
                       "child_process", "process.env", "Date.now",
                       "new Date"])
      assert.ok(!src.includes(bad), bad);
  });
});
