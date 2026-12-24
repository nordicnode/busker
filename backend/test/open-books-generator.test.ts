import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildDailyRecord, canonicalJson, sha256Hex, type DailyInput,
} from "../src/open-books.ts";
import { formatMicros, planStaticSite } from "../src/open-books-generator.ts";

const day = (over: Partial<DailyInput> = {}): DailyInput => ({
  dayUtc: "2026-12-22", generation: 1, publishedAt: "2026-12-23T00:05:00Z",
  reconciliationStatus: "closed",
  received: { adCashMicros: 0, sponsorCashMicros: 2_500_000, creditsReceivedMicros: 0 },
  obligations: {
    paidInferenceCashMicros: 0, paidInferenceCreditMicros: 0, paidInferenceEstimatedMicros: 0,
    infraAccruedMicros: 333_334, clawbackReserveMicros: 0,
    refundsChargebacksMicros: 0, feesTaxesReserveMicros: 0,
  },
  pool: {
    spendableStartMicros: 0, dailyPaidPoolMicros: 2_166_666,
    spendableEndMicros: 2_166_666, monthlySpentMicros: 333_334,
  },
  volume: {
    paidCallsDispatched: 0, byokCallsAttestedBand: "1_24",
    promoZeroCallsDispatched: 0, paidTokensIn: 0, paidTokensOut: 0,
    cachedTokens: 0, warmDenominatorTokens: 0, warmDenominatorFloorTokens: 1000,
    adImpressionsPaid: 0, adImpressionsHouse: 40, refusalsByReasonCode: {},
  },
  distinctAccounts: 100, largestPartyShareBps: 100,
  killSwitchStateAtClose: "normal", poolFrozen: false,
  ...over,
});

test("sha256 + canonical json + money formatting exact", () => {
  assert.equal(sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }),
    '{"a":[2,{"c":3,"d":4}],"b":1}');
  assert.equal(formatMicros(2_500_000), "$2.5");
  assert.equal(formatMicros(333_334), "$0.333334");
  assert.throws(() => formatMicros(1.5), RangeError);
});

test("open day publishes exacts; suppression inputs never publish", () => {
  const record = buildDailyRecord(day());
  assert.ok(record);
  assert.equal(record!.suppressed_small_day, false);
  const text = canonicalJson(record);
  assert.ok(!text.includes("distinctAccounts"));
  assert.ok(!text.includes("largestPartyShareBps"));
  assert.ok(text.includes('"sponsor_cash_micros":2500000'));
});

test("small/dominant day bands money, withholds volume+funding mix", () => {
  const record = buildDailyRecord(day({ distinctAccounts: 3 }));
  assert.equal(record!.suppressed_small_day, true);
  assert.equal(record!.received_band, "1_to_10_usd");
  assert.equal(record!.volume, null);
  assert.equal(record!.funding_mix, null);
  assert.ok(record!.caps_state);
  const dominant = buildDailyRecord(day({ largestPartyShareBps: 9_000 }));
  assert.equal(dominant!.suppressed_small_day, true);
});

test("invalid inputs publish nothing (cap breach, free text band)", () => {
  assert.equal(buildDailyRecord(day({
    pool: { spendableStartMicros: 0, dailyPaidPoolMicros: 0, spendableEndMicros: 0, monthlySpentMicros: 10_000_001 },
  })), null);
  const badBand = day();
  badBand.volume = { ...badBand.volume, byokCallsAttestedBand: "exactly 42 calls" };
  assert.equal(buildDailyRecord(badBand), null);
});

test("generator: deterministic site plan, manifest hashes, newest first", () => {
  const older = day({ dayUtc: "2026-12-21", publishedAt: "2026-12-22T00:05:00Z", distinctAccounts: 2 });
  const result = planStaticSite([older, day()]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.days, ["2026-12-22", "2026-12-21"]);
  const paths = result.files.map((f) => f.path);
  assert.ok(paths.includes("index.html"));
  assert.ok(paths.includes("manifest.json"));
  assert.ok(paths.includes("data/2026-12-22.g1.json"));
  assert.ok(paths.includes("days/2026-12-21.html"));
  const manifest = JSON.parse(result.files.find((f) => f.path === "manifest.json")!.contents);
  assert.equal(manifest.generated_at, "2026-12-23T00:05:00Z");
  const data = result.files.find((f) => f.path === "data/2026-12-22.g1.json")!;
  assert.equal(manifest.days[0].data_sha256, sha256Hex(data.contents));
  const suppressedHtml = result.files.find((f) => f.path === "days/2026-12-21.html")!.contents;
  assert.ok(suppressedHtml.includes("suppressed"));
  assert.ok(!suppressedHtml.includes("$2.5"));
  assert.deepEqual(planStaticSite([older, day()]), result);
});

test("generator fail-closed: empty, duplicate, unclosed, unknown key", () => {
  assert.deepEqual(planStaticSite([]), { ok: false, reasonCode: "empty_input", dayUtc: null });
  assert.equal(planStaticSite([day(), day()]).ok, false);
  const unclosed = planStaticSite([day({ publishedAt: "2026-12-22T23:00:00Z" })]);
  assert.equal(unclosed.ok === false && unclosed.reasonCode, "day_not_closed");
  const unknown = { ...day(), sponsorName: "canary" };
  const r = planStaticSite([unknown]);
  assert.equal(r.ok === false && r.reasonCode, "invalid_input");
  assert.ok(!JSON.stringify(r).includes("canary"));
});
