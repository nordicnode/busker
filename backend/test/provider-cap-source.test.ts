import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createD1AlertStore } from "../src/alerts.ts";
import {
  createD1PrepaidStore,
  parsePrepaidCaps,
} from "../src/prepaid.ts";
import {
  buildProviderCapSnapshot,
  createProviderCapObserver,
  providerCapConfigView,
  readMonthSpentUsdMicros,
} from "../src/provider-cap-source.ts";

// Provider-cap caller/source e2e: real D1 alert store + prepaid
// store + usage_ledger aggregate (migrations verbatim on
// node:sqlite). Cap = min(monthly cap, usable prepaid net),
// spent = month-to-date settled cost>0, reserved = live holds.
// Thresholds fire, exceeded blocks the paid gate, healthy
// resolves only its own provider, junk/hung reads observe
// nothing and never resolve a standing critical.
let DatabaseSync: typeof import("node:sqlite").DatabaseSync | null = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch { /* older Node: sqlite tests skip */ }
const skip = DatabaseSync ? false : "node:sqlite unavailable (Node < 22.5)";

const mig = (name: string) => readFileSync(
  import.meta.url.replace("file://", "").replace(
    /test\/[^/]+$/, `migrations/${name}`),
  "utf8");

function freshDb() {
  const sqlite = new DatabaseSync!(":memory:");
  sqlite.exec(mig("0001_init.sql"));
  sqlite.exec(mig("0009_provider_prepaid.sql"));
  sqlite.exec(mig("0010_alert_state.sql"));
  sqlite.exec(mig("0011_alert_provider_sources.sql"));
  const db = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          return {
            async first<T>() {
              const row = sqlite.prepare(sql).get(
                ...(values as never[])) as
                Record<string, unknown> | undefined;
              return (row ? { ...row } : null) as T | null;
            },
            async all<T>() {
              const rows = sqlite.prepare(sql).all(
                ...(values as never[])) as Record<string, unknown>[];
              return { results: rows.map((r) => ({ ...r })) as T[] };
            },
            async run() {
              const r = sqlite.prepare(sql).run(...(values as never[]));
              return { meta: { changes: Number(r.changes) } };
            },
          };
        },
      };
    },
  };
  return { sqlite, db: db as never };
}

function topup(sqlite: { prepare(sql: string): { run(...v: unknown[]): unknown } }, amount: number) {
  sqlite.prepare(
    `INSERT INTO provider_prepaid_topups
       (topup_id, kind, amount_usd_micros, auto_recharge,
        evidence_ref, writer_id, confirmer_id, created_at_ms)
     VALUES ('t1', 'topup', ?, 0, 'ev1', 'hal', 'mikey', 1)`,
  ).run(amount);
}

function usage(
  sqlite: { prepare(sql: string): { run(...v: unknown[]): unknown } },
  id: string, ts: string, cost: number,
) {
  sqlite.prepare(
    `INSERT INTO usage_ledger
       (id, user_id, ts, route, model, input_tokens,
        cached_input_tokens, output_tokens, cost_usd_micros)
     VALUES (?, 'u1', ?, 'default', 'deepseek-chat', 10, 0, 1, ?)`,
  ).run(id, ts, cost);
}

function observer(
  db: never, providerId = "deepseek", env: Record<string, string> = {},
) {
  return createProviderCapObserver({
    alerts: createD1AlertStore(db),
    db,
    prepaidStore: createD1PrepaidStore(db),
    caps: parsePrepaidCaps(env),
    providerId,
  });
}

