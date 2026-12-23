// Mutation / security-regression harness (fail-closed gates).
// Adapted selective landing (Space99, nordicnode009@gmail.com): only
// mutants for modules on main (suppression, kill-switch, context-tags,
// unlock, usage); ads/approval/impression/aggregate/ad-command/
// ads-command/rotation-store mutants dropped with their modules, and
// three anchors adjusted to main's adapted lines (guardedRenderSlot,
// poolMinor, usage servable). Serving disabled throughout.
//
// Each mutant is one exact-string edit to a copy of the CLI source
// tree in a temp dir (relative imports preserved, shipped files
// never touched). The mutant must be KILLED: the security probe that
// passes on shipped code must fail on the mutated copy. Anchors must
// occur exactly once. Deterministic: no clock/network/env/randomness.
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC_DIR = fileURLToPath(new URL("../src/busker/", import.meta.url));
const SRC_FILES = readdirSync(SRC_DIR).filter((f) => f.endsWith(".mjs"));
const SOURCES = Object.fromEntries(SRC_FILES.map(
  (f) => [f, readFileSync(join(SRC_DIR, f), "utf8")]));

const TMP = mkdtempSync(join(tmpdir(), "busker-cli-mutation-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const APPROVED = Object.freeze({
  id: "house1", headline: "Join the Busker waitlist",
  displayDomain: "busker.dev", destinationUrl: "https://busker.dev/x",
  advertiser: "Busker", status: "approved",
  approvedBy: "hal", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: "imp1", type: "house",
});
const ELIGIBLE = { plan: "free", turnCount: 4, viewableTodayHouseTotal: 0 };
const GOOD_SNAP = Object.freeze({
  settledCashMinor: 10000, reconciledOn: "2026-12-20",
  varianceMinor: 0, unverifiedEntries: 0, outOfPocketMinor: 0,
});
const AS_OF = { asOf: "2026-12-23" };

