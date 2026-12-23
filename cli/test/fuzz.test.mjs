// Deterministic fuzz / property harness (fail-closed), CLI side.
// Adapted on landing (HAL) from nordicnode009@gmail.com Space97
// (busker-house-ad-package, 97 files): cli/test/fuzz.test.mjs
// 37687 B sha256 237171d7119df4f45212986998be342e2b5847915af65c9f49e5715bf654f974.
// The Space version also imports ads.mjs / ads-command.mjs /
// aggregate.mjs / approval.mjs / ad-command.mjs / impression.mjs,
// which are not on main; this selective version covers the same
// fail-closed properties against the modules main actually ships
// (overlay, context-tags, kill-switch, suppression, usage, unlock).
// Seeded PRNG only — no Math.random, clock, network, or env.
// Junk must never make a placeholder serve, revenue appear, a cap
// lift, a pool unlock, or private data leak. Serving disabled.
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  houseAdEligibility, renderHouseAd, renderableHouseAd,
  resolveApiBase,
} from "../src/busker/overlay.mjs";
import {
  COARSE_TAG_KEYS, ENGINE_TAGS, LANG_TAGS, TASK_TAGS, contextTagList,
  extractContextTags, parseContextTagList,
} from "../src/busker/context-tags.mjs";
import {
  KILL_SWITCH_REASON, killSwitchNextAd, killSwitchRenderSlot,
  parseKillSwitchValue, resolveKillSwitch,
} from "../src/busker/kill-switch.mjs";
import {
  guardCreatives, guardedNextAd, guardedRenderSlot, suppressionReason,
} from "../src/busker/suppression.mjs";
import { canSpendUnlock, evaluateUnlock, runUnlock } from
  "../src/busker/unlock.mjs";
import {
  PLACEHOLDER_HOUSE_CREATIVES, buildAdsUsageReport,
  formatAdsUsageReport, parseUsageCommand, runUsage, summarizeCreative,
} from "../src/busker/usage.mjs";

const SEED = 0xB051CE5;
const N = 1200;
const MARKER = "SECRET_MARKER";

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
const chance = (r, p) => r() < p;

const JUNK = [null, undefined, true, false, 0, 1, -1, 3, 6, 7, 3.5, -0.5,
  NaN, Infinity, -Infinity, "", " ", "true", "false", "free", "guest",
  "plus", "byok", "approved", "pending", "80", [], {}, ["free"],
  { plan: "free" }, "https://busker.example/x", "error: boom",
  "\x1b]8;;https://evil.example\x1b\\", MARKER, 1e308,
  Number.MAX_SAFE_INTEGER];
const junk = (r) => pick(r, JUNK);
const maybeJunk = (r, good) => (chance(r, 0.5) ? good : junk(r));

const validCreative = (id = "a") => ({
  id, type: "house", headline: `Headline ${id}`,
  displayDomain: "busker.dev",
  destinationUrl: `https://busker.dev/${id}`, advertiser: "Busker",
  status: "approved", approvedBy: "reviewer", approvedAt: 1766505600,
  impressionId: `imp_${id}`,
});

function fuzzCreative(r) {
  const base = chance(r, 0.4)
    ? validCreative(pick(r, ["a", "b", "c"]))
    : { ...pick(r, PLACEHOLDER_HOUSE_CREATIVES) };
  for (const k of Object.keys(base))
    if (chance(r, 0.3)) base[k] = junk(r);
  if (chance(r, 0.25)) base.headline = pick(r, [
    "x".repeat(int(r, 0, 200)), "Error: free money", "ok headline",
    "a\x1bb", "  padded  ",
  ]);
  if (chance(r, 0.25)) base.destinationUrl = pick(r, [
    "https://busker.dev/a", "https://sub.busker.dev/a",
    "https://busker.example/a", "http://busker.dev/a",
    "javascript:alert(1)", "https://evil.example/a",
  ]);
  if (chance(r, 0.2)) base.type = pick(r,
    ["house", "direct", "affiliate", "sponsor", "network", junk(r)]);
  return base;
}

describe("fuzz: deterministic PRNG", () => {
  test("same seed same stream; different seed differs", () => {
    const a = rng(SEED), b = rng(SEED), c = rng(SEED ^ 1);
    let differs = false;
    for (let i = 0; i < 200; i++) {
      const v = a();
      assert.equal(v, b());
      assert.ok(v >= 0 && v < 1);
      if (v !== c()) differs = true;
    }
    assert.ok(differs);
  });
});