test("snapshot: cap is min(monthly, prepaid), frozen/invalid = $0, junk null", () => {
  const rows = [{
    kind: "topup" as const, amountUsdMicros: 400_000,
    autoRecharge: false, evidenceRef: "ev", writerId: "hal",
    confirmerId: "mikey",
  }];
  const base = {
    providerId: "deepseek",
    caps: parsePrepaidCaps({ PREPAID_MONTHLY_CAP_USD_MICROS: "300000" }),
    prepaidRows: rows,
    monthSpentUsdMicros: 10,
    reservedUsdMicros: 5,
    day: "2026-12-23",
  };
  assert.equal(buildProviderCapSnapshot(base)?.cap_micro_usd, 300_000);
  assert.equal(buildProviderCapSnapshot({
    ...base, caps: parsePrepaidCaps({}),
  })?.cap_micro_usd, 400_000);
  // Invalid caps collapse to $0, never clamp upward.
  assert.equal(buildProviderCapSnapshot({
    ...base,
    caps: parsePrepaidCaps({ PREPAID_MONTHLY_CAP_USD_MICROS: "99999999" }),
  })?.cap_micro_usd, 0);
  // Frozen prepaid (auto-recharge row) collapses to $0.
  assert.equal(buildProviderCapSnapshot({
    ...base,
    prepaidRows: [{ ...rows[0], autoRecharge: true }],
  })?.cap_micro_usd, 0);
  assert.equal(buildProviderCapSnapshot({
    ...base, providerId: "openai",
  }), null);
  assert.equal(buildProviderCapSnapshot({
    ...base, monthSpentUsdMicros: -1,
  }), null);
  assert.equal(buildProviderCapSnapshot({
    ...base, day: "2026-02-30",
  }), null);
});

test("month spent: settled cost>0 this month only, junk throws", { skip }, async () => {
  const { sqlite, db } = freshDb();
  usage(sqlite, "a", "2026-12-01T00:00:00Z", 100);
  usage(sqlite, "b", "2026-12-23T10:00:00Z", 250);
  usage(sqlite, "promo", "2026-12-23T10:00:00Z", 0);
  usage(sqlite, "nov", "2026-11-30T23:59:59Z", 999);
  usage(sqlite, "jan", "2027-01-01T00:00:00Z", 999);
  assert.equal(await readMonthSpentUsdMicros(db, "2026-12-23"), 350);
  await assert.rejects(readMonthSpentUsdMicros(db, "junk"));
  const junkDb = {
    prepare: () => ({
      bind: () => ({
        first: async () => ({ spent: -5, rows: 1 }),
      }),
    }),
  };
  await assert.rejects(
    readMonthSpentUsdMicros(junkDb as never, "2026-12-23"));
});

test("e2e thresholds, exceeded blocks gate, healthy resolves own provider", { skip }, async () => {
  const { sqlite, db } = freshDb();
  topup(sqlite, 100_000);
  usage(sqlite, "a", "2026-12-10T00:00:00Z", 79_999);
  const alerts = createD1AlertStore(db);
  const port = createProviderCapObserver({
    alerts, db, prepaidStore: createD1PrepaidStore(db),
    caps: parsePrepaidCaps({}), providerId: "deepseek",
  });
  // 79.999% silent.
  let v = await port.observe({ day: "2026-12-23", reservedUsdMicros: 0 });
  assert.equal(v.ok, true);
  assert.deepEqual(v.alerts, []);
  // Reserved holds push over 80%: warning, gate open.
  v = await port.observe({ day: "2026-12-23", reservedUsdMicros: 1 });
  assert.equal(v.alerts?.[0]?.kind, "provider_cap_threshold_80");
  assert.equal(v.alerts?.[0]?.source, "provider_deepseek");
  assert.equal(await alerts.paidGateBlocked(), false);
  // Spent past cap: critical, gate blocked.
  usage(sqlite, "b", "2026-12-23T00:00:00Z", 30_000);
  v = await port.observe({ day: "2026-12-23", reservedUsdMicros: 0 });
  assert.equal(v.alerts?.[0]?.kind, "provider_cap_exceeded");
  assert.equal(await alerts.paidGateBlocked(), true);
  // A healthy fireworks observe never resolves deepseek.
  sqlite.prepare(
    `INSERT INTO provider_prepaid_topups
       (topup_id, kind, amount_usd_micros, auto_recharge,
        evidence_ref, writer_id, confirmer_id, created_at_ms)
     VALUES ('t2', 'topup', 900000, 0, 'ev2', 'hal', 'mikey', 2)`,
  ).run();
  const fw = observer(db, "fireworks");
  v = await fw.observe({ day: "2026-12-23", reservedUsdMicros: 0 });
  assert.deepEqual(v.alerts, []);
  // Deepseek's standing critical is untouched by fireworks.
  assert.equal(await alerts.paidGateBlocked(), true);
});

