// DATA lane (nordicnode0011@gmail.com) sponsor/kill selective landing:
// the Space snapshot predates the sponsor 41/41 + kill 52/52 reports
// and main already carries both areas, so this lands only the gaps —
// chiefly that kill-switch.ts and runtime-config.ts read the same KV
// key but disagreed on the disabled-routes field name and on a
// present value with no boolean paused.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  evaluateCapacity,
  parseKillSwitchConfig,
  parseKillSwitchOverride,
} from "../src/kill-switch.ts";
import { parseRuntimeConfig } from "../src/runtime-config.ts";
// @ts-expect-error plain .mjs module, no types
import { validateSponsorConfig } from "../src/ads/sponsor-config.mjs";

const fallback = () => parseKillSwitchConfig({});

test("kill: present KV value without boolean paused pauses (runtime agrees)", () => {
  for (const value of [{}, { signups_enabled: true }, { paused: "false" }, { paused: 0 }]) {
    assert.equal(parseKillSwitchOverride(value, fallback()).paused, true, JSON.stringify(value));
    assert.equal(parseRuntimeConfig(value).paused, true, JSON.stringify(value));
    assert.equal(parseRuntimeConfig(value).valid, false, JSON.stringify(value));
  }
  assert.equal(parseKillSwitchOverride({ paused: false }, fallback()).paused, false);
});

test("kill: both disabled-route spellings honoured and unioned in both parsers", () => {
  const value = {
    paused: false,
    disabled_routes: ["route-a", " route-b "],
    model_routes_disabled: ["route-b", "route-c"],
  };
  const kill = parseKillSwitchOverride(value, fallback());
  assert.deepEqual([...kill.disabledRoutes].sort(), ["route-a", "route-b", "route-c"]);
  const runtime = parseRuntimeConfig(value);
  assert.equal(runtime.valid, true);
  assert.deepEqual([...runtime.disabledRoutes].sort(), ["route-a", "route-b", "route-c"]);
  // A route disabled under the seed spelling is disabled for capacity.
  assert.deepEqual(
    evaluateCapacity(kill, {
      tier: "plus", route: "route-a", poolUsdMicros: 0, committedTodayUsdMicros: 0,
    }),
    { allowed: false, reason: "route_disabled" },
  );
});

test("kill: invalid route list fails closed instead of re-enabling routes", () => {
  for (const value of [
    { paused: false, disabled_routes: "route-a" },
    { paused: false, model_routes_disabled: [42] },
    { paused: false, disabled_routes: [""] },
    { paused: false, disabled_routes: ["ok"], model_routes_disabled: null },
  ]) {
    const kill = parseKillSwitchOverride(value, fallback());
    assert.equal(kill.paused, true, JSON.stringify(value));
    assert.equal(kill.signupsEnabled, false, JSON.stringify(value));
    assert.equal(parseRuntimeConfig(value).valid, false, JSON.stringify(value));
    assert.equal(parseRuntimeConfig(value).paused, true, JSON.stringify(value));
  }
});

test("kill: unknown tier or garbled money never bypasses the pool", () => {
  const config = parseKillSwitchConfig({});
  for (const input of [
    { tier: "admin", route: "r", poolUsdMicros: 0, committedTodayUsdMicros: 0 },
    { tier: "free", route: "r", poolUsdMicros: Number.NaN, committedTodayUsdMicros: 0 },
    { tier: "plus", route: "r", poolUsdMicros: 1.5, committedTodayUsdMicros: 0 },
    { tier: "byok", route: "", poolUsdMicros: 0, committedTodayUsdMicros: 0 },
    { tier: "free", route: "r", poolUsdMicros: 100, committedTodayUsdMicros: -1 },
  ]) {
    assert.deepEqual(evaluateCapacity(config, input), {
      allowed: false, reason: "capacity_unknown",
    }, JSON.stringify(input));
  }
});

const sponsor = () => ({
  id: "sponsor-house-1",
  kind: "house",
  enabled: true,
  headline: "Sponsor Busker",
  body: null,
  url: "https://sponsor.example.org/",
  placement: "status_line",
  pricing: { model: "flat", price_status: "TBD", amount_cents: null, currency: "USD" },
  targeting: { mode: "contextual", categories: ["godot"] },
  delivery: {
    label: "Sponsored", opt_in_required: true, frequency_cap_per_day: 6,
    ci_silent: true, non_tty_silent: true,
  },
  zero_loss: {
    paid_ads_enabled: false, revenue_received_cents: 10000,
    credits_received_cents: 0, clawback_reserve_cents: 2000,
    undelivered_liability_cents: 0, paid_pool_cents: 8000,
    monthly_out_of_pocket_cap_cents: 1000,
  },
  separation: {
    copy_in_code: false, copy_in_output: false,
    copy_in_diff: false, copy_in_ai_answers: false,
  },
});

test("sponsor: enabled destination rejects credentials, tracking, private hosts", () => {
  assert.deepEqual(validateSponsorConfig(sponsor()), []);
  const creds = sponsor(); creds.url = "https://user:pass@sponsor.example.org/";
  assert.ok(validateSponsorConfig(creds).includes("destination_url_credentials"));
  const tracking = sponsor(); tracking.url = "https://sponsor.example.org/?utm_source=busker";
  assert.ok(validateSponsorConfig(tracking).includes("destination_tracking_parameters"));
  for (const url of [
    "https://localhost/sponsor", "https://127.0.0.1/sponsor",
    "https://192.168.1.5/sponsor", "https://10.0.0.5/sponsor",
    "https://172.16.0.5/sponsor", "https://host.internal/sponsor",
  ]) {
    const c = sponsor(); c.url = url;
    assert.ok(
      validateSponsorConfig(c).includes("enabled_without_real_destination"), url,
    );
  }
});

test("sponsor: copy control sequences and fully-reserved payment cannot enable", () => {
  const esc = sponsor(); esc.headline = "Sponsor\u001b]8;;https://evil.example\u0007Busker";
  assert.ok(validateSponsorConfig(esc).includes("copy_control_characters"));
  const reserved = sponsor();
  reserved.zero_loss.clawback_reserve_cents = 10000;
  reserved.zero_loss.paid_pool_cents = 0;
  assert.ok(validateSponsorConfig(reserved).includes("enabled_without_net_available"));
  const unsafe = sponsor();
  unsafe.zero_loss.revenue_received_cents = Number.MAX_SAFE_INTEGER + 1;
  assert.ok(
    validateSponsorConfig(unsafe).includes("zero_loss_revenue_received_cents_invalid"),
  );
});