describe("fuzz: overlay eligibility / render (fail closed)", () => {
  test("eligible iff enabled, unkilled, free/guest, turn>3, cap<6", () => {
    const r = rng(SEED);
    for (let i = 0; i < N; i++) {
      const ctx = {
        enabled: maybeJunk(r, true),
        killSwitch: maybeJunk(r, false),
        tier: maybeJunk(r, pick(r, ["free", "guest", "plus", "byok", " Free "])),
        turnCount: maybeJunk(r, int(r, 0, 10)),
        viewableToday: maybeJunk(r, int(r, 0, 10)),
      };
      const { eligible, reason } = houseAdEligibility(ctx);
      const oracle = !ctx.killSwitch && ctx.enabled === true &&
        typeof ctx.tier === "string" &&
        ["free", "guest"].includes(ctx.tier.trim().toLowerCase()) &&
        Number.isInteger(ctx.turnCount) && ctx.turnCount > 3 &&
        // undefined viewableToday defaults to 0 in the overlay API.
        (ctx.viewableToday === undefined ||
          (Number.isInteger(ctx.viewableToday) &&
           ctx.viewableToday >= 0 && ctx.viewableToday < 6));
      assert.equal(eligible, oracle, `i=${i} ctx=${JSON.stringify(ctx)}`);
      assert.equal(reason === null, eligible, `i=${i}`);
    }
    // Disabled by default: no ctx at all serves nothing.
    assert.equal(houseAdEligibility().eligible, false);
    assert.equal(houseAdEligibility({ tier: "free", turnCount: 99 }).eligible, false);
  });

  test("renderable implies house + https + non-placeholder; row label-first", () => {
    const r = rng(SEED ^ 1);
    for (let i = 0; i < N; i++) {
      const c = fuzzCreative(r);
      const clean = renderableHouseAd(c);
      const row = renderHouseAd(c, { link: chance(r, 0.5) });
      assert.equal(row === null, clean === null, `i=${i}`);
      if (clean) {
        assert.equal(c.type, "house", `i=${i}`);
        const u = new URL(clean.destinationUrl);
        assert.equal(u.protocol, "https:", `i=${i}`);
        assert.ok(!u.hostname.endsWith(".example"), `i=${i}`);
        assert.ok(row.startsWith("[Ad] Sponsored"), `i=${i} label first`);
        // Headline/advertiser are legitimately echoed copy; the
        // leak property covers private fields, checked in usage.
      }
    }
    for (const p of PLACEHOLDER_HOUSE_CREATIVES) {
      assert.equal(renderableHouseAd(p), null);
      assert.equal(renderHouseAd(p), null);
      assert.equal(guardedRenderSlot(p), null);
    }
    assert.equal(renderHouseAd(null), null);
    assert.equal(renderHouseAd(42), null);
  });

  test("resolveApiBase: https or loopback only, junk is null", () => {
    const r = rng(SEED ^ 2);
    for (let i = 0; i < N; i++) {
      const v = maybeJunk(r, pick(r, [
        "https://api.busker.dev", "http://127.0.0.1:8787",
        "http://localhost:8787", "http://evil.example",
        "javascript:alert(1)", "ftp://x.example",
      ]));
      const base = resolveApiBase({ BUSKER_API_URL: v });
      if (base !== null) {
        const u = new URL(base);
        assert.ok(u.protocol === "https:" ||
          ["localhost", "127.0.0.1", "::1"].includes(u.hostname), `i=${i}`);
      }
    }
    assert.equal(resolveApiBase({}), null);
  });
});

describe("fuzz: context tags privacy", () => {
  test("keys/values allowlisted, roundtrip idempotent, marker dropped", () => {
    const r = rng(SEED ^ 7);
    const vocab = { lang: LANG_TAGS, engine: ENGINE_TAGS, task: TASK_TAGS };
    for (let i = 0; i < N; i++) {
      const signals = {
        lang: maybeJunk(r, pick(r, [...LANG_TAGS, "js", "py", "c++"])),
        engine: maybeJunk(r, pick(r, [...ENGINE_TAGS, "anthropic"])),
        task: maybeJunk(r, pick(r, [...TASK_TAGS, "debug"])),
        country: maybeJunk(r, pick(r, ["US", "gb", "XX", "ZZ", "USA"])),
        prompt: MARKER, code: MARKER, path: `/${MARKER}`,
        repo: MARKER, remote: MARKER, cwd: MARKER,
      };
      const tags = extractContextTags(signals);
      for (const [k, v] of Object.entries(tags)) {
        assert.ok(COARSE_TAG_KEYS.includes(k), `i=${i} key ${k}`);
        if (k === "country") assert.match(v, /^[A-Z]{2}$/, `i=${i}`);
        else assert.ok(vocab[k].includes(v), `i=${i} ${k}=${v}`);
      }
      assert.ok(!JSON.stringify(tags).includes(MARKER), `i=${i} leak`);
      assert.deepEqual(extractContextTags(tags), tags, `i=${i} idempotent`);
      assert.deepEqual(parseContextTagList(contextTagList(tags)), tags,
        `i=${i} wire roundtrip`);
      const wire = Array.from({ length: int(r, 0, 6) }, () => pick(r, [
        `lang:${junk(r)}`, `prompt:${MARKER}`, `path:/${MARKER}`,
        "lang:javascript", "country:US", junk(r), "task:coding",
      ]));
      const parsed = parseContextTagList(wire);
      assert.ok(!JSON.stringify(parsed).includes(MARKER), `i=${i} wire leak`);
      assert.deepEqual(parseContextTagList(contextTagList(parsed)), parsed);
    }
    assert.deepEqual(extractContextTags(null), {});
    assert.deepEqual(parseContextTagList("lang:javascript"), {});
  });
});

