import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ABUSE_PARAM_NAMES, abuseParamsStatus, createRateLimiter,
  InMemoryRateLimitStore, rateLimitConfigFromEnv, rateLimitConfigValid,
  type AdmissionInput,
} from "../src/abuse/index.ts";
import { readFileSync } from "node:fs";

const FULL: Record<string, string> = {
  ABUSE_DEVICE_REQ_PER_MIN: "10", ABUSE_ACCOUNT_REQ_PER_MIN: "30",
  ABUSE_NETWORK_LAYER_ENABLED: "false",
  ABUSE_DEVICE_CONCURRENCY: "2", ABUSE_ACCOUNT_CONCURRENCY: "4",
  ABUSE_ACCOUNT_DAILY_COST_MICROS: "100000",
  ABUSE_COHORT_PROBATIONARY_DAILY_MICROS: "25000",
  ABUSE_COHORT_ESTABLISHED_DAILY_MICROS: "500000",
  ABUSE_COHORT_RESTRICTED_DAILY_MICROS: "0",
  ABUSE_TIGHTEN_BPS_THROTTLED: "5000", ABUSE_TIGHTEN_BPS_DEGRADED: "2500",
  ABUSE_WATCH_BPS: "8000", ABUSE_LEASE_TTL_MS: "60000",
};
const input: AdmissionInput = {
  accountId: "acct_1234", deviceId: "dev_12345", cohort: "established",
  estimatedCostMicros: 1_000, spendState: "normal", accountSuspended: false,
};
const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const admit = (env: Record<string, unknown>) =>
  createRateLimiter(rateLimitConfigFromEnv(env),
    new InMemoryRateLimitStore(), () => "lease_1").admit(input, NOW);

test("empty env: every param missing, params_unset, no defaults", () => {
  const st = abuseParamsStatus({});
  assert.equal(st.valid, false);
  assert.equal(st.params_unset, true);
  assert.equal(st.defaults_invented, false);
  assert.deepEqual(st.missing, [...ABUSE_PARAM_NAMES]);
  assert.deepEqual(st.invalid, []);
  assert.equal(admit({}).reasonCode, "params_unset");
});

test("full valid env (network explicitly off) configures and admits", () => {
  const st = abuseParamsStatus(FULL);
  assert.deepEqual(st, {
    configured: true, valid: true, params_unset: false,
    network_layer_enabled: false, missing: [], invalid: [],
    cross_field_invalid: [], defaults_invented: false,
    admission_when_invalid: "deny_params_unset",
  });
  assert.equal(rateLimitConfigValid(rateLimitConfigFromEnv(FULL)), true);
  assert.equal(admit(FULL).allowed, true);
  // Network on requires its rate; with it, valid too.
  const on = { ...FULL, ABUSE_NETWORK_LAYER_ENABLED: "true" };
  assert.deepEqual(abuseParamsStatus(on).missing, ["ABUSE_NETWORK_REQ_PER_MIN"]);
  assert.equal(admit(on).reasonCode, "params_unset");
  const onFull = { ...on, ABUSE_NETWORK_REQ_PER_MIN: "100" };
  assert.equal(abuseParamsStatus(onFull).valid, true);
});

test("garbled network flag denies, never silently disables the layer", () => {
  for (const bad of ["yes", "1", "TRUE", " true", "", 1, true]) {
    const env = { ...FULL, ABUSE_NETWORK_LAYER_ENABLED: bad };
    const st = abuseParamsStatus(env);
    assert.equal(st.valid, false, String(bad));
    assert.equal(st.network_layer_enabled, null);
    assert.ok(st.invalid.some((i) =>
      i.name === "ABUSE_NETWORK_LAYER_ENABLED" && i.reason === "not_boolean"));
    assert.equal(admit(env).reasonCode, "params_unset");
  }
  const absent = { ...FULL };
  delete absent.ABUSE_NETWORK_LAYER_ENABLED;
  assert.ok(abuseParamsStatus(absent).missing
    .includes("ABUSE_NETWORK_LAYER_ENABLED"));
  assert.equal(admit(absent).reasonCode, "params_unset");
});

