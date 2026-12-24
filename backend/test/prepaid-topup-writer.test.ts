import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  authorizePrepaid,
  createD1PrepaidStore,
  createPrepaidAdmission,
  evaluatePrepaid,
  parsePrepaidCaps,
} from "../src/prepaid.ts";
import {
  createD1PrepaidTopupWriter,
  handlePrepaidTopup,
  prepaidTopupConfigView,
  validatePrepaidTopup,
  type PrepaidTopupDeps,
} from "../src/prepaid-topup.ts";

// node:sqlite is the same engine family as D1; migration 0009 is
// applied verbatim so CHECK constraints are exercised for real.
// Its active-Free index needs a users table stub first.
let DatabaseSync: typeof import("node:sqlite").DatabaseSync | null = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch { /* older Node: sqlite tests skip */ }
const skip = DatabaseSync ? false : "node:sqlite unavailable (Node < 22.5)";

const NOW = 1_800_000_000_000;
const MIGRATION = readFileSync(
  import.meta.url.replace("file://", "").replace(
    /test\/[^/]+$/, "migrations/0009_provider_prepaid.sql"),
  "utf8");
const topup = (over: Record<string, unknown> = {}) => ({
  topup_id: "topup-1", kind: "topup", amount_usd_micros: 500_000,
  evidence_ref: "receipt-1", writer_id: "operator-a",
  created_at_ms: NOW - 1000, ...over,
});

