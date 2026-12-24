import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  createD1EntitlementStore,
  handleEntitlementStatus,
  resolveEntitlement,
} from "../src/entitlement.ts";
import {
  createD1EntitlementGrantWriter,
  entitlementGrantConfigView,
  handleEntitlementGrant,
  validateEntitlementGrant,
  type EntitlementGrantDeps,
} from "../src/entitlement-grant.ts";

// node:sqlite is the same engine family as D1; migration 0008 is
// applied verbatim so CHECK constraints are exercised for real.
let DatabaseSync: typeof import("node:sqlite").DatabaseSync | null = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch { /* older Node: sqlite tests skip */ }
const skip = DatabaseSync ? false : "node:sqlite unavailable (Node < 22.5)";

const NOW = 1_800_000_000;
const MIGRATION = readFileSync(
  import.meta.url.replace("file://", "").replace(
    /test\/[^/]+$/, "migrations/0008_entitlement_ledger.sql"),
  "utf8");
const grant = (over: Record<string, unknown> = {}) => ({
  user_id: "u1", source: "operator_comp", grant_ref: "grant-1",
  starts_at: NOW - 10, expires_at: NOW + 86_400, ...over,
});

function freshDb() {
  const sqlite = new DatabaseSync!(":memory:");
  sqlite.exec(MIGRATION);
  // Minimal D1 shim over node:sqlite.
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

test("grant validation: payment/extra/backdated/indefinite refused", () => {
  assert.ok(validateEntitlementGrant(grant(), NOW));
  assert.equal(validateEntitlementGrant(grant({ source: "payment" }), NOW), null);
  assert.equal(validateEntitlementGrant(grant({ card: "x" }), NOW), null);
  assert.equal(validateEntitlementGrant(grant({ grant_ref: "bad ref!" }), NOW), null);
  assert.equal(validateEntitlementGrant(grant({ user_id: "u 1" }), NOW), null);
  assert.equal(validateEntitlementGrant(
    grant({ starts_at: NOW - 86_401 }), NOW), null);
  assert.equal(validateEntitlementGrant(
    grant({ expires_at: NOW - 10 }), NOW), null);
  assert.equal(validateEntitlementGrant(
    grant({ expires_at: NOW + 367 * 86_400 }), NOW), null);
  assert.equal(validateEntitlementGrant(grant({ expires_at: null }), NOW), null);
  assert.equal(validateEntitlementGrant(null, NOW), null);
  const evil = grant();
  Object.defineProperty(evil, "source", {
    enumerable: true, get() { throw new Error("boom"); },
  });
  assert.equal(validateEntitlementGrant(evil, NOW), null);
});

test("writer e2e: grant lands, status resolves plus, replay idempotent",
  { skip }, async () => {
    const { sqlite, db } = freshDb();
    const writer = createD1EntitlementGrantWriter(db);
    const first = await writer.grant(grant(), NOW);
    assert.deepEqual(first, {
      outcome: "granted", granted: true, spend_authority: false,
    });
    const store = createD1EntitlementStore(db);
    const row = await store.findByUserId("u1");
    assert.equal(resolveEntitlement(row, "u1", NOW).plan, "plus");
    assert.equal(resolveEntitlement(row, "u1", NOW).spend_authority, false);
    const status = await handleEntitlementStatus(
      new Request("https://x/v1/entitlement/status"), {
        store, authenticate: async () => ({ sub: "u1" }),
        loadKillSwitch: async () => ({ paused: false }),
        nowSeconds: () => NOW,
      });
    assert.equal(status.status, 200);
    assert.equal(((await status.json()) as { badge: string }).badge, "[Plus]");
    // Exact replay: already_granted, still exactly one row.
    assert.equal((await writer.grant(grant(), NOW)).outcome, "already_granted");
    const count = sqlite.prepare(
      "SELECT COUNT(*) AS n FROM entitlements").get() as { n: number };
    assert.equal(count.n, 1);
    // Same ref, different terms: conflict, row untouched.
    assert.equal((await writer.grant(
      grant({ expires_at: NOW + 172_800 }), NOW)).outcome, "conflict");
    assert.equal((await store.findByUserId("u1"))?.expires_at, NOW + 86_400);
    // New ref over an active grant: conflict, never silent overwrite.
    assert.equal((await writer.grant(
      grant({ grant_ref: "grant-2" }), NOW)).outcome, "conflict");
    assert.equal((await store.findByUserId("u1"))?.grant_ref, "grant-1");
    // Payment source never reaches SQL.
    assert.equal((await writer.grant(
      grant({ user_id: "u2", source: "payment" }), NOW)).outcome, "invalid");
    assert.equal(await store.findByUserId("u2"), null);
  });

test("writer: expired/revoked replaced by new ref, active never",
  { skip }, async () => {
    const { sqlite, db } = freshDb();
    const writer = createD1EntitlementGrantWriter(db);
    await writer.grant(grant(), NOW);
    sqlite.prepare("UPDATE entitlements SET revoked_at = ? WHERE user_id = ?")
      .run(NOW - 5, "u1");
    assert.equal((await writer.grant(
      grant({ grant_ref: "grant-2" }), NOW)).outcome, "granted");
    const store = createD1EntitlementStore(db);
    assert.equal((await store.findByUserId("u1"))?.revoked_at, null);
    assert.equal(resolveEntitlement(
      await store.findByUserId("u1"), "u1", NOW).plan, "plus");
    // Future-dated renewal over the still-active grant: conflict,
    // replacing now would truncate it before expiry.
    assert.equal((await writer.grant(grant({
      grant_ref: "grant-3", starts_at: NOW + 86_400,
      expires_at: NOW + 172_800,
    }), NOW)).outcome, "conflict");
    // Once expired at write time, a new ref replaces it.
    sqlite.prepare("UPDATE entitlements SET expires_at = ? WHERE user_id = ?")
      .run(NOW, "u1");
    assert.equal((await writer.grant(
      grant({ grant_ref: "grant-3" }), NOW)).outcome, "granted");
    assert.equal((await store.findByUserId("u1"))?.grant_ref, "grant-3");
  });

function deps(over: Partial<EntitlementGrantDeps> = {}): EntitlementGrantDeps {
  return {
    writer: {
      grant: async () => {
        throw new Error("writer must never be called while inert");
      },
    },
    authenticate: async () => ({ sub: "u1" }),
    loadKillSwitch: async () => ({ paused: false }),
    nowSeconds: () => NOW,
    ...over,
  };
}
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://x/v1/entitlement/grant", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("handler inert e2e: preview 501, writer uncalled, status stays free",
  async () => {
    const res = await handleEntitlementGrant(post(grant()), deps());
    assert.equal(res.status, 501);
    const body = await res.json() as Record<string, unknown>;
    assert.equal(body.error, "entitlement_grant_writer_disabled");
    assert.equal(body.granted, false);
    assert.equal(body.stored, false);
    assert.equal(body.writer_enabled, false);
    assert.equal(body.spend_authority, false);
    assert.deepEqual(body.preview, {
      plan: "plus", source: "operator_comp",
      starts_at: NOW - 10, expires_at: NOW + 86_400,
    });
    assert.ok(!JSON.stringify(body).includes("grant-1"));
    // Nothing was stored anywhere the status route can see.
    const status = await handleEntitlementStatus(
      new Request("https://x/v1/entitlement/status"), {
        store: { findByUserId: async () => null },
        authenticate: async () => ({ sub: "u1" }),
        loadKillSwitch: async () => ({ paused: false }),
        nowSeconds: () => NOW,
      });
    assert.equal(((await status.json()) as { plan: string }).plan, "free");
  });

