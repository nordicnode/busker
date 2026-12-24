import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { run } from "../src/cli.mjs";
import {
  fetchBackendConfig,
  formatConfigStatus,
  validateConfigStatus,
} from "../src/busker/config-status.mjs";

const TOKEN = "test-session-token-never-print";
const ENV = { BUSKER_API_URL: "https://api.busker.test", BUSKER_SESSION_TOKEN: TOKEN };
const SECRET = "424242-secret-value";

// Backend shape at rest: paused, pool $0/disabled, promo off
// (empty allowlist), no provider cap source wired.
const PAUSED = {
  service_paused: true,
  completions_disabled: true,
  pool_enabled: false,
  caps_valid: true,
  daily_paid_pool_usd_micros: 0,
  paid_providers: [],
  kill: {
    kv_key: "kill-switch",
    runtime_switch: true,
    fail_closed: true,
    paused: true,
    surface_killed: {
      sponsor_line: true,
      pool_inference: true,
      promo_models: true,
      lab_data: true,
      waitlist_join: true,
    },
    byok_direct_exempt: true,
  },
  promo: {
    enabled: false,
    offerable: false,
    disabled_reason: "promo_not_configured",
    models: [],
    badge: "Promo model: prompts may be logged",
    cost_usd_micros: 0,
    opt_in_required: true,
    pool_funded: false,
  },
  provider_cap: {
    wired: false,
    provider: null,
    source: null,
    cap_source: "min(monthly_cap, usable_prepaid_net)",
    spent_source: "usage_ledger month-to-date settled cost>0",
    thresholds_bps: [8000, 9500],
    exceeded_blocks_paid_until_acked: true,
    unsupported_provider_observes_nothing: true,
  },
};

// Live shape: not paused, funded pool, promo enabled, real
// provider cap source wired. Amount/model/provider values in
// the payload must never reach the rendered lines.
const LIVE = {
  ...PAUSED,
  service_paused: false,
  completions_disabled: false,
  pool_enabled: true,
  daily_paid_pool_usd_micros: 500_000,
  paid_providers: ["deepseek-direct"],
  kill: {
    ...PAUSED.kill,
    paused: false,
    surface_killed: {
      sponsor_line: true,
      pool_inference: false,
      promo_models: false,
      lab_data: true,
      waitlist_join: true,
    },
  },
  promo: {
    ...PAUSED.promo,
    enabled: true,
    offerable: true,
    disabled_reason: null,
    models: ["vendor/promo-model-x"],
  },
  provider_cap: {
    ...PAUSED.provider_cap,
    wired: true,
    provider: "deepseek",
    source: "provider_deepseek",
  },
};

function mockFetch(routes, seen = []) {
  return async (url, opts = {}) => {
    seen.push({ url: String(url), headers: opts.headers ?? {} });
    for (const [match, body, status = 200] of routes) {
      if (String(url).includes(match)) {
        return { status, json: async () => body };
      }
    }
    return { status: 404, json: async () => ({}) };
  };
}

