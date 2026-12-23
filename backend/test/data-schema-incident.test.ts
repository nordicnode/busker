// DATA schema/incident selective landing tests
// (nordicnode0011@gmail.com schema 45/45, incident 49/49 reported;
// no exact source HAL-side, not verbatim). Slug metadata and
// aggregate minutes only, fail-closed, inert.
import { test } from "node:test";
import assert from "node:assert/strict";
import { schemaDrift, incidentLifecycle } from "../src/data-schema-incident.ts";

const col = (name: string, type = "integer", nullable = false) =>
  ({ name, type, nullable });
const schema = (version = 13) => ({
  version,
  tables: [
    { name: "daily_rollup", columns: [col("day_id"), col("total", "real")] },
    { name: "ads_daily", columns: [col("day_id"), col("note", "text", true)] },
  ],
});

test("schema identical is ok, never applies", () => {
  const r = schemaDrift(schema(), schema());
  assert.equal(r?.status, "ok");
  assert.equal(r?.drift_count, 0);
  assert.equal(r?.requires_approval, false);
  assert.equal(r?.apply_authorized, false);
});

test("schema drift lists missing/extra/mismatched, sorted", () => {
  const observed = schema();
  observed.tables = [
    { name: "daily_rollup", columns: [col("day_id"), col("total", "text"), col("extra_col")] },
    { name: "surprise_table", columns: [col("day_id")] },
  ];
  const r = schemaDrift(schema(), observed);
  assert.equal(r?.status, "drift");
  assert.deepEqual(r?.missing_tables, ["ads_daily"]);
  assert.deepEqual(r?.extra_tables, ["surprise_table"]);
  assert.deepEqual(r?.extra_columns, ["daily_rollup.extra_col"]);
  assert.deepEqual(r?.mismatched_columns, ["daily_rollup.total"]);
  assert.equal(r?.requires_approval, true);
});

test("schema version backwards or column removal is destructive drift", () => {
  assert.equal(schemaDrift(schema(13), schema(12))?.status, "drift");
  assert.equal(schemaDrift(schema(13), schema(12))?.requires_approval, true);
  const observed = schema();
  observed.tables[0]!.columns = [col("day_id")];
  const r = schemaDrift(schema(), observed);
  assert.deepEqual(r?.missing_columns, ["daily_rollup.total"]);
  assert.equal(r?.requires_approval, true);
});

test("schema junk refused: sql, paths, dupes, bad types, extra keys", () => {
  assert.equal(schemaDrift(schema(), { version: 13, tables: [{ name: "x; DROP TABLE y", columns: [col("day_id")] }] }), null);
  assert.equal(schemaDrift(schema(), { version: 13, tables: [{ name: "../etc", columns: [col("day_id")] }] }), null);
  const dupe = schema(); dupe.tables.push(dupe.tables[0]!);
  assert.equal(schemaDrift(schema(), dupe), null);
  const badType = schema(); badType.tables[0]!.columns[0] = col("day_id", "varchar");
  assert.equal(schemaDrift(schema(), badType), null);
  assert.equal(schemaDrift({ ...schema(), prompt: "x" }, schema()), null);
  assert.equal(schemaDrift(schema(), null), null);
  assert.equal(schemaDrift(schema(0), schema()), null);
});

const incident = (events: [string, number][], over: object = {}) => ({
  kind: "pool_low", source: "pool", severity: "critical",
  events: events.map(([state, at_minute]) => ({ state, at_minute })),
  now_minute: 200, escalate_after_minutes: 30, ...over,
});

test("incident full lifecycle times ack and resolve", () => {
  const r = incidentLifecycle(incident(
    [["opened", 100], ["acknowledged", 110], ["mitigated", 130], ["resolved", 160]]));
  assert.equal(r?.status, "resolved");
  assert.equal(r?.open, false);
  assert.equal(r?.time_to_ack_minutes, 10);
  assert.equal(r?.time_to_resolve_minutes, 60);
  assert.equal(r?.escalate, false);
  assert.equal(r?.notification_authorized, false);
});

test("incident unacknowledged critical escalates after threshold", () => {
  const r = incidentLifecycle(incident([["opened", 100]]));
  assert.equal(r?.open, true);
  assert.equal(r?.age_minutes, 100);
  assert.equal(r?.escalate, true);
  const fresh = incidentLifecycle(incident([["opened", 190]]));
  assert.equal(fresh?.escalate, false);
  const warn = incidentLifecycle(incident([["opened", 100]], { severity: "warning" }));
  assert.equal(warn?.escalate, false);
});

test("incident reopen resets ack/resolve clocks and counts", () => {
  const r = incidentLifecycle(incident(
    [["opened", 0], ["acknowledged", 5], ["resolved", 50], ["opened", 80]]));
  assert.equal(r?.reopens, 1);
  assert.equal(r?.status, "opened");
  assert.equal(r?.time_to_ack_minutes, null);
  assert.equal(r?.time_to_resolve_minutes, null);
  assert.equal(r?.age_minutes, 120);
});

test("incident junk refused: bad transitions, rewound, future, identity", () => {
  assert.equal(incidentLifecycle(incident([["acknowledged", 0]])), null);
  assert.equal(incidentLifecycle(incident([["opened", 10], ["opened", 20]])), null);
  assert.equal(incidentLifecycle(incident([["opened", 20], ["acknowledged", 10]])), null);
  assert.equal(incidentLifecycle(incident([["opened", 300]])), null);
  assert.equal(incidentLifecycle(incident([["opened", 0]], { kind: "user@example.com" })), null);
  assert.equal(incidentLifecycle({ ...incident([["opened", 0]]), prompt: "x" }), null);
  assert.equal(incidentLifecycle(incident([])), null);
  assert.equal(incidentLifecycle(null), null);
});