const MUTANTS = [
  // ---- suppression.mjs: house-only launch ----
  ["direct-unsuppressed", "suppression.mjs",
    'export const SUPPRESSED_TYPES = Object.freeze([\n  "direct",',
    'export const SUPPRESSED_TYPES = Object.freeze([',
    (m) => assert.equal(m.suppressionReason({ type: "direct" }),
      "direct_suppressed_house_only_launch")],
  ["gravity-unsuppressed", "suppression.mjs",
    '  "gravity",\n',
    "",
    (m) => assert.equal(m.suppressionReason({ type: "gravity" }),
      "gravity_research_only_suppressed")],
  ["paid-marker-cpm-dropped", "suppression.mjs",
    '"affiliateCode", "affiliate_code", "cpm", ',
    '"affiliateCode", "affiliate_code", ',
    (m) => assert.notEqual(m.suppressionReason({ type: "house", cpm: 5 }), null)],
  ["unknown-type-house", "suppression.mjs",
    'return SUPPRESSED_TYPES.includes(n) ? n : "unknown";',
    'return SUPPRESSED_TYPES.includes(n) ? n : "house";',
    (m) => assert.notEqual(m.suppressionReason({ type: "mystery" }), null)],
  ["paid-suppresses-house", "suppression.mjs",
    "    hasEligiblePaid: false,\n    suppressed:",
    "    hasEligiblePaid: true,\n    suppressed:",
    (m) => assert.equal(m.guardLaunchContext({}).hasEligiblePaid, false)],
  ["guarded-render-unguarded", "suppression.mjs",
    "  if (isSuppressed(creative)) return null;\n  return renderHouseAd(creative, opts);",
    "  return renderHouseAd(creative, opts);",
    (m) => assert.equal(m.guardedRenderSlot(
      { ...APPROVED, cpm: 5 }, { width: 80 }), null)],

  // ---- kill-switch.mjs: paused hides all, typo fails closed ----
  ["killswitch-typo-live", "kill-switch.mjs",
    '    return true; // "1"/"true"/"on"/"paused"/anything else: paused',
    '    return false; // "1"/"true"/"on"/"paused"/anything else: paused',
    (m) => { assert.equal(m.parseKillSwitchValue("paused"), true);
      assert.equal(m.parseKillSwitchValue("pausd"), true); }],
  ["killswitch-paused-live", "kill-switch.mjs",
    '["", "0", "false", "off", "no", "live", "resumed"]',
    '["", "0", "false", "off", "no", "live", "resumed", "paused"]',
    (m) => assert.equal(m.parseKillSwitchValue("paused"), true)],
  ["killswitch-throw-live", "kill-switch.mjs",
    "  } catch {\n    return true;\n  }",
    "  } catch {\n    return false;\n  }",
    (m) => assert.equal(m.resolveKillSwitch(() => { throw new Error("x"); }), true)],
  ["killswitch-next-unguarded", "kill-switch.mjs",
    "  if (resolveKillSwitch(killSwitch))\n    return {\n      eligible: false, reasons: [KILL_SWITCH_REASON],",
    "  if (!resolveKillSwitch(killSwitch))\n    return {\n      eligible: false, reasons: [KILL_SWITCH_REASON],",
    (m) => { const d = m.killSwitchNextAd({ killSwitch: true, ...ELIGIBLE,
        creatives: [APPROVED] });
      assert.equal(d.row, null); assert.deepEqual(d.reasons, ["kill_switch"]); }],

  // ---- context-tags.mjs: coarse allowlist only ----
  ["tag-keys-prompt", "context-tags.mjs",
    'export const COARSE_TAG_KEYS = Object.freeze(["lang", "engine", "task", "country"]);',
    'export const COARSE_TAG_KEYS = Object.freeze(["lang", "engine", "task", "country", "prompt"]);',
    (m) => assert.deepEqual([...m.COARSE_TAG_KEYS],
      ["lang", "engine", "task", "country"])],
  ["country-xx-kept", "context-tags.mjs",
    'return upper === "XX" || upper === "ZZ" ? null : upper;',
    'return upper === "XY" || upper === "ZZ" ? null : upper;',
    (m) => assert.deepEqual(m.extractContextTags({ country: "XX" }), {})],
  ["tag-list-duplicate-last-wins", "context-tags.mjs",
    "    if (!COARSE_TAG_KEYS.includes(key) || key in tags) continue;",
    "    if (!COARSE_TAG_KEYS.includes(key)) continue;",
    (m) => { assert.deepEqual(
        m.parseContextTagList(["prompt:secret", "lang:javascript"]),
        { lang: "javascript" });
      assert.deepEqual(
        m.parseContextTagList(["lang:javascript", "lang:python"]),
        { lang: "javascript" }); }],

  // ---- unlock.mjs: never lose money, pool $0 default ----
  ["oop-cap-raised", "unlock.mjs",
    "export const OUT_OF_POCKET_CAP_MINOR = 1000;",
    "export const OUT_OF_POCKET_CAP_MINOR = 100000;",
    (m) => { const v = m.evaluateUnlock(
        { ...GOOD_SNAP, outOfPocketMinor: 1001 }, AS_OF);
      assert.equal(v.poolMinor, 0);
      assert.ok(v.reasons.includes("out_of_pocket_cap_breached")); }],
  ["variance-inverted", "unlock.mjs",
    "  else if (snap.varianceMinor !== 0)",
    "  else if (snap.varianceMinor === 0)",
    (m) => { assert.equal(m.evaluateUnlock(GOOD_SNAP, AS_OF).poolMinor, 10000);
      assert.equal(m.evaluateUnlock(
        { ...GOOD_SNAP, varianceMinor: 1 }, AS_OF).poolMinor, 0); }],
  ["stale-inverted", "unlock.mjs",
    "      asOfMs - reconciledMs >",
    "      asOfMs - reconciledMs <",
    (m) => assert.equal(m.evaluateUnlock(
      { ...GOOD_SNAP, reconciledOn: "2026-12-01" }, AS_OF).poolMinor, 0)],
  ["pool-despite-reasons", "unlock.mjs",
    "const poolMinor = unique.length === 0 ? availableMinor : 0;",
    "const poolMinor = unique.length >= 0 ? availableMinor : 0;",
    (m) => assert.equal(m.evaluateUnlock(
      { ...GOOD_SNAP, varianceMinor: 5 }, AS_OF).poolMinor, 0)],
  ["nonsettled-counted", "unlock.mjs",
    "  const availableMinor = settledCashMinor + creditsMinor -",
    "  const availableMinor = settledCashMinor + creditsMinor + ignoredNonSettledMinor -",
    (m) => assert.equal(m.evaluateUnlock(
      { ...GOOD_SNAP, settledCashMinor: 0, pledgedMinor: 50000 },
      AS_OF).poolMinor, 0)],
  ["spend-exceeds-pool", "unlock.mjs",
    "  if (amountMinor > verdict.poolMinor)",
    "  if (amountMinor < verdict.poolMinor)",
    (m) => { assert.equal(m.canSpendUnlock(GOOD_SNAP, 10001, AS_OF).allowed, false);
      assert.equal(m.canSpendUnlock(GOOD_SNAP, 10000, AS_OF).allowed, true); }],
  ["daily-subcap-x12", "unlock.mjs",
    "Math.ceil(poolMinor / flightDaysRemaining * 1.2))",
    "Math.ceil(poolMinor / flightDaysRemaining * 12))",
    (m) => assert.equal(m.evaluateUnlock(GOOD_SNAP,
      { ...AS_OF, flightDaysRemaining: 10 }).dailySubCapMinor, 1200)],

  // ---- usage.mjs: zero revenue, placeholder not servable ----
  ["usage-revenue-invented", "usage.mjs",
    '      amount: 0, currency: "USD", credit: 0,',
    '      amount: 100, currency: "USD", credit: 0,',
    (m) => assert.equal(m.buildAdsUsageReport({ revenue: 999 }).revenue.amount, 0)],
  ["usage-placeholder-servable", "usage.mjs",
    "    servable: !placeholder && approved && renderable && !isSuppressed(c),",
    "    servable: placeholder && approved && renderable && !isSuppressed(c),",
    (m) => { assert.equal(m.summarizeCreative(
        { ...APPROVED, displayDomain: "busker.example",
          destinationUrl: "https://busker.example/x" }).servable, false);
      assert.equal(m.summarizeCreative(APPROVED).servable, true); }],
  ["usage-network-live", "usage.mjs",
    '    directAffiliateNetwork: "suppressed",',
    '    directAffiliateNetwork: "live",',
    (m) => assert.equal(m.buildAdsUsageReport({}).directAffiliateNetwork,
      "suppressed")],
];

