// Deterministic fuzz / property harness (fail-closed).
// Adapted on landing (HAL) from nordicnode009@gmail.com Space97
// (busker-house-ad-package, 97 files): backend/test/fuzz.test.mjs
// 12674 B sha256 2620762a5d1453af9e0fb543bb644448ad9dad6f33d28cfc401813bbe1420ffe.
// Seeded PRNG only — no Math.random, clock, network, or env — so every
// run exercises the exact same cases and a failure reproduces from the
// seed + iteration printed in the assertion message. Properties are
// fail-closed invariants, not snapshots: junk input must never make a
// placeholder serve, revenue appear, a cap lift, or private data leak.
// Serving stays disabled; placeholders serve nothing.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  PLACEHOLDER_HOUSE_CREATIVES, directBlockReason, isEligible,
  isViewable, renderSlot, validateCreative,
} from "../src/ads/house.mjs";
import { adsNext, sanitizeCoarseTags } from "../src/ads/next.mjs";
import { decideWaterfall } from "../src/ads/waterfall.mjs";
import { adsUsage } from "../src/ads/usage.mjs";
import { extractContextTags } from "../src/ads/context-tags.mjs";
import { normalizeKillSwitch, parseKillSwitchValue } from "../src/ads/kill-switch.mjs";
import { createLedger, validateLedgerEntry } from "../src/ads/ledger.mjs";
import { evaluateSponsorUnlock } from "../src/ads/unlock.mjs";
import { classifyCreative } from "../src/ads/suppression.mjs";

const SEED = 0xB051CE5;
const N = 2000;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));

const JUNK = [null, undefined, true, false, 0, 1, -1, 6, 7, 3.5, NaN,
  Infinity, -Infinity, "", " ", "true", "false", "free", "guest", "plus",
  "byok", "approved", "pending", [], {}, ["free"], { plan: "free" },
  "https://busker.example/x", "error: boom", "\x1b]8;;https://evil.example\x1b\\",
  "SECRET_MARKER", 1e308, Number.MAX_SAFE_INTEGER];
const junk = (r) => pick(r, JUNK);
const maybeJunk = (r, good) => (r() < 0.5 ? good : junk(r));

function fuzzCreative(r) {
  const base = { ...pick(r, PLACEHOLDER_HOUSE_CREATIVES) };
  for (const k of Object.keys(base))
    if (r() < 0.35) base[k] = junk(r);
  if (r() < 0.3) base.headline = "x".repeat(int(r, 0, 200));
  if (r() < 0.3) base.destinationUrl =
    pick(r, ["https://busker.example/a", "http://busker.dev/a",
      "https://sub.busker.dev/a", "https://evil.example/a",
      "javascript:alert(1)", "https://busker.dev/" + "a".repeat(2100)]);
  if (r() < 0.3) base.displayDomain = pick(r, ["busker.dev", "busker.example", "evil.example", ""]);
  return base;
}

