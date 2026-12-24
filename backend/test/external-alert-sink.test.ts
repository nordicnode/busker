import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  alertSinkConfigView,
  alertsFromPoolStatus,
  createD1AlertStore,
  createWebhookAlertSink,
  validateExternalAlert,
  type Alert,
} from "../src/alerts.ts";

// External alert sink e2e: ALERT_WEBHOOK_URL unset = inert;
// set to a public https URL, D1 alert transitions (pool /
// cache / provider-cap observes and one-shot raises) deliver
// one allowlisted POST each. Repeat observes never re-send,
// junk URLs/alerts send nothing, delivery failure never
// resolves or unblocks the durable alert. Migrations
// 0010+0011 applied verbatim to node:sqlite (D1 engine family).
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

const poolWarn = (): Alert[] => alertsFromPoolStatus({
  daily_pool_micro_usd: 100_000, daily_cap_micro_usd: 100_000,
  settled_micro_usd: 85_000, reserved_micro_usd: 0,
})!;
const capAlert = (severity: "warning" | "critical"): Alert => ({
  kind: "provider_cap_exceeded", severity,
  source: "provider_deepseek", scope: "deepseek",
  payload: { used_micro_usd: 10, cap_micro_usd: 10 },
});

test("sink config: unset inert, junk invalid, URL never echoed", () => {
  assert.deepEqual(alertSinkConfigView(undefined), {
    external_sink_wired: true, delivery_enabled: false,
    configured: false, invalid: false, inert_default: true,
    transitions_only: true,
  });
  for (const bad of ["", "http://hooks.example/x", "not a url", 5, null]) {
    const view = alertSinkConfigView(bad);
    assert.equal(view.delivery_enabled, false, String(bad));
    assert.equal(view.configured, false, String(bad));
  }
  assert.equal(alertSinkConfigView("http://hooks.example/x").invalid, true);
  const secret = "https://hooks.example/services/T000/B000/secret-token";
  const view = alertSinkConfigView(secret);
  assert.equal(view.delivery_enabled, true);
  assert.equal(JSON.stringify(view).includes("secret-token"), false);
  assert.equal(JSON.stringify(view).includes("hooks.example"), false);
});

test("sink URL: public https only, private/reserved refused whole", () => {
  for (const bad of [
    "https://localhost/x", "https://a.localhost/x",
    "https://box.local/x", "https://svc.internal/x",
    "https://127.0.0.1/x", "https://10.0.0.5/x",
    "https://172.16.0.1/x", "https://192.168.1.1/x",
    "https://169.254.169.254/latest", "https://100.64.0.1/x",
    "https://[::1]/x", "https://[fe80::1]/x", "https://[fd00::1]/x",
    "https://u:p@hooks.example/x", "https://hooks.example/x#frag",
    "https://nodot/x", "https://hooks.example:99999/x",
  ]) {
    assert.equal(createWebhookAlertSink(bad), null, bad);
    assert.equal(alertSinkConfigView(bad).invalid, true, bad);
  }
  assert.ok(createWebhookAlertSink("https://hooks.example/x"));
  assert.ok(createWebhookAlertSink("https://8.8.8.8/x"));
  assert.ok(createWebhookAlertSink("https://[2606:4700:4700::1111]/x"));
  // Junk timeout bound = no sink, never unbounded.
  assert.equal(createWebhookAlertSink(
    "https://hooks.example/x", fetch, { timeoutMs: 60_000 }), null);
  assert.equal(createWebhookAlertSink(
    "https://hooks.example/x", fetch, { timeoutMs: 0 }), null);
});

test("sink body: allowlisted alert only, junk sends nothing", async () => {
  const posted: { url: string; init: RequestInit }[] = [];
  const sink = createWebhookAlertSink(
    "https://hooks.example/busker",
    (async (url: string, init: RequestInit) => {
      posted.push({ url, init });
      return new Response("ok");
    }) as unknown as typeof fetch)!;
  await sink(poolWarn()[0]!);
  assert.equal(posted.length, 1);
  assert.equal(posted[0]!.init.redirect, "manual");
  const body = JSON.parse(String(posted[0]!.init.body));
  assert.deepEqual(Object.keys(body).sort(),
    ["kind", "payload", "scope", "service", "severity", "source"]);
  assert.equal(body.kind, "pool_threshold_80");
  for (const junk of [
    { ...poolWarn()[0], payload: { prompt: "secret code" } },
    { ...poolWarn()[0], payload: { used_micro_usd: -1 } },
    { ...poolWarn()[0], payload: { used_micro_usd: 1.5 } },
    { ...poolWarn()[0], extra: "x" },
    { ...poolWarn()[0], source: "evil" },
    { ...poolWarn()[0], scope: "../etc" },
    null, "alert",
  ]) {
    assert.equal(validateExternalAlert(junk), null);
    await assert.rejects(
      () => sink(junk as Alert), /alert_sink_refused/);
  }
  assert.equal(posted.length, 1);
});