test("non-canonical / out-of-range values are invalid, never loosened", () => {
  const cases: [string, string][] = [
    [" 10", "not_canonical_integer"], ["10 ", "not_canonical_integer"],
    ["+10", "not_canonical_integer"], ["-1", "not_canonical_integer"],
    ["1.0", "not_canonical_integer"], ["010", "not_canonical_integer"],
    ["1e3", "not_canonical_integer"], ["", "not_canonical_integer"],
    ["99999999999999999999", "not_canonical_integer"],
    ["0", "out_of_range"], ["1000001", "out_of_range"],
  ];
  for (const [raw, reason] of cases) {
    const env = { ...FULL, ABUSE_DEVICE_REQ_PER_MIN: raw };
    const st = abuseParamsStatus(env);
    assert.deepEqual(st.invalid,
      [{ name: "ABUSE_DEVICE_REQ_PER_MIN", reason }], raw);
    assert.equal(admit(env).reasonCode, "params_unset", raw);
  }
  // Ceilings on the other unbounded-before params.
  for (const [name, raw] of [
    ["ABUSE_DEVICE_CONCURRENCY", "100001"],
    ["ABUSE_ACCOUNT_DAILY_COST_MICROS", "1000000001"],
    ["ABUSE_LEASE_TTL_MS", "86400001"],
    ["ABUSE_WATCH_BPS", "10001"],
  ] as const) {
    const env = { ...FULL, [name]: raw };
    assert.deepEqual(abuseParamsStatus(env).invalid,
      [{ name, reason: "out_of_range" }], name);
    assert.equal(admit(env).reasonCode, "params_unset", name);
  }
});

test("cross-field: cohort sum over $10 cap and degraded above throttled", () => {
  const sum = {
    ...FULL,
    ABUSE_COHORT_PROBATIONARY_DAILY_MICROS: "6000000",
    ABUSE_COHORT_ESTABLISHED_DAILY_MICROS: "6000000",
  };
  assert.deepEqual(abuseParamsStatus(sum).cross_field_invalid,
    ["cohort_daily_sum_above_hard_cap"]);
  assert.equal(admit(sum).reasonCode, "params_unset");
  const bps = { ...FULL, ABUSE_TIGHTEN_BPS_DEGRADED: "9000" };
  assert.deepEqual(abuseParamsStatus(bps).cross_field_invalid,
    ["tighten_bps_degraded_above_throttled"]);
  assert.equal(admit(bps).reasonCode, "params_unset");
});

test("throwing getter / non-string fails closed, values never echoed", () => {
  const env: Record<string, unknown> = { ...FULL };
  Object.defineProperty(env, "ABUSE_LEASE_TTL_MS", {
    get() { throw new Error("secret-value"); },
  });
  const st = abuseParamsStatus(env);
  assert.equal(st.valid, false);
  assert.ok(!JSON.stringify(st).includes("secret-value"));
  assert.equal(admit(env).reasonCode, "params_unset");
  const numeric = { ...FULL, ABUSE_LEASE_TTL_MS: 60000 };
  assert.deepEqual(abuseParamsStatus(numeric).invalid,
    [{ name: "ABUSE_LEASE_TTL_MS", reason: "not_a_string" }]);
  assert.ok(!JSON.stringify(abuseParamsStatus(FULL)).includes("500000"));
});

test("e2e: /v1/config wires abuse_params status (index source scan)", () => {
  // index.ts imports cloudflare:workers transitively, so the
  // repo pattern is a wiring scan plus the status e2e above.
  const index = readFileSync("src/index.ts", "utf8");
  assert.match(index, /abuse_params: abuseParamsStatus\(/);
  assert.match(index, /from "\.\/abuse\/rate-limit\.ts"/);
});