describe("mutation harness sanity", () => {
  test("mutant ids unique, anchors exact-once, edits real", () => {
    assert.ok(MUTANTS.length >= 20, `only ${MUTANTS.length} mutants`);
    assert.equal(new Set(MUTANTS.map(([id]) => id)).size, MUTANTS.length);
    const files = new Set(MUTANTS.map(([, f]) => f));
    assert.ok(files.size >= 5, `only ${files.size} files mutated`);
    for (const [id, file, find, replace] of MUTANTS) {
      assert.ok(SOURCES[file], `${id}: unknown file ${file}`);
      assert.notEqual(find, replace, `${id}: no-op mutation`);
      const hits = SOURCES[file].split(find).length - 1;
      assert.equal(hits, 1, `${id}: anchor occurs ${hits}x in ${file}`);
    }
  });

  test("every probe passes on shipped code (baseline)", async () => {
    const cache = new Map();
    for (const [id, file, , , probe] of MUTANTS) {
      if (!cache.has(file))
        cache.set(file, await import(pathToFileURL(join(SRC_DIR, file)).href));
      probe(cache.get(file));
      assert.ok(true, id);
    }
  });
});

describe("mutants are killed", () => {
  for (const [id, file, find, replace, probe] of MUTANTS) {
    test(id, async () => {
      const dir = join(TMP, id);
      mkdirSync(dir, { recursive: true });
      for (const f of SRC_FILES) copyFileSync(join(SRC_DIR, f), join(dir, f));
      writeFileSync(join(dir, file), SOURCES[file].replace(find, replace));
      const mod = await import(pathToFileURL(join(dir, file)).href);
      assert.throws(() => probe(mod), assert.AssertionError,
        `mutant ${id} SURVIVED: probe passed on mutated ${file}`);
    });
  }
});