test("sink failure/hang: bounded, generic, no URL leaked", async () => {
  const failing = createWebhookAlertSink(
    "https://hooks.example/secret-token",
    (async () => new Response("no", { status: 500 })) as
      unknown as typeof fetch)!;
  await assert.rejects(
    () => failing(poolWarn()[0]!),
    (e: Error) => /alert webhook 500/.test(e.message) &&
      !e.message.includes("secret-token"));
  const hanging = createWebhookAlertSink(
    "https://hooks.example/x",
    ((_url: string, init: RequestInit) => new Promise(
      (_resolve, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(new Error("aborted https://hooks.example/x")));
      })) as unknown as typeof fetch,
    { timeoutMs: 20 })!;
  await assert.rejects(
    () => hanging(poolWarn()[0]!),
    (e: Error) => e.message === "alert_sink_failed");
});

test("D1 e2e: transitions only, reactivation re-sends + re-blocks", { skip }, async () => {
  const { db } = freshDb();
  const sent: Alert[] = [];
  let now = 1_000;
  const store = createD1AlertStore(db, () => now, {
    sink: async (a) => { sent.push(a); },
  });
  // New pool warning delivers once; repeat observes are silent.
  await store.observe("pool_status", poolWarn());
  now += 1_000;
  await store.observe("pool_status", poolWarn());
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.kind, "pool_threshold_80");
  // Resolve, then reappear: a fresh transition delivers again.
  await store.observe("pool_status", []);
  now += 1_000;
  await store.observe("pool_status", poolWarn());
  assert.equal(sent.length, 2);
  // Escalation warning -> critical delivers; ack unblocks;
  // resolve + reappear clears the ack and blocks again.
  await store.observe("provider_deepseek", [capAlert("warning")]);
  assert.equal(sent.length, 3);
  assert.equal(await store.paidGateBlocked(), false);
  now += 1_000;
  await store.observe("provider_deepseek", [capAlert("critical")]);
  assert.equal(sent.length, 4);
  assert.equal(await store.paidGateBlocked(), true);
  const key = "provider_deepseek:provider_cap_exceeded:deepseek";
  assert.equal(await store.ack(key, "hal", "seen"), true);
  assert.equal(await store.paidGateBlocked(), false);
  await store.observe("provider_deepseek", []);
  now += 1_000;
  await store.observe("provider_deepseek", [capAlert("critical")]);
  assert.equal(sent.length, 5);
  assert.equal(await store.paidGateBlocked(), true);
  // Null observe reconciles and sends nothing.
  await store.observe("provider_deepseek", null);
  assert.equal(sent.length, 5);
});

test("D1 e2e: sink failure keeps durable alert + paid gate", { skip }, async () => {
  const { db } = freshDb();
  const store = createD1AlertStore(db, () => 1_000, {
    sink: async () => { throw new Error("down"); },
  });
  await assert.rejects(
    () => store.observe("provider_deepseek", [capAlert("critical")]),
    /alert_sink_failed/);
  assert.equal(await store.paidGateBlocked(), true);
});

test("D1 raise: sink once on creation, replay silent, junk sink refused", { skip }, async () => {
  const { db } = freshDb();
  const sent: Alert[] = [];
  const store = createD1AlertStore(db, () => 1_000, {
    sink: async (a) => { sent.push(a); },
  });
  const alert: Alert = {
    kind: "provider_over_cap", severity: "critical",
    source: "provider", scope: "req-res-1",
    payload: { request_id: "res-1", overage_micro_usd: 5 },
  };
  assert.equal(await store.raise(alert), true);
  assert.equal(await store.raise(alert), false);
  assert.equal(sent.length, 1);
  assert.throws(
    () => createD1AlertStore(db, () => 1_000,
      { sink: "x" as never }),
    /alert_bad_sink/);
  // Inert default: no sink option, observe/raise still work.
  const bare = createD1AlertStore(db, () => 2_000);
  await bare.observe("pool_status", poolWarn());
});

test("index wiring: routeDeps sink + config view, over-cap not doubled", () => {
  const src = readFileSync(
    import.meta.url.replace("file://", "").replace(
      /test\/[^/]+$/, "src/index.ts"),
    "utf8");
  assert.match(src, /sink: createWebhookAlertSink\(env\.ALERT_WEBHOOK_URL\)/);
  assert.match(src, /alerts: alertSinkConfigView\(env\.ALERT_WEBHOOK_URL\)/);
  assert.match(src, /notify: createWebhookAlertSink\(env\.ALERT_WEBHOOK_URL\)/);
});