test("handler guards: method/query/ct/paused/auth/other-user/no echo",
  async () => {
    assert.equal((await handleEntitlementGrant(
      new Request("https://x/v1/entitlement/grant"), deps())).status, 405);
    assert.equal((await handleEntitlementGrant(
      new Request("https://x/v1/entitlement/grant?x=1",
        { method: "POST" }), deps())).status, 400);
    assert.equal((await handleEntitlementGrant(
      post(grant(), { "content-type": "text/plain" }), deps())).status, 415);
    assert.equal((await handleEntitlementGrant(post(grant()), deps({
      loadKillSwitch: async () => ({ paused: true }),
    }))).status, 503);
    assert.equal((await handleEntitlementGrant(post(grant()), deps({
      loadKillSwitch: async () => { throw new Error("kv"); },
    }))).status, 503);
    const unauth = await handleEntitlementGrant(post(grant()), deps({
      authenticate: async () =>
        new Response(JSON.stringify({ error: "unauthorized" }),
          { status: 401 }),
    }));
    assert.equal(unauth.status, 401);
    const other = await handleEntitlementGrant(
      post(grant({ user_id: "victim-9" })), deps());
    assert.equal(other.status, 403);
    assert.ok(!(await other.text()).includes("victim-9"));
    const card = await handleEntitlementGrant(
      post({ ...grant(), card: "4242-secret" }), deps());
    assert.equal(card.status, 400);
    assert.ok(!(await card.text()).includes("4242-secret"));
    assert.equal((await handleEntitlementGrant(
      post("x".repeat(2000)), deps())).status, 413);
    assert.equal((await handleEntitlementGrant(
      post("{nope"), deps())).status, 400);
  });

test("config view: writer disabled, no payment/spend authority", () => {
  assert.deepEqual(entitlementGrantConfigView(), {
    grant_route: "/v1/entitlement/grant",
    writer_enabled: false,
    grant_authorized: false,
    sources: ["mock", "operator_comp"],
    payment_available: false,
    spend_authority: false,
    max_grant_seconds: 366 * 86_400,
  });
});