test("e2e empty prepaid = cap $0 critical; topup + healthy resolves", { skip }, async () => {
  const { sqlite, db } = freshDb();
  const alerts = createD1AlertStore(db);
  const port = createProviderCapObserver({
    alerts, db, prepaidStore: createD1PrepaidStore(db),
    caps: parsePrepaidCaps({}), providerId: "fireworks",
  });
  const v = await port.observe({ day: "2026-12-23", reservedUsdMicros: 0 });
  assert.equal(v.alerts?.[0]?.kind, "provider_cap_exceeded");
  assert.equal(v.alerts?.[0]?.payload.cap_micro_usd, 0);
  assert.equal(await alerts.paidGateBlocked(), true);
  topup(sqlite, 500_000);
  const v2 = await port.observe({ day: "2026-12-23", reservedUsdMicros: 0 });
  assert.deepEqual(v2.alerts, []);
  assert.equal(await alerts.paidGateBlocked(), false);
});

test("broken/hung source observes nothing, standing critical survives", { skip }, async () => {
  const { sqlite, db } = freshDb();
  const alerts = createD1AlertStore(db);
  const port = createProviderCapObserver({
    alerts, db, prepaidStore: createD1PrepaidStore(db),
    caps: parsePrepaidCaps({}), providerId: "deepseek",
  });
  await port.observe({ day: "2026-12-23", reservedUsdMicros: 0 });
  assert.equal(await alerts.paidGateBlocked(), true);
  const broken = createProviderCapObserver({
    alerts,
    db: {
      prepare: () => ({
        bind: () => ({
          first: () => new Promise(() => undefined),
        }),
      }),
    } as never,
    prepaidStore: createD1PrepaidStore(db),
    caps: parsePrepaidCaps({}),
    providerId: "deepseek",
    opTimeoutMs: 20,
  });
  const v = await broken.observe({ day: "2026-12-23", reservedUsdMicros: 0 });
  assert.equal(v.ok, false);
  assert.equal(v.status, 503);
  assert.equal(await alerts.paidGateBlocked(), true);
  // Unsupported provider: no observe, no resolve.
  const other = observer(db, "openai");
  const v2 = await other.observe({ day: "2026-12-23", reservedUsdMicros: 0 });
  assert.equal(v2.ok, false);
  assert.equal(await alerts.paidGateBlocked(), true);
  assert.equal(sqlite.prepare(
    "SELECT COUNT(*) AS n FROM alert_state WHERE resolved_at_ms IS NULL",
  ).get()?.n, 1);
});

test("config view: wired only real + supported + configured", () => {
  assert.equal(providerCapConfigView(
    { BUSKER_REAL_PROVIDER: "1", BUSKER_PROVIDER_ID: "deepseek" }, true,
  ).wired, true);
  assert.equal(providerCapConfigView(
    { BUSKER_REAL_PROVIDER: "1", BUSKER_PROVIDER_ID: "deepseek" }, false,
  ).wired, false);
  assert.equal(providerCapConfigView(
    { BUSKER_PROVIDER_ID: "deepseek" }, true,
  ).wired, false);
  assert.equal(providerCapConfigView(
    { BUSKER_REAL_PROVIDER: "1", BUSKER_PROVIDER_ID: "openai" }, true,
  ).provider, null);
});

test("index/routes wiring scan: caller present, conditional, config", () => {
  const read = (rel: string) => readFileSync(
    import.meta.url.replace("file://", "").replace(
      /test\/[^/]+$/, rel), "utf8");
  const index = read("src/index.ts");
  assert.match(index, /createProviderCapObserver\(/);
  assert.match(index, /provider_cap: providerCapConfigView\(/);
  const routes = read("src/routes.ts");
  assert.match(routes, /providerCap\?: ProviderCapPort/);
  assert.match(routes, /providerCap\.observe\.call/);
});
