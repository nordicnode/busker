// DATA ledger/ad export: aggregate-only, fail-closed, house
// delivery never revenue, no per-entry/personal fields.
import test from "node:test";
import assert from "node:assert/strict";
import { createLedger } from "../src/ads/ledger.mjs";
import {
  DATA_EXPORT_FIELDS, buildDataExport, dataExportCsv, dataExportJson,
} from "../src/ads/export.mjs";

const house = {
  entryId: "h1", month: "2026-12", date: "2026-12-23",
  kind: "house_delivery", amountMinor: 0, served: 10, viewable: 8,
  clicked: 1, recordedBy: "hal", recordedAt: "2026-12-23",
  notes: "internal only, must never export",
};
const opts = { month: "2026-12", asOf: "2026-12-23" };

test("house-only month exports zero revenue with delivery counters", () => {
  const ledger = createLedger({ entries: [house] });
  const { ok, record } = buildDataExport(ledger, opts);
  assert.equal(ok, true);
  assert.equal(record.revenueMinor, 0);
  assert.equal(record.cashReceivedNetMinor, 0);
  assert.equal(record.houseServed, 10);
  assert.equal(record.houseViewable, 8);
  assert.equal(record.houseClicked, 1);
  assert.deepEqual(Object.keys(record), [...DATA_EXPORT_FIELDS]);
});

test("export never carries notes or per-entry fields", () => {
  const ledger = createLedger({ entries: [house] });
  const json = dataExportJson(ledger, opts);
  assert.equal(json.ok, true);
  assert.ok(!json.text.includes("internal only"));
  assert.ok(!json.text.includes("entryId"));
  assert.ok(!json.text.includes("recordedBy"));
});

test("received cash exports net of fees; pending contributes 0", () => {
  const ledger = createLedger({ entries: [
    house,
    { entryId: "c1", month: "2026-12", date: "2026-12-20",
      kind: "cash_received", amountMinor: 5000, recordedBy: "hal",
      recordedAt: "2026-12-20" },
    { entryId: "f1", month: "2026-12", date: "2026-12-21",
      kind: "fee_refund_clawback", amountMinor: 1000, recordedBy: "hal",
      recordedAt: "2026-12-21" },
    { entryId: "p1", month: "2026-12", date: "2026-12-22",
      kind: "cash_received", amountMinor: 9999, status: "pending",
      recordedBy: "hal", recordedAt: "2026-12-22" },
  ] });
  const { record } = buildDataExport(ledger, opts);
  assert.equal(record.cashReceivedNetMinor, 4000);
  assert.equal(record.revenueMinor, 4000);
});

test("unverified entry refuses the whole export", () => {
  const ledger = createLedger({ entries: [
    house,
    { entryId: "u1", month: "2026-12", date: "2026-12-20",
      kind: "cash_received", amountMinor: 100, status: "unverified",
      recordedBy: "hal", recordedAt: "2026-12-20" },
  ] });
  assert.deepEqual(buildDataExport(ledger, opts),
    { ok: false, reason: "unverified_entries" });
  assert.equal(dataExportCsv(ledger, opts).ok, false);
});

test("out-of-pocket cap breach refuses the export", () => {
  const ledger = createLedger({ entries: [
    { entryId: "o1", month: "2026-12", date: "2026-12-20",
      kind: "out_of_pocket", amountMinor: 1001, recordedBy: "hal",
      recordedAt: "2026-12-20" },
  ] });
  assert.deepEqual(buildDataExport(ledger, opts),
    { ok: false, reason: "out_of_pocket_cap_breached" });
});

test("malformed month/asOf/ledger fail closed", () => {
  const ledger = createLedger({ entries: [house] });
  assert.equal(buildDataExport(ledger,
    { month: "2026-13", asOf: "2026-12-23" }).ok, false);
  assert.equal(buildDataExport(ledger,
    { month: "2026-12", asOf: "2026-02-30" }).ok, false);
  assert.equal(buildDataExport(null, opts).ok, false);
  assert.equal(buildDataExport({}, opts).ok, false);
});

test("csv is deterministic header plus one aggregate row", () => {
  const ledger = createLedger({ entries: [house] });
  const csv = dataExportCsv(ledger, opts);
  assert.equal(csv.ok, true);
  const lines = csv.text.trimEnd().split("\n");
  assert.equal(lines.length, 2);
  assert.equal(lines[0], DATA_EXPORT_FIELDS.join(","));
  assert.equal(lines[1].split(",").length, DATA_EXPORT_FIELDS.length);
  assert.equal(dataExportCsv(ledger, opts).text, csv.text);
});
