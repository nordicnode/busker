import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { run } from "../src/cli.mjs";
import {
  ABUSE_PARAM_NAMES,
  fetchAbuseParams,
  formatAbuseParams,
  validateAbuseParams,
} from "../src/busker/abuse-params.mjs";
import { formatUsage } from "../src/busker/overlay.mjs";

const TOKEN = "test-session-token-never-print";
const ENV = { BUSKER_API_URL: "https://api.busker.test", BUSKER_SESSION_TOKEN: TOKEN };

const VALID = {
  configured: true,
  valid: true,
  params_unset: false,
  network_layer_enabled: false,
  missing: [],
  invalid: [],
  cross_field_invalid: [],
  defaults_invented: false,
  admission_when_invalid: "deny_params_unset",
};
// Empty-env backend shape: everything missing, network unknown.
const UNSET = {
  configured: false,
  valid: false,
  params_unset: true,
  network_layer_enabled: null,
  missing: [...ABUSE_PARAM_NAMES],
  invalid: [],
  cross_field_invalid: [],
  defaults_invented: false,
  admission_when_invalid: "deny_params_unset",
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

test("formatAbuseParams renders configured and params_unset, names only", () => {
  assert.match(
    formatAbuseParams(VALID),
    /Abuse limits \(paid Free\/Guest\): configured \(network layer off; values not shown\)/,
  );
  assert.match(
    formatAbuseParams({ ...VALID, network_layer_enabled: true }),
    /configured \(network layer on/,
  );
  const unset = formatAbuseParams(UNSET);
  assert.match(unset, /not configured — paid admission denied \(params_unset, no defaults invented/);
  assert.match(unset, /missing ABUSE_DEVICE_REQ_PER_MIN/);
  assert.match(unset, /ABUSE_LEASE_TTL_MS/);
  const invalid = formatAbuseParams({
    ...UNSET,
    missing: [],
    network_layer_enabled: true,
    invalid: [{ name: "ABUSE_WATCH_BPS", reason: "out_of_range" }],
    cross_field_invalid: ["tighten_bps_degraded_above_throttled"],
  });
  assert.match(invalid, /invalid ABUSE_WATCH_BPS \(out_of_range\)/);
  assert.match(invalid, /cross-field tighten_bps_degraded_above_throttled/);
});

test("junk, forged, inconsistent or value-bearing payloads render unknown", () => {
  const secret = "999999-secret-value";
  for (const bad of [
    null, undefined, "junk", 42, [], {},
    { unavailable: true, extra: secret },
    // Value-bearing extra key: refused whole, value never printed.
    { ...VALID, values: { ABUSE_WATCH_BPS: secret } },
    { ...VALID, ABUSE_WATCH_BPS: secret },
    // Claims configured while listing problems.
    { ...VALID, missing: ["ABUSE_WATCH_BPS"] },
    // params_unset with no problems named.
    { ...UNSET, missing: [], network_layer_enabled: false },
    // Unknown name / reason / cross-field code (terminal injection).
    { ...UNSET, missing: [`ABUSE_X\x1b[31m${secret}`] },
    { ...UNSET, missing: [], network_layer_enabled: true,
      invalid: [{ name: "ABUSE_WATCH_BPS", reason: secret }] },
    { ...UNSET, missing: [], network_layer_enabled: true,
      invalid: [{ name: "ABUSE_WATCH_BPS", reason: "out_of_range", value: secret }] },
    { ...UNSET, missing: [], network_layer_enabled: true,
      cross_field_invalid: [secret] },
    // Duplicates and missing+invalid overlap.
    { ...UNSET, missing: ["ABUSE_WATCH_BPS", "ABUSE_WATCH_BPS"],
      network_layer_enabled: true },
    { ...UNSET, missing: ["ABUSE_WATCH_BPS"], network_layer_enabled: true,
      invalid: [{ name: "ABUSE_WATCH_BPS", reason: "out_of_range" }] },
    // Network coherence: flag known but listed missing; rate waived
    // only when the layer is explicitly off.
    { ...UNSET, network_layer_enabled: true },
    { ...UNSET, missing: ["ABUSE_NETWORK_REQ_PER_MIN"],
      network_layer_enabled: false },
    // Defaults/admission terms must match the backend contract.
    { ...VALID, defaults_invented: true },
    { ...VALID, admission_when_invalid: "allow" },
    { ...VALID, configured: false },
  ]) {
    const text = formatAbuseParams(bad);
    assert.match(text, /Abuse limits \(paid Free\/Guest\): unknown/);
    assert.ok(!text.includes(secret), "payload values must never print");
    assert.ok(!text.includes("\x1b"), "no terminal escapes");
    assert.equal(validateAbuseParams(bad), null);
  }
  assert.match(formatAbuseParams({ unavailable: true }), /unknown/);
  // Throwing getters fail closed, never crash.
  const hostile = { ...VALID };
  Object.defineProperty(hostile, "missing", {
    enumerable: true,
    get() { throw new Error(secret); },
  });
  assert.match(formatAbuseParams(hostile), /unknown/);
});

test("fetchAbuseParams: public config, no token, bounded, fail-soft", async () => {
  const seen = [];
  const ok = await fetchAbuseParams({
    env: ENV,
    fetchFn: mockFetch([["/v1/config", { abuse_params: UNSET }]], seen),
  });
  assert.deepEqual(ok.body, UNSET);
  assert.equal(seen[0].url, "https://api.busker.test/v1/config");
  assert.equal(seen[0].headers.authorization, undefined);

  // No backend configured: no fetch at all (doctor stays offline).
  let calls = 0;
  const unset = await fetchAbuseParams({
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
    const res = await fetchAbuseParams({ env: ENV, fetchFn });
    assert.equal(res.error, "config_unavailable");
  }

  // Hung backend is bounded by the timeout, not doctor's lifetime.
  const started = Date.now();
  const hung = await fetchAbuseParams({
    env: ENV,
    fetchFn: () => new Promise(() => {}),
    timeoutMs: 25,
  });
  assert.equal(hung.error, "config_unavailable");
  assert.ok(Date.now() - started < 2_000);
});

test("busker usage e2e: abuse-params line wired, failure non-fatal", async () => {
  const usage = {
    day: "2026-12-24",
    daily_paid_pool_usd_micros: 0,
    yesterday_revenue_usd_micros: 0,
    paid_providers: [],
    active_free_users: 0,
    your_share_usd_micros: null,
    tier: "free",
  };
  const seen = [];
  const lines = [];
  const code = await run(["usage"], {
    env: ENV,
    out: (s) => lines.push(s),
    err: () => {},
    fetchFn: mockFetch(
      [["/v1/usage", usage], ["/v1/config", { abuse_params: UNSET }]],
      seen,
    ),
  });
  assert.equal(code, 0);
  assert.match(lines.join("\n"), /Abuse limits \(paid Free\/Guest\): not configured/);
  assert.ok(!lines.join("\n").includes(TOKEN));
  const configCall = seen.find((c) => c.url.includes("/v1/config"));
  assert.equal(configCall.headers.authorization, undefined);

  // Config down: usage still answers, status unknown.
  const lines2 = [];
  const code2 = await run(["usage"], {
    env: ENV,
    out: (s) => lines2.push(s),
    err: () => {},
    fetchFn: mockFetch([["/v1/usage", usage]]),
  });
  assert.equal(code2, 0);
  assert.match(lines2.join("\n"), /Abuse limits \(paid Free\/Guest\): unknown/);

  // Legacy formatUsage callers keep the old rendering.
  assert.ok(!formatUsage(usage).includes("Abuse limits"));
  assert.match(
    formatUsage(usage, null, VALID),
    /Abuse limits \(paid Free\/Guest\): configured/,
  );
});

test("busker doctor e2e: abuse-params line, offline-safe, exit 0", async () => {
  // No BUSKER_API_URL: unknown line, no fetch, doctor still passes.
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
  assert.match(lines.join("\n"), /Abuse limits \(paid Free\/Guest\): unknown/);

  // Backend configured: status surfaces, token never sent or shown.
  const seen = [];
  const lines2 = [];
  const code2 = await run(["doctor"], {
    env: ENV,
    cwd: tmpdir(),
    out: (s) => lines2.push(s),
    err: () => {},
    fetchFn: mockFetch([["/v1/config", { abuse_params: VALID }]], seen),
  });
  assert.equal(code2, 0);
  assert.match(lines2.join("\n"), /Abuse limits \(paid Free\/Guest\): configured/);
  assert.ok(!lines2.join("\n").includes(TOKEN));
  assert.equal(seen[0].headers.authorization, undefined);

  // Backend down: unknown, still exit 0.
  const lines3 = [];
  const code3 = await run(["doctor"], {
    env: ENV,
    cwd: tmpdir(),
    out: (s) => lines3.push(s),
    err: () => {},
    fetchFn: async () => { throw new Error("down"); },
  });
  assert.equal(code3, 0);
  assert.match(lines3.join("\n"), /Abuse limits \(paid Free\/Guest\): unknown/);
});
