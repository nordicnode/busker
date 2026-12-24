// Waitlist join backend, inert e2e: real kill-switch +
// runtime loaders over a fake CONFIG KV build the server view
// exactly as src/index.ts does; the handler must collect and
// store nothing on any path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleWaitlistJoin, WAITLIST_JOIN_ROUTE }
  from "../src/waitlist-join.ts";
import { loadKillSwitchConfig } from "../src/kill-switch.ts";
import { loadRuntimeConfig, waitlistView }
  from "../src/runtime-config.ts";

function deps(kvValue: unknown) {
  const env = {
    CONFIG: { get: async () => kvValue },
    SIGNUPS_ENABLED: "false",
    MODEL_ROUTES_DISABLED: "",
  } as never;
  return {
    loadView: async () => {
      const [killSwitch, runtime] = await Promise.all([
        loadKillSwitchConfig(env),
        loadRuntimeConfig(env),
      ]);
      const paused = killSwitch.paused || !runtime.valid
        || runtime.paused;
      return waitlistView({
        ...runtime, paused,
        signupsEnabled: runtime.signupsEnabled
          && killSwitch.signupsEnabled,
      });
    },
  };
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://busker.example${WAITLIST_JOIN_ROUTE}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const ok = { consent: true, github_age_days: 90 };

async function call(kv: unknown, req: Request) {
  const res = await handleWaitlistJoin(req, deps(kv));
  return { res, body: await res.json() as Record<string, unknown> };
}

test("waitlist state: preview only, nobody joined or stored", async () => {
  const kv = { paused: false, signups_enabled: false };
  const { res, body } = await call(kv, post(ok));
  assert.equal(res.status, 202);
  assert.equal(body.outcome, "waitlist_preview_only");
  assert.equal(body.state, "waitlist");
  assert.equal(body.joined, false);
  assert.equal(body.stored, false);
  assert.equal(body.join_authorized, false);
  assert.equal(body.position_preview, null);
  assert.deepEqual(body.collects, []);
  assert.equal(body.join_route, WAITLIST_JOIN_ROUTE);
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("open needs both signup switches, still inert", async () => {
  const open = await call(
    { paused: false, signups_enabled: true }, post(ok));
  assert.equal(open.res.status, 202);
  assert.equal(open.body.outcome, "ready_to_join_but_inert");
  assert.equal(open.body.joined, false);
  assert.equal(open.body.stored, false);
  // Runtime-only signup flag (kill-switch reader sees the same
  // KV here, so simulate divergence via a garbled-for-runtime
  // value): unknown key closes runtime, never opens.
  const garbled = await call(
    { paused: false, signups_enabled: true, typo_flag: true },
    post(ok));
  assert.equal(garbled.res.status, 503);
  assert.equal(garbled.body.outcome, "paused_no_join");
});

test("paused / absent / junk KV fails closed", async () => {
  for (const kv of [{ paused: true, signups_enabled: true },
    null, "junk", 42, { signups_enabled: true }]) {
    const { res, body } = await call(kv, post(ok));
    // Absent key = bootstrap: not paused, signups off, so a
    // waitlist preview; everything else paused. Never open.
    assert.notEqual(body.outcome, "ready_to_join_but_inert");
    assert.equal(body.joined, false);
    assert.ok(res.status === 202 || res.status === 503);
  }
  const absent = await call(null, post(ok));
  assert.equal(absent.body.outcome, "waitlist_preview_only");
});

test("consent and github-age gates", async () => {
  const kv = { paused: false, signups_enabled: true };
  const noConsent = await call(kv, post({ ...ok, consent: false }));
  assert.equal(noConsent.res.status, 422);
  assert.equal(noConsent.body.outcome, "consent_required");
  for (const age of [29, 0, null]) {
    const r = await call(kv, post({ consent: true, github_age_days: age }));
    assert.equal(r.res.status, 403);
    assert.equal(r.body.outcome, "ineligible_github_age");
  }
  const edge = await call(kv, post({ consent: true, github_age_days: 30 }));
  assert.equal(edge.body.outcome, "ready_to_join_but_inert");
});

test("identity/extra/missing keys refused, never echoed", async () => {
  const kv = { paused: false, signups_enabled: true };
  for (const body of [
    { ...ok, email: "someone@example.com" },
    { ...ok, username: "someone" },
    { ...ok, state: "open" },
    { consent: true },
    { github_age_days: 90 },
    { consent: "yes", github_age_days: 90 },
    { consent: true, github_age_days: 90.5 },
    { consent: true, github_age_days: -1 },
    [], null, "x",
  ]) {
    const { res, body: out } = await call(kv, post(body));
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(out.joined, false);
    assert.ok(!JSON.stringify(out).includes("someone"));
  }
});

test("method, query, content-type, size, malformed JSON", async () => {
  const kv = { paused: false, signups_enabled: true };
  const get = await call(kv, new Request(
    `https://busker.example${WAITLIST_JOIN_ROUTE}`));
  assert.equal(get.res.status, 405);
  assert.equal(get.res.headers.get("allow"), "POST");
  const query = await call(kv, new Request(
    `https://busker.example${WAITLIST_JOIN_ROUTE}?email=x@y.z`,
    { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(ok) }));
  assert.equal(query.res.status, 400);
  const plain = await call(kv, post(JSON.stringify(ok),
    { "content-type": "text/plain" }));
  assert.equal(plain.res.status, 415);
  const big = await call(kv, post(
    JSON.stringify({ ...ok, pad: "x".repeat(2048) })));
  assert.equal(big.res.status, 413);
  const bad = await call(kv, post("{nope"));
  assert.equal(bad.res.status, 400);
});

test("junk loadView fails closed to paused", async () => {
  for (const loadView of [
    async () => { throw new Error("kv down"); },
    async () => null as never,
    async () => ({ state: "open", signups_available: false }) as never,
    async () => ({ state: "soon", signups_available: true }) as never,
  ]) {
    const res = await handleWaitlistJoin(post(ok), { loadView });
    const body = await res.json() as Record<string, unknown>;
    assert.equal(res.status, 503);
    assert.equal(body.outcome, "paused_no_join");
    assert.equal(body.joined, false);
  }
});

test("config descriptor advertises the inert route", () => {
  const view = waitlistView({
    valid: true, seeded: true, paused: false,
    signupsEnabled: false, poolEnabled: false, paidEnabled: true,
    adsEnabled: false, disabledRoutes: [], dailyCapUsdMicros: 0,
  });
  assert.equal(view.join_route, WAITLIST_JOIN_ROUTE);
  assert.deepEqual(view.collects, []);
});