test("formatConfigStatus renders paused/$0/off, no values", () => {
  const lines = formatConfigStatus(PAUSED);
  assert.equal(lines.length, 4);
  assert.match(lines[0], /Kill switch: PAUSED/);
  assert.match(lines[0], /killed surfaces: sponsor_line, pool_inference, promo_models, lab_data, waitlist_join/);
  assert.match(lines[0], /BYOK direct exempt/);
  assert.match(lines[1], /Paid pool: disabled \(pool \$0 fail-closed/);
  assert.match(lines[2], /Promo \(\$0 models\): disabled \(promo_not_configured/);
  assert.match(lines[3], /Provider: cap alerts not wired/);
});

test("formatConfigStatus renders live/funded/enabled, values hidden", () => {
  const text = formatConfigStatus(LIVE).join("\n");
  assert.match(text, /Kill switch: live/);
  assert.match(text, /killed surfaces: sponsor_line, lab_data, waitlist_join/);
  assert.match(text, /Paid pool: enabled and funded today \(amount not shown/);
  assert.match(text, /Promo \(\$0 models\): enabled \(1 model\(s\), names not shown/);
  assert.match(text, /Provider: real provider configured, cap alerts wired/);
  // No amount, model name, provider id or badge text leaks.
  for (const leak of ["500000", "500_000", "promo-model-x",
    "deepseek", "prompts may be logged"]) {
    assert.ok(!text.includes(leak), `must not print ${leak}`);
  }
  const status = validateConfigStatus(LIVE);
  assert.equal(status.pool_funded, true);
  assert.equal(status.paid_provider_count, 1);
  assert.equal(status.provider_configured, true);
});

test("pool enabled-but-$0, caps invalid, provider missing render", () => {
  const empty = formatConfigStatus({
    ...PAUSED,
    service_paused: false,
    completions_disabled: false,
    pool_enabled: true,
    kill: {
      ...PAUSED.kill,
      paused: false,
      surface_killed: { ...PAUSED.kill.surface_killed,
        pool_inference: false, promo_models: false },
    },
    promo: { ...PAUSED.promo, disabled_reason: "provider_not_configured" },
  }).join("\n");
  assert.match(empty, /Paid pool: enabled but \$0 today/);
  assert.match(empty, /Provider: not configured/);

  const garbled = formatConfigStatus({
    ...PAUSED, caps_valid: false,
  }).join("\n");
  assert.match(garbled, /Paid pool: disabled \(runtime caps invalid/);
});

test("junk, forged, inconsistent or value-bearing payloads render unknown", () => {
  const bads = [
    null, undefined, "junk", 42, [], {},
    { unavailable: true, extra: SECRET },
    // Pause disagreement between snapshots.
    { ...PAUSED, completions_disabled: false },
    { ...PAUSED, kill: { ...PAUSED.kill, paused: false } },
    // Paused but a surface claims live; lab_data live.
    { ...PAUSED, kill: { ...PAUSED.kill, surface_killed: {
      ...PAUSED.kill.surface_killed, pool_inference: false } } },
    { ...LIVE, kill: { ...LIVE.kill, surface_killed: {
      ...LIVE.kill.surface_killed, lab_data: false } } },
    // Pool flag off but pool_inference live.
    { ...LIVE, pool_enabled: false },
    // Amount junk: negative, fractional, above $1/day hard cap.
    { ...LIVE, daily_paid_pool_usd_micros: -1 },
    { ...LIVE, daily_paid_pool_usd_micros: 1.5 },
    { ...LIVE, daily_paid_pool_usd_micros: 1_000_001 },
    { ...LIVE, daily_paid_pool_usd_micros: SECRET },
    // caps_valid false must fail closed server-side.
    { ...LIVE, caps_valid: false },
    // Promo terms tampered: cost, opt-in, pool funding, reason.
    { ...LIVE, promo: { ...LIVE.promo, cost_usd_micros: 5 } },
    { ...LIVE, promo: { ...LIVE.promo, opt_in_required: false } },
    { ...LIVE, promo: { ...LIVE.promo, pool_funded: true } },
    { ...LIVE, promo: { ...LIVE.promo, disabled_reason: SECRET } },
    { ...PAUSED, promo: { ...PAUSED.promo, disabled_reason: SECRET } },
    { ...PAUSED, promo: { ...PAUSED.promo, models: ["vendor/promo-x"] } },
    { ...LIVE, promo: { ...LIVE.promo, models: [] } },
    { ...LIVE, promo: { ...LIVE.promo, models: [`x\x1b[31m${SECRET}`] } },
    { ...LIVE, promo: { ...LIVE.promo, badge: "" } },
    // Promo enabled while paused / promo_models killed.
    { ...PAUSED, promo: LIVE.promo },
    // Provider cap: wired without id, id without wired, junk id,
    // thresholds tampered, wired while promo says no provider.
    { ...LIVE, provider_cap: { ...LIVE.provider_cap, provider: null } },
    { ...PAUSED, provider_cap: { ...PAUSED.provider_cap,
      provider: "deepseek", source: "provider_deepseek" } },
    { ...LIVE, provider_cap: { ...LIVE.provider_cap,
      provider: SECRET, source: `provider_${SECRET}` } },
    { ...LIVE, provider_cap: { ...LIVE.provider_cap,
      thresholds_bps: [1, 2] } },
    { ...PAUSED,
      promo: { ...PAUSED.promo, disabled_reason: "provider_not_configured" },
      provider_cap: LIVE.provider_cap },
    // Value-bearing extra keys in sub-objects refused whole.
    { ...LIVE, kill: { ...LIVE.kill, value: SECRET } },
    { ...LIVE, promo: { ...LIVE.promo, api_key: SECRET } },
    { ...LIVE, provider_cap: { ...LIVE.provider_cap, cap_micros: SECRET } },
    // paid_providers junk / duplicates / injection.
    { ...LIVE, paid_providers: [SECRET, SECRET] },
    { ...LIVE, paid_providers: [`x\x1b[31m${SECRET}`] },
    { ...LIVE, paid_providers: "deepseek" },
  ];
  for (const bad of bads) {
    const lines = formatConfigStatus(bad);
    assert.equal(lines.length, 4);
    for (const line of lines) assert.match(line, /: unknown/);
    const text = lines.join("\n");
    assert.ok(!text.includes(SECRET), "payload values must never print");
    assert.ok(!text.includes("\x1b"), "no terminal escapes");
    assert.equal(validateConfigStatus(bad), null);
  }
  assert.match(formatConfigStatus({ unavailable: true })[0], /unknown/);
  // Throwing getters fail closed, never crash.
  const hostile = { ...LIVE };
  Object.defineProperty(hostile, "kill", {
    enumerable: true,
    get() { throw new Error(SECRET); },
  });
  assert.match(formatConfigStatus(hostile)[0], /unknown/);
});

test("fetchBackendConfig: public config, no token, bounded, fail-soft", async () => {
  const seen = [];
  const ok = await fetchBackendConfig({
    env: ENV,
    fetchFn: mockFetch([["/v1/config", LIVE]], seen),
  });
  assert.deepEqual(ok.body, LIVE);
  assert.equal(seen[0].url, "https://api.busker.test/v1/config");
  assert.equal(seen[0].headers.authorization, undefined);

  let calls = 0;
  const unset = await fetchBackendConfig({
    env: {},
    fetchFn: async () => { calls += 1; throw new Error("no"); },
  });
  assert.equal(unset.error, "api_url_unset");
  assert.equal(calls, 0);

  for (const fetchFn of [
    async () => { throw new Error("down"); },
    mockFetch([["/v1/config", {}, 500]]),
    async () => ({ status: 200, json: async () => { throw new Error("junk"); } }),
    async () => ({ status: 200, json: async () => "junk" }),
  ]) {
    const res = await fetchBackendConfig({ env: ENV, fetchFn });
    assert.equal(res.error, "config_unavailable");
  }

  const started = Date.now();
  const hung = await fetchBackendConfig({
    env: ENV,
    fetchFn: () => new Promise(() => {}),
    timeoutMs: 25,
  });
  assert.equal(hung.error, "config_unavailable");
  assert.ok(Date.now() - started < 2_000);
});

test("busker doctor e2e: config status lines, one fetch, offline-safe", async () => {
  // No BUSKER_API_URL: unknown lines, no fetch, exit 0.
  let calls = 0;
  const lines = [];
  const code = await run(["doctor"], {
    env: {},
    cwd: tmpdir(),
    out: (s) => lines.push(s),
    err: () => {},
    fetchFn: async () => { calls += 1; throw new Error("no"); },
  });
  assert.equal(code, 0);
  assert.equal(calls, 0);
  const offline = lines.join("\n");
  assert.match(offline, /Kill switch: unknown/);
  assert.match(offline, /Paid pool: unknown/);
  assert.match(offline, /Promo \(\$0 models\): unknown/);
  assert.match(offline, /Provider: unknown/);
  assert.match(offline, /Abuse limits \(paid Free\/Guest\): unknown/);

  // Backend configured: all four states surface from ONE fetch,
  // token never sent or shown, values never shown.
  const seen = [];
  const lines2 = [];
  const code2 = await run(["doctor"], {
    env: ENV,
    cwd: tmpdir(),
    out: (s) => lines2.push(s),
    err: () => {},
    fetchFn: mockFetch([["/v1/config", LIVE]], seen),
  });
  assert.equal(code2, 0);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].headers.authorization, undefined);
  const live = lines2.join("\n");
  assert.match(live, /Kill switch: live/);
  assert.match(live, /Paid pool: enabled and funded today/);
  assert.match(live, /Promo \(\$0 models\): enabled/);
  assert.match(live, /Provider: real provider configured/);
  assert.ok(!live.includes(TOKEN));
  assert.ok(!live.includes("500000"));
  assert.ok(!live.includes("promo-model-x"));

  // Junk payload: unknown lines, still exit 0, junk never shown.
  const lines3 = [];
  const code3 = await run(["doctor"], {
    env: ENV,
    cwd: tmpdir(),
    out: (s) => lines3.push(s),
    err: () => {},
    fetchFn: mockFetch([["/v1/config", { ...LIVE, service_paused: SECRET }]]),
  });
  assert.equal(code3, 0);
  assert.match(lines3.join("\n"), /Kill switch: unknown/);
  assert.ok(!lines3.join("\n").includes(SECRET));
});