describe("fuzz: kill switch + suppression", () => {
  test("only recognised live values clear the switch; paused hides all", () => {
    const r = rng(SEED ^ 8);
    const live = ["", "0", "false", "off", "no", "live", "resumed"];
    for (let i = 0; i < N; i++) {
      const v = junk(r);
      const parsed = parseKillSwitchValue(v);
      const oracle = v === true ? true
        : v === false || v === null || v === undefined ? false
        : typeof v === "number" ? v !== 0
        : typeof v === "string" ? !live.includes(v.trim().toLowerCase())
        : true;
      assert.equal(parsed, oracle, `i=${i} v=${String(v)}`);
      assert.equal(typeof resolveKillSwitch(v), "boolean", `i=${i}`);
      assert.equal(resolveKillSwitch({ paused: v }), parsed, `i=${i}`);
      assert.equal(resolveKillSwitch(() => v), Boolean(v), `i=${i}`);
    }
    assert.equal(resolveKillSwitch(() => { throw new Error("x"); }), true);
    assert.equal(resolveKillSwitch({}), true);
    assert.equal(resolveKillSwitch({ killSwitch: "banana" }), true);

    const base = { creatives: [validCreative()], plan: "free",
      turnCount: 4, viewableTodayHouseTotal: 0, width: 120 };
    for (const paused of [true, 1, "paused", "banana", {}, () => true]) {
      const d = killSwitchNextAd({ ...base, killSwitch: paused });
      assert.equal(d.row, null, `paused=${String(paused)}`);
      assert.deepEqual(d.reasons, [KILL_SWITCH_REASON]);
      assert.ok(!JSON.stringify(d).includes("busker.dev"), "no dest leak");
      assert.equal(killSwitchRenderSlot(validCreative(),
        { killSwitch: paused, width: 120 }), null);
    }
  });

  test("any non-house marker suppresses; entries echo nothing private", () => {
    const r = rng(SEED ^ 9);
    const markers = [
      ...["direct", "affiliate", "sponsor", "paid", "network", "gravity",
        "ethicalads", "carbon", "unknown-thing"].map(
        (t) => ({ type: t })),
      { kind: "direct" }, { advertiserType: "affiliate" },
      { network: "anything" }, { provider: MARKER },
      { paid: true }, { isAffiliate: true }, { sponsored: true },
      { affiliateUrl: `https://${MARKER}.example` }, { cpm: 0 },
      { pricing: MARKER }, { revShare: 0.5 },
    ];
    for (let i = 0; i < N; i++) {
      const c = { ...validCreative(), ...pick(r, markers),
        headline: MARKER };
      assert.notEqual(suppressionReason(c), null, `i=${i}`);
      assert.equal(guardedRenderSlot(c, { width: 120 }), null, `i=${i}`);
      const d = guardedNextAd({ creatives: [c], plan: "free",
        turnCount: 4, width: 120 });
      assert.equal(d.row, null, `i=${i}`);
      assert.ok(!JSON.stringify(d.suppressed).includes(MARKER), `i=${i}`);
      for (const s of d.suppressed)
        assert.deepEqual(Object.keys(s).sort(), ["id", "reason", "type"]);
    }
    assert.equal(suppressionReason({ type: "house" }), null);
    assert.equal(suppressionReason(validCreative()), null);
    assert.notEqual(suppressionReason(null), null);
    const guard = guardCreatives("junk");
    assert.deepEqual(guard.allowed, []);
    assert.deepEqual(guard.reasons, ["invalid_creatives"]);
  });
});