describe("fuzz: fail-closed properties (seeded, deterministic)", () => {
  test("PRNG itself is deterministic for the pinned seed", () => {
    const a = rng(SEED), b = rng(SEED);
    for (let i = 0; i < 100; i++) assert.equal(a(), b());
  });

  test("creative validation/render: valid implies every rule; invalid renders null", () => {
    const r = rng(SEED);
    for (let i = 0; i < N; i++) {
      const c = fuzzCreative(r);
      const errors = validateCreative(c);
      assert.ok(Array.isArray(errors), `seed ${SEED} i=${i}`);
      for (const mode of ["plain", "osc8"]) {
        const width = int(r, 0, 200);
        const out = renderSlot(c, { width, linkMode: mode });
        if (errors.length || width < 32)
          assert.equal(out, null, `i=${i} mode=${mode} errors=${errors}`);
        else {
          assert.ok(out.startsWith("[Ad] "), `i=${i} label first`);
          assert.ok(!out.includes("SECRET_MARKER"), `i=${i} no leak`);
        }
      }
      if (!errors.length) {
        assert.equal(c.status, "approved");
        assert.ok(c.approvedBy && c.approvedAt !== null);
        const u = new URL(c.destinationUrl);
        assert.equal(u.protocol, "https:");
        assert.ok(u.hostname === c.displayDomain ||
          u.hostname.endsWith("." + c.displayDomain));
        assert.ok([...c.headline].length >= 1 && [...c.headline].length <= 80);
      }
    }
  });

  test("placeholder mutations never serve while pending or .example", () => {
    const r = rng(SEED ^ 1);
    for (let i = 0; i < N; i++) {
      const c = fuzzCreative(r);
      if (c.status !== undefined && c.status !== null && c.status !== "approved")
        assert.ok(validateCreative(c).includes("not_approved"), `i=${i}`);
    }
    for (const p of PLACEHOLDER_HOUSE_CREATIVES) {
      assert.ok(validateCreative(p).length > 0);
      assert.equal(renderSlot(p, { width: 120 }), null);
    }
  });

  test("eligibility: eligible implies free/guest, turn>3, cap<6, width ok, no paid", () => {
    const r = rng(SEED ^ 2);
    for (let i = 0; i < N; i++) {
      const ctx = {
        plan: maybeJunk(r, pick(r, ["free", "guest", "plus", "byok"])),
        turnCount: maybeJunk(r, int(r, 0, 10)),
        viewableTodayHouseTotal: maybeJunk(r, int(r, 0, 10)),
        width: maybeJunk(r, int(r, 0, 120)),
        hasEligiblePaid: r() < 0.3,
      };
      const { eligible, reasons } = isEligible(ctx);
      assert.equal(eligible, reasons.length === 0, `i=${i}`);
      if (eligible) {
        assert.ok(["free", "guest"].includes(String(ctx.plan).trim().toLowerCase()), `i=${i}`);
        assert.ok(ctx.turnCount > 3 && ctx.viewableTodayHouseTotal < 6, `i=${i}`);
        assert.ok(ctx.width === null || ctx.width === undefined || ctx.width >= 32, `i=${i}`);
        assert.equal(ctx.hasEligiblePaid, false);
      }
      if (ctx.viewableTodayHouseTotal >= 6)
        assert.ok(reasons.includes("daily_cap_reached"), `i=${i}`);
      if (typeof ctx.turnCount === "number" && ctx.turnCount <= 3)
        assert.ok(reasons.includes("first_turns_suppressed"), `i=${i}`);
    }
  });

  test("viewable: sub-1000ms without action never counts", () => {
    const r = rng(SEED ^ 3);
    for (let i = 0; i < N; i++) {
      const ms = pick(r, [int(r, -1000, 3000), NaN, Infinity, "1000", null]);
      const action = r() < 0.5;
      const v = isViewable({ focusedContinuousMs: ms, userAction: action });
      if (!action && !(ms >= 1000)) assert.equal(v, false, `i=${i} ms=${ms}`);
      if (action) assert.equal(v, true, `i=${i}`);
    }
  });

  test("next/waterfall/usage on placeholders: ad null, servable 0, revenue 0, no leak", () => {
    const r = rng(SEED ^ 4);
    for (let i = 0; i < N; i++) {
      const ctx = {
        enabled: maybeJunk(r, true), killSwitch: junk(r),
        plan: maybeJunk(r, "guest"), turnCount: maybeJunk(r, int(r, 0, 10)),
        viewableTodayHouseTotal: maybeJunk(r, int(r, 0, 10)),
        width: maybeJunk(r, int(r, 0, 120)),
        tags: { lang: junk(r), prompt: "SECRET_MARKER", path: "/SECRET_MARKER" },
        revenue: 99999, credit: 99999,
      };
      for (const decide of [adsNext, decideWaterfall]) {
        const d = decide(ctx);
        assert.equal(d.ad ?? null, null, `i=${i} placeholder never serves`);
        const s = JSON.stringify(d);
        assert.ok(!s.includes(".example") && !s.includes("SECRET_MARKER"), `i=${i} leak`);
      }
      const u = adsUsage({ ...ctx, localDate: "2026-12-23",
        counters: { served: junk(r), viewable: junk(r), clicked: junk(r) } });
      assert.equal(u.revenue.amount, 0, `i=${i}`);
      assert.equal(u.revenue.credit, 0, `i=${i}`);
      assert.equal(u.creatives.servable, 0, `i=${i}`);
      assert.ok(!JSON.stringify(u).includes("SECRET_MARKER"), `i=${i}`);
    }
  });

  test("direct aggregate: null only with decided positive integer cap and room", () => {
    const r = rng(SEED ^ 5);
    for (let i = 0; i < N; i++) {
      const cap = maybeJunk(r, int(r, 1, 20));
      const agg = maybeJunk(r, int(r, 0, 20));
      const camp = maybeJunk(r, int(r, 0, 10));
      const reason = directBlockReason(
        { aggregateCap: cap, aggregateToday: agg, campaignToday: camp });
      if (!(Number.isInteger(cap) && cap > 0))
        assert.equal(reason, "aggregate_cap_undecided", `i=${i} cap=${cap}`);
      else if (reason === null)
        assert.ok((camp ?? 0) < 6 && (agg ?? 0) < cap,
          `i=${i} cap=${cap} agg=${agg} camp=${camp}`);
    }
  });

  test("coarse tags: keys allowlisted, marker never survives", () => {
    const r = rng(SEED ^ 6);
    for (let i = 0; i < N; i++) {
      const input = { lang: junk(r), engine: junk(r), task: junk(r),
        country: junk(r), locale: junk(r), prompt: "SECRET_MARKER",
        code: "SECRET_MARKER", path: "/SECRET_MARKER", repo: "SECRET_MARKER" };
      for (const tags of [sanitizeCoarseTags(input), extractContextTags(input)]) {
        assert.ok(Object.keys(tags).every((k) =>
          ["lang", "engine", "task", "country"].includes(k)), `i=${i}`);
        assert.ok(!JSON.stringify(tags).includes("SECRET_MARKER"), `i=${i}`);
      }
    }
  });

  test("kill switch: unparseable explicit values pause; only explicit false clears", () => {
    const r = rng(SEED ^ 7);
    for (let i = 0; i < N; i++) {
      const v = junk(r);
      const parsed = parseKillSwitchValue(v);
      assert.ok(parsed === true || parsed === false || parsed === null, `i=${i}`);
      const norm = normalizeKillSwitch({ killSwitch: v });
      const paused = typeof norm === "boolean" ? norm : norm.paused;
      if (v !== undefined && parsed !== false)
        assert.equal(paused, true, `i=${i} v=${JSON.stringify(v)}`);
      if (parsed === false) assert.equal(paused, false, `i=${i}`);
    }
  });

  test("suppression: non-house kinds never classify unsuppressed by relabel", () => {
    const r = rng(SEED ^ 8);
    const kinds = ["direct", "affiliate", "sponsor", "network", "gravity",
      "ethicalads", "carbon", "paid", "house", junk(r)];
    for (let i = 0; i < N; i++) {
      const kind = pick(r, kinds);
      const c = { ...fuzzCreative(r), kind, type: kind,
        advertiser: pick(r, ["Busker", "SECRET_MARKER", "house"]) };
      const out = classifyCreative(c);
      if (typeof kind === "string" && kind !== "house")
        assert.equal(out.suppressed, true, `i=${i} kind=${kind}`);
      assert.ok(!JSON.stringify(out).includes("SECRET_MARKER"), `i=${i}`);
    }
  });

  test("ledger: junk entries refused or invariant-safe; house revenue stays 0", () => {
    const r = rng(SEED ^ 9);
    const ledger = createLedger();
    for (let i = 0; i < N; i++) {
      const entry = {
        entryId: maybeJunk(r, `e${i}`), kind: pick(r,
          ["house_delivery", "cash_received", "direct_revenue", junk(r)]),
        status: pick(r, ["received", "pending", "forecast", junk(r)]),
        amountMinor: maybeJunk(r, int(r, 0, 100000)),
        currency: maybeJunk(r, "USD"), month: maybeJunk(r, "2026-12"),
        occurredAt: maybeJunk(r, "2026-12-23"), note: "SECRET_MARKER",
      };
      const reasons = validateLedgerEntry(entry);
      assert.ok(Array.isArray(reasons), `i=${i}`);
      const res = ledger.append(entry);
      assert.equal(typeof res.ok, "boolean", `i=${i}`);
      if (res.ok) assert.deepEqual(reasons, [], `i=${i}`);
      if (entry.kind === "house_delivery" && entry.amountMinor !== 0)
        assert.equal(res.ok, false, `i=${i} house money refused`);
    }
    const pub = ledger.publicSummary?.("2026-12", { asOf: "2027-02-01" });
    if (pub) assert.ok(!JSON.stringify(pub).includes("SECRET_MARKER"));
  });

  test("unlock: junk/no-decision always locked at pool 0", () => {
    const r = rng(SEED ^ 10);
    for (let i = 0; i < N; i++) {
      const out = evaluateSponsorUnlock({
        ledger: maybeJunk(r, createLedger()),
        month: maybeJunk(r, "2026-12"),
        decision: r() < 0.5 ? null : junk(r),
        asOf: maybeJunk(r, "2026-12-23"),
        committedMinor: maybeJunk(r, int(r, 0, 1000)),
      });
      assert.equal(out.unlocked, false, `i=${i}`);
      assert.equal(out.poolMinor ?? out.pool ?? 0, 0, `i=${i}`);
    }
  });
});