function freshDb() {
  const sqlite = new DatabaseSync!(":memory:");
  sqlite.exec(
    "CREATE TABLE users (tier TEXT, last_seen_at INTEGER);" + MIGRATION);
  const db = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          return {
            async first<T>() {
              const row = sqlite.prepare(sql).get(
                ...(values as never[])) as Record<string, unknown> | undefined;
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

test("topup validation: auto/payment/extra/backdated refused", () => {
  assert.ok(validatePrepaidTopup(topup(), NOW));
  assert.equal(validatePrepaidTopup(
    topup({ auto_recharge: true }), NOW), null);
  assert.equal(validatePrepaidTopup(
    topup({ auto_recharge: false }), NOW), null);
  assert.equal(validatePrepaidTopup(topup({ card: "x" }), NOW), null);
  assert.equal(validatePrepaidTopup(topup({ kind: "refund" }), NOW), null);
  assert.equal(validatePrepaidTopup(
    topup({ amount_usd_micros: 0 }), NOW), null);
  assert.equal(validatePrepaidTopup(
    topup({ amount_usd_micros: 10_000_001 }), NOW), null);
  assert.equal(validatePrepaidTopup(
    topup({ amount_usd_micros: 1.5 }), NOW), null);
  assert.equal(validatePrepaidTopup(
    topup({ evidence_ref: "bad ref!" }), NOW), null);
  assert.equal(validatePrepaidTopup(
    topup({ confirmer_id: "operator-a" }), NOW), null);
  assert.equal(validatePrepaidTopup(
    topup({ created_at_ms: NOW - 8 * 86_400_000 }), NOW), null);
  assert.equal(validatePrepaidTopup(
    topup({ created_at_ms: NOW + 3_600_000 }), NOW), null);
  const missing = topup() as Record<string, unknown>;
  delete missing.evidence_ref;
  assert.equal(validatePrepaidTopup(missing, NOW), null);
  assert.equal(validatePrepaidTopup(null, NOW), null);
  const evil = topup();
  Object.defineProperty(evil, "kind", {
    enumerable: true, get() { throw new Error("boom"); },
  });
  assert.equal(validatePrepaidTopup(evil, NOW), null);
});

test("writer e2e: topup lands, admission reads it, replay idempotent",
  { skip }, async () => {
    const { sqlite, db } = freshDb();
    const writer = createD1PrepaidTopupWriter(db);
    // Empty table: admission refuses before any topup exists.
    const admission = createPrepaidAdmission(
      createD1PrepaidStore(db), parsePrepaidCaps({}));
    assert.equal((await admission.authorize({
      poolUsdMicros: 50_000, requestedUsdMicros: 50_000,
    })).allowed, false);
    const first = await writer.record(topup(), NOW);
    assert.deepEqual(first, {
      outcome: "recorded", recorded: true, spend_authority: false,
    });
    const rows = await createD1PrepaidStore(db).listRows();
    assert.equal(evaluatePrepaid(rows).usableUsdMicros, 500_000);
    assert.deepEqual(await admission.authorize({
      poolUsdMicros: 50_000, requestedUsdMicros: 50_000,
    }), { allowed: true, maxUsdMicros: 50_000 });
    // Exact replay: already_recorded, still exactly one row.
    assert.equal((await writer.record(topup(), NOW)).outcome,
      "already_recorded");
    const count = sqlite.prepare(
      "SELECT COUNT(*) AS n FROM provider_prepaid_topups")
      .get() as { n: number };
    assert.equal(count.n, 1);
    // Same id, different terms: conflict, row untouched.
    assert.equal((await writer.record(
      topup({ amount_usd_micros: 400_000 }), NOW)).outcome, "conflict");
    assert.equal(evaluatePrepaid(
      await createD1PrepaidStore(db).listRows()).netUsdMicros, 500_000);
    // Auto-recharge never reaches SQL.
    assert.equal((await writer.record(topup({
      topup_id: "topup-2", auto_recharge: true,
    }), NOW)).outcome, "invalid");
  });

test("writer: dual control, $10 cap, clawback floor refused not clamped",
  { skip }, async () => {
    const { db } = freshDb();
    const writer = createD1PrepaidTopupWriter(db);
    // >= $1 cumulative without a distinct confirmer: refused.
    assert.equal((await writer.record(
      topup({ amount_usd_micros: 1_000_000 }), NOW)).outcome, "refused");
    // Splitting evades nothing: second topup crossing $1 refused
    // without confirmer, recorded with one.
    assert.equal((await writer.record(
      topup({ amount_usd_micros: 600_000 }), NOW)).outcome, "recorded");
    assert.equal((await writer.record(topup({
      topup_id: "topup-2", amount_usd_micros: 600_000,
      created_at_ms: NOW - 500,
    }), NOW)).outcome, "refused");
    assert.equal((await writer.record(topup({
      topup_id: "topup-2", amount_usd_micros: 600_000,
      confirmer_id: "operator-b", created_at_ms: NOW - 500,
    }), NOW)).outcome, "recorded");
    // Over the $10 cumulative cap: refused whole, net unchanged.
    assert.equal((await writer.record(topup({
      topup_id: "topup-3", amount_usd_micros: 9_000_000,
      confirmer_id: "operator-b", created_at_ms: NOW - 400,
    }), NOW)).outcome, "refused");
    // Clawback within net records; below $0 refused.
    assert.equal((await writer.record(topup({
      topup_id: "claw-1", kind: "clawback",
      amount_usd_micros: 200_000, created_at_ms: NOW - 300,
    }), NOW)).outcome, "recorded");
    assert.equal((await writer.record(topup({
      topup_id: "claw-2", kind: "clawback",
      amount_usd_micros: 2_000_000, created_at_ms: NOW - 200,
    }), NOW)).outcome, "refused");
    const rows = await createD1PrepaidStore(db).listRows();
    assert.equal(evaluatePrepaid(rows).netUsdMicros, 1_000_000);
    assert.equal(evaluatePrepaid(rows).frozen, false);
    assert.equal(authorizePrepaid({
      rows, caps: parsePrepaidCaps({}),
      poolUsdMicros: 50_000, requestedUsdMicros: 50_000,
    }).allowed, true);
  });

test("writer: frozen existing record refuses new rows",
  { skip }, async () => {
    const { sqlite, db } = freshDb();
    // A directly-inserted >= $1 topup with no confirmer freezes
    // the evaluator; the writer must not add to a frozen record.
    sqlite.prepare(
      "INSERT INTO provider_prepaid_topups VALUES" +
      " ('bad-1', 'topup', 2000000, 0, 'receipt-x', 'operator-a'," +
      " NULL, ?)").run(NOW - 2000);
    const writer = createD1PrepaidTopupWriter(db);
    assert.equal((await writer.record(topup(), NOW)).outcome, "frozen");
    const count = sqlite.prepare(
      "SELECT COUNT(*) AS n FROM provider_prepaid_topups")
      .get() as { n: number };
    assert.equal(count.n, 1);
  });

function deps(over: Partial<PrepaidTopupDeps> = {}): PrepaidTopupDeps {
  return {
    writer: {
      record: async () => {
        throw new Error("writer must never be called while inert");
      },
    },
    authenticate: async () => ({ sub: "operator-a" }),
    loadKillSwitch: async () => ({ paused: false }),
    nowMs: () => NOW,
    ...over,
  };
}
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://x/v1/prepaid/topup", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("handler inert e2e: preview 501, writer uncalled, nothing stored",
  { skip }, async () => {
    const { sqlite } = freshDb();
    const res = await handlePrepaidTopup(post(topup()), deps());
    assert.equal(res.status, 501);
    const body = await res.json() as Record<string, unknown>;
    assert.equal(body.error, "prepaid_topup_writer_disabled");
    assert.equal(body.recorded, false);
    assert.equal(body.stored, false);
    assert.equal(body.writer_enabled, false);
    assert.equal(body.auto_recharge, false);
    assert.equal(body.spend_authority, false);
    assert.deepEqual(body.preview, {
      kind: "topup", amount_usd_micros: 500_000,
    });
    assert.ok(!JSON.stringify(body).includes("receipt-1"));
    assert.ok(!JSON.stringify(body).includes("topup-1"));
    const count = sqlite.prepare(
      "SELECT COUNT(*) AS n FROM provider_prepaid_topups")
      .get() as { n: number };
    assert.equal(count.n, 0);
  });

test("handler guards: method/query/ct/paused/auth/other-writer/no echo",
  async () => {
    assert.equal((await handlePrepaidTopup(
      new Request("https://x/v1/prepaid/topup"), deps())).status, 405);
    assert.equal((await handlePrepaidTopup(
      new Request("https://x/v1/prepaid/topup?x=1",
        { method: "POST" }), deps())).status, 400);
    assert.equal((await handlePrepaidTopup(
      post(topup(), { "content-type": "text/plain" }), deps())).status, 415);
    assert.equal((await handlePrepaidTopup(post(topup()), deps({
      loadKillSwitch: async () => ({ paused: true }),
    }))).status, 503);
    assert.equal((await handlePrepaidTopup(post(topup()), deps({
      loadKillSwitch: async () => { throw new Error("kv"); },
    }))).status, 503);
    const unauth = await handlePrepaidTopup(post(topup()), deps({
      authenticate: async () =>
        new Response(JSON.stringify({ error: "unauthorized" }),
          { status: 401 }),
    }));
    assert.equal(unauth.status, 401);
    const other = await handlePrepaidTopup(
      post(topup({ writer_id: "victim-9" })), deps());
    assert.equal(other.status, 403);
    assert.ok(!(await other.text()).includes("victim-9"));
    const card = await handlePrepaidTopup(
      post({ ...topup(), card: "4242-secret" }), deps());
    assert.equal(card.status, 400);
    assert.ok(!(await card.text()).includes("4242-secret"));
    assert.equal((await handlePrepaidTopup(
      post("x".repeat(2000)), deps())).status, 413);
    assert.equal((await handlePrepaidTopup(
      post("{nope"), deps())).status, 400);
  });

test("config view: writer disabled, caps named, no spend authority", () => {
  assert.deepEqual(prepaidTopupConfigView(), {
    topup_route: "/v1/prepaid/topup",
    writer_enabled: false,
    topup_authorized: false,
    auto_recharge: false,
    payment_available: false,
    spend_authority: false,
    daily_cap_usd_micros: 1_000_000,
    monthly_cap_usd_micros: 10_000_000,
    dual_control_threshold_usd_micros: 1_000_000,
  });
});

test("index wiring: route + config descriptor present, hard-disabled", () => {
  const index = readFileSync(
    import.meta.url.replace("file://", "").replace(
      /test\/[^/]+$/, "src/index.ts"), "utf8");
  assert.ok(index.includes('"/v1/prepaid/topup"'));
  assert.ok(index.includes("prepaid_topup: prepaidTopupConfigView()"));
  assert.ok(index.includes("createD1PrepaidTopupWriter(env.DB)"));
});