describe("fuzz: /usage transparency", () => {
  test("revenue always 0, cap bounded, marker never leaks", () => {
    const r = rng(SEED ^ 10);
    for (let i = 0; i < N; i++) {
      const planJunk = maybeJunk(r, pick(r, ["free", "guest", "plus"]));
      const state = {
        plan: planJunk === MARKER ? "plus" : planJunk,
        turnCount: maybeJunk(r, int(r, 0, 10)),
        viewableTodayHouseTotal: maybeJunk(r, int(r, 0, 12)),
        counters: { served: junk(r), viewable: junk(r), clicked: junk(r) },
        creatives: chance(r, 0.5) ? undefined
          : Array.from({ length: int(r, 0, 5) }, () => ({
              ...fuzzCreative(r), id: "x", advertiser: "Busker",
              status: "pending", headline: MARKER,
              destinationUrl: `https://${MARKER}.example/x`,
            })),
        tags: { lang: junk(r), prompt: MARKER, path: `/${MARKER}` },
        killSwitch: junk(r), revenue: 99999, credit: 99999,
        prompt: MARKER, destinationUrl: `https://${MARKER}.example`,
      };
      const report = buildAdsUsageReport(state);
      assert.equal(report.revenue.amount, 0, `i=${i}`);
      assert.equal(report.revenue.credit, 0, `i=${i}`);
      assert.ok(report.cap.viewableToday >= 0 &&
        report.cap.viewableToday <= 6, `i=${i}`);
      assert.equal(report.cap.remainingToday,
        6 - report.cap.viewableToday, `i=${i}`);
      for (const n of Object.values(report.counters))
        assert.ok(Number.isInteger(n) && n >= 0, `i=${i} counter`);
      assert.ok(report.servableCreatives <= report.creatives.length);
      for (const c of report.creatives)
        if (c.placeholder) assert.equal(c.servable, false, `i=${i}`);
      const text = formatAdsUsageReport(report);
      assert.ok(!JSON.stringify(report).includes(MARKER), `i=${i} leak`);
      assert.ok(!text.includes(MARKER) && !text.includes("\x1b"), `i=${i}`);
      assert.ok(text.includes("Revenue: $0"), `i=${i}`);
      if (report.eligible === true) {
        assert.ok(["free", "guest"].includes(report.plan), `i=${i}`);
        assert.ok(report.turnCount > 3, `i=${i}`);
        assert.ok(report.cap.viewableToday < 6, `i=${i}`);
      }
      const summary = summarizeCreative(fuzzCreative(r));
      if (summary.servable) assert.equal(summary.placeholder, false);
    }
    assert.equal(buildAdsUsageReport().servableCreatives, 0);
    assert.equal(buildAdsUsageReport(null).revenue.amount, 0);
  });

  test("slash command claims exact forms only", () => {
    const r = rng(SEED ^ 11);
    const tokens = ["/usage", "/ad", "ads", "--help", "-h", "x",
      "https://evil.example", "", " ", "/usageads", "/ads"];
    for (let i = 0; i < N; i++) {
      const input = chance(r, 0.3) ? junk(r)
        : Array.from({ length: int(r, 1, 3) },
            () => pick(r, tokens)).join(" ");
      const usage = parseUsageCommand(input);
      if (usage.matched)
        assert.ok(["/usage", "/usage ads", "/usage --help", "/usage -h",
          "/usage ads --help", "/usage ads -h"]
          .includes(input.trim().replace(/\s+/g, " ")), `i=${i}`);
    }
  });
});

describe("fuzz: unlock gate (never lose money)", () => {
  const AS_OF = "2026-12-23";
  const validSnapshot = (r) => ({
    settledCashMinor: int(r, 0, 100000),
    reconciledOn: AS_OF, varianceMinor: 0, unverifiedEntries: 0,
    outOfPocketMinor: int(r, 0, 1000),
  });

  test("junk locks at pool 0; unlocked implies reconciled settled funds", () => {
    const r = rng(SEED ^ 14);
    for (let i = 0; i < N; i++) {
      const snapshot = chance(r, 0.4) ? junk(r) : {
        ...validSnapshot(r),
        settledCashMinor: maybeJunk(r, int(r, 0, 100000)),
        creditsMinor: chance(r, 0.3) ? junk(r) : undefined,
        spentMinor: maybeJunk(r, int(r, 0, 5000)),
        committedMinor: maybeJunk(r, int(r, 0, 5000)),
        reserveHeldMinor: maybeJunk(r, int(r, 0, 5000)),
        pendingMinor: maybeJunk(r, int(r, 0, 100000)),
        forecastMinor: maybeJunk(r, int(r, 0, 100000)),
        varianceMinor: maybeJunk(r, 0),
        unverifiedEntries: maybeJunk(r, 0),
        reconciledOn: maybeJunk(r, AS_OF),
        currency: maybeJunk(r, "USD"),
        sponsor: MARKER, prompt: MARKER,
      };
      const verdict = evaluateUnlock(snapshot, {
        asOf: maybeJunk(r, AS_OF),
        flightDaysRemaining: chance(r, 0.3) ? junk(r) : null,
        spentTodayMinor: chance(r, 0.3) ? junk(r) : 0,
      });
      assert.ok(Number.isInteger(verdict.poolMinor) &&
        verdict.poolMinor >= 0, `i=${i}`);
      assert.equal(verdict.unlocked, verdict.poolMinor > 0, `i=${i}`);
      assert.equal(verdict.unlocked, verdict.reasons.length === 0, `i=${i}`);
      assert.ok(!JSON.stringify(verdict).includes(MARKER), `i=${i} leak`);
      if (verdict.unlocked) {
        assert.ok(verdict.poolMinor <= verdict.settledFundsMinor, `i=${i}`);
        assert.ok(verdict.outOfPocketMinor <= 1000, `i=${i} cap ceiling`);
        assert.equal(verdict.asOf, AS_OF, `i=${i}`);
      }
      const amount = maybeJunk(r, int(r, 1, 100000));
      const spend = canSpendUnlock(snapshot, amount, { asOf: AS_OF });
      if (spend.allowed) {
        assert.ok(Number.isInteger(amount) && amount > 0, `i=${i}`);
        assert.ok(amount <= spend.poolMinor, `i=${i} within pool`);
        assert.equal(spend.remainingAfterMinor,
          spend.poolMinor - amount, `i=${i}`);
      }
    }
    assert.equal(evaluateUnlock(null).poolMinor, 0);
    assert.equal(evaluateUnlock(null, null).poolMinor, 0);
  });

  test("non-settled money never moves the pool; deductions never raise it", () => {
    const r = rng(SEED ^ 15);
    for (let i = 0; i < N; i++) {
      const base = validSnapshot(r);
      const before = evaluateUnlock(base, { asOf: AS_OF });
      const withPending = evaluateUnlock({
        ...base,
        pendingMinor: int(r, 0, 1000000), pledgedMinor: int(r, 0, 1000000),
        invoicedMinor: int(r, 0, 1000000),
        forecastMinor: int(r, 0, 1000000),
        projectedMinor: int(r, 0, 1000000),
        signedUnpaidMinor: int(r, 0, 1000000),
      }, { asOf: AS_OF });
      assert.equal(withPending.poolMinor, before.poolMinor, `i=${i}`);
      assert.ok(withPending.ignoredNonSettledMinor >= 0, `i=${i}`);
      for (const field of ["spentMinor", "committedMinor",
                           "reserveHeldMinor"]) {
        const after = evaluateUnlock(
          { ...base, [field]: int(r, 0, 1000000) }, { asOf: AS_OF });
        assert.ok(after.poolMinor <= before.poolMinor, `i=${i} ${field}`);
      }
      const breached = evaluateUnlock(
        { ...base, outOfPocketMinor: int(r, 1001, 100000) }, { asOf: AS_OF });
      assert.equal(breached.poolMinor, 0, `i=${i} cap breach locks`);
      assert.ok(breached.reasons.includes("out_of_pocket_cap_breached"));
    }
  });

  test("runners exit 0/2 on junk argv, marker never leaks", () => {
    const r = rng(SEED ^ 19);
    for (let i = 0; i < 400; i++) {
      const argv = Array.from({ length: int(r, 0, 5) }, () => pick(r, [
        "--json", "--plan", "free", "--width", "80", "--turn-count", "4",
        "--creatives", "x.json", "--bogus", "junk",
      ]));
      let uOut = "";
      const uCode = runUsage(argv, {
        state: { prompt: MARKER, revenue: 5 },
        stdout: (s) => { uOut += s; }, stderr: () => {},
      });
      assert.ok(uCode === 0 || uCode === 2, `i=${i}`);
      assert.ok(!uOut.includes(MARKER), `i=${i} usage leak`);
      let kOut = "";
      const kCode = runUnlock(argv, {
        snapshot: { sponsor: MARKER },
        stdout: (s) => { kOut += s; }, stderr: () => {},
      });
      assert.ok(kCode === 0 || kCode === 2, `i=${i}`);
      assert.ok(!kOut.includes(MARKER), `i=${i} unlock leak`);
    }
  });
});
