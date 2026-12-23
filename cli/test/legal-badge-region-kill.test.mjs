// Legal badge/region/kill gates (nordicnode008@gmail.com
// reports: badge ack ok32, region/kill ok45; selective
// repo-native landing, not verbatim — see module headers).
import assert from "node:assert/strict";
import test from "node:test";

import {
  BADGE_VERSION,
  DEEPSEEK_BADGE,
  GENERIC_TRAINING_BADGE,
  PROMO_BADGE,
  badgeAckDecision,
  badgeForRoute,
  createBadgeAck,
  normalizeBadgeRoute,
  requiresBadgeAck,
  validateBadgeAck,
} from "../src/busker/badge-ack.mjs";
import {
  DEEPSEEK_EXCLUDED_REGIONS,
  VPN_ALLOWANCE_FACTOR,
  normalizeRegion,
  regionAllowed,
  regionDecision,
} from "../src/busker/region-gate.mjs";
import {
  parseRouteKillSwitch,
  routeIsDisabled,
  routeKillDecision,
} from "../src/busker/route-kill-switch.mjs";

const PROMO = {
  provider: "openrouter", model: "stealth/free",
  kind: "promo", logsOrTrains: true,
};
const DEEPSEEK = {
  provider: "deepseek", model: "deepseek-chat",
  kind: "byok", logsOrTrains: "unknown",
};
const SAFE = {
  provider: "anthropic", model: "claude-x",
  kind: "byok", logsOrTrains: false,
};

// --- badge ack ---

test("promo badge wording is pinned and matches backend", () => {
  assert.equal(
    PROMO_BADGE,
    "Promo model: $0, provider may log/train on prompts. Opt-in only.",
  );
  assert.equal(badgeForRoute(PROMO), PROMO_BADGE);
});

test("deepseek unknown terms fail closed with its badge", () => {
  assert.equal(badgeForRoute(DEEPSEEK), DEEPSEEK_BADGE);
  assert.equal(requiresBadgeAck(DEEPSEEK), true);
  assert.equal(normalizeBadgeRoute(DEEPSEEK).termsKnown, false);
});

test("explicitly non-logging route needs no badge or ack", () => {
  assert.equal(badgeForRoute(SAFE), null);
  assert.equal(createBadgeAck(SAFE, { at: 1 }), null);
  assert.equal(badgeAckDecision(SAFE).allowed, true);
});

test("other may-train routes get the generic badge", () => {
  assert.equal(
    badgeForRoute({ ...SAFE, logsOrTrains: true }),
    GENERIC_TRAINING_BADGE,
  );
});

test("junk routes deny and carry no badge", () => {
  for (const route of [null, {}, { provider: "x" },
    { ...PROMO, kind: "free" }, { ...PROMO, provider: "a b" },
    { ...PROMO, model: "" }]) {
    const decision = badgeAckDecision(route);
    assert.equal(decision.allowed, false);
    assert.equal(decision.badge, null);
  }
});

test("ack round-trips for the exact route", () => {
  const ack = createBadgeAck(PROMO, { at: 1700000000000 });
  assert.equal(ack.badge_version, BADGE_VERSION);
  assert.equal(validateBadgeAck(PROMO, ack).ok, true);
  const decision = badgeAckDecision(PROMO, { ack });
  assert.equal(decision.allowed, true);
  assert.equal(decision.badge, PROMO_BADGE); // stays visible
});

test("no ack means no promo/deepseek use, badge shown", () => {
  for (const route of [PROMO, DEEPSEEK]) {
    const decision = badgeAckDecision(route);
    assert.equal(decision.allowed, false);
    assert.equal(decision.reason, "ack_missing");
    assert.ok(decision.badge.length > 0);
  }
});

test("ack never transfers across provider, model or kind", () => {
  const ack = createBadgeAck(PROMO, { at: 1 });
  for (const route of [
    { ...PROMO, provider: "other" },
    { ...PROMO, model: "stealth/other" },
    { ...PROMO, kind: "paid" },
  ]) {
    assert.equal(validateBadgeAck(route, ack).reason,
      "ack_route_mismatch");
  }
});

test("stale badge version or wording invalidates the ack", () => {
  const ack = createBadgeAck(PROMO, { at: 1 });
  assert.equal(
    validateBadgeAck(PROMO, { ...ack, badge_version: 0 }).reason,
    "ack_stale_badge",
  );
  assert.equal(
    validateBadgeAck(PROMO, { ...ack, badge: "all fine" }).reason,
    "ack_stale_badge",
  );
});

test("ungranted, garbled and throwing acks deny", () => {
  const ack = createBadgeAck(PROMO, { at: 1 });
  assert.equal(
    validateBadgeAck(PROMO, { ...ack, acknowledged: "yes" }).ok,
    false,
  );
  assert.equal(
    validateBadgeAck(PROMO, { ...ack, at: "now" }).reason,
    "ack_invalid_timestamp",
  );
  const evil = { ...ack };
  Object.defineProperty(evil, "badge", {
    get() { throw new Error("boom"); },
  });
  assert.equal(validateBadgeAck(PROMO, evil).reason, "ack_unreadable");
});

test("revocation wins over a valid ack", () => {
  const ack = createBadgeAck(DEEPSEEK, { at: 1 });
  assert.equal(
    badgeAckDecision(DEEPSEEK, { ack, revoked: true }).reason,
    "ack_revoked",
  );
  assert.equal(
    badgeAckDecision(DEEPSEEK, { ack: { ...ack, revoked: true } })
      .allowed,
    false,
  );
});

test("createBadgeAck refuses junk timestamps", () => {
  for (const at of [undefined, "1", Number.NaN, -1]) {
    assert.equal(createBadgeAck(PROMO, { at }), null);
  }
});

// --- region gate ---

test("region normalisation: codes and locales only", () => {
  assert.equal(normalizeRegion("gb"), "GB");
  assert.equal(normalizeRegion("en-GB"), "GB");
  assert.equal(normalizeRegion(" en_us "), "US");
  for (const junk of ["es-419", "en-GB-ENG", "United Kingdom",
    "", null, 44, "G", "GBR"]) {
    assert.equal(normalizeRegion(junk), null);
  }
});

test("deepseek excluded across EEA, UK and CH", () => {
  for (const region of ["DE", "FR", "IE", "IS", "LI", "NO",
    "GB", "CH"]) {
    const decision = regionDecision({ provider: "deepseek", region });
    assert.equal(decision.allowed, false, region);
    assert.equal(decision.reason, "region_excluded");
    assert.equal(decision.allowanceFactor, 0);
  }
  assert.equal(DEEPSEEK_EXCLUDED_REGIONS.length, 32);
});

test("deepseek allowed outside the exclusion, locale form too", () => {
  assert.equal(regionAllowed({ provider: "deepseek", region: "US" }),
    true);
  assert.equal(
    regionAllowed({ provider: "deepseek", region: "en-US" }), true);
});

test("restricted provider with unknown region fails closed", () => {
  for (const region of [undefined, null, "es-419", "nowhere"]) {
    const decision = regionDecision({ provider: "deepseek", region });
    assert.equal(decision.allowed, false);
    assert.equal(decision.reason, "region_unknown_restricted");
    assert.equal(decision.region, null); // junk never echoed
  }
});

test("unrestricted providers are not region-gated", () => {
  assert.equal(regionAllowed({ provider: "anthropic", region: "DE" }),
    true);
  assert.equal(regionAllowed({ provider: "anthropic" }), true);
});

test("vpn/hosting shrinks allowance, never bans (plan 9.4)", () => {
  for (const flag of [{ vpn: true }, { hostingAsn: true }]) {
    const decision = regionDecision(
      { provider: "anthropic", region: "US", ...flag });
    assert.equal(decision.allowed, true);
    assert.equal(decision.allowanceFactor, VPN_ALLOWANCE_FACTOR);
  }
  assert.equal(
    regionDecision({ provider: "anthropic", region: "US" })
      .allowanceFactor,
    1,
  );
});

test("junk provider or unreadable input denies", () => {
  assert.equal(regionDecision({ provider: "a b" }).allowed, false);
  assert.equal(regionDecision(null).allowed, false);
  const evil = { provider: "deepseek" };
  Object.defineProperty(evil, "region", {
    get() { throw new Error("boom"); },
  });
  assert.equal(regionDecision(evil).reason, "region_unreadable");
});

// --- route kill-switch ---

test("paused hard-stops every tier and action", () => {
  for (const tier of ["guest", "free", "plus", "byok"]) {
    const decision = routeKillDecision(
      { paused: true }, { tier, route: DEEPSEEK });
    assert.equal(decision.allowed, false, tier);
    assert.equal(decision.reason, "kill_switch");
  }
  assert.equal(
    routeKillDecision({ paused: true }, { action: "signup" }).allowed,
    false,
  );
});

test("missing or garbled state fails closed paused", () => {
  for (const state of [null, undefined, "live", {},
    { paused: "false" }, { paused: 0 },
    { signups_enabled: "yes" },
    { signups_enabled: true, signupsEnabled: false },
    { model_route_disabled: "deepseek" },
    { model_route_disabled: ["not a route!!"] },
    { model_route_disabled: Array(257).fill("deepseek") },
  ]) {
    const parsed = parseRouteKillSwitch(state);
    assert.equal(parsed.valid, false, JSON.stringify(state));
    assert.equal(parsed.paused, true);
    assert.equal(parsed.signupsEnabled, false);
  }
});

test("live state allows inference; signup needs explicit enable", () => {
  assert.equal(routeKillDecision({ paused: false }).allowed, true);
  assert.equal(
    routeKillDecision({ paused: false }, { action: "signup" })
      .allowed,
    false,
  );
  assert.equal(
    routeKillDecision(
      { paused: false, signups_enabled: true },
      { action: "signup" },
    ).allowed,
    true,
  );
});

test("signups can close without pausing inference", () => {
  const state = { paused: false, signups_enabled: false };
  assert.equal(
    routeKillDecision(state, { action: "signup" }).reason,
    "signups_disabled",
  );
  assert.equal(routeKillDecision(state).allowed, true);
});

test("disabled routes: exact, wildcard and whole provider", () => {
  const state = {
    paused: false,
    model_route_disabled: [
      "deepseek/deepseek-chat", "openrouter/*", "anthropic",
    ],
  };
  const parsed = parseRouteKillSwitch(state);
  assert.equal(parsed.valid, true);
  assert.equal(routeIsDisabled(parsed, DEEPSEEK), true);
  assert.equal(routeIsDisabled(parsed,
    { provider: "deepseek", model: "deepseek-reasoner" }), false);
  assert.equal(routeIsDisabled(parsed,
    { provider: "openrouter", model: "anything" }), true);
  assert.equal(routeIsDisabled(parsed, SAFE), true);
  assert.equal(
    routeKillDecision(state, { route: DEEPSEEK }).reason,
    "route_disabled",
  );
  assert.equal(
    routeKillDecision(state, {
      route: { provider: "deepseek", model: "deepseek-reasoner" },
    }).allowed,
    true,
  );
});

test("junk route descriptor cannot slip past the disabled list", () => {
  const state = { paused: false, model_route_disabled: [] };
  assert.equal(
    routeKillDecision(state, { route: { provider: "x" } }).allowed,
    false,
  );
});

test("flipping getters cannot validate one value, ship another", () => {
  let reads = 0;
  const state = {};
  Object.defineProperty(state, "paused", {
    get() { reads += 1; return reads === 1 ? false : true; },
  });
  const parsed = parseRouteKillSwitch(state);
  assert.equal(reads, 1); // single-read snapshot
  assert.equal(parsed.paused, false);
  const evil = {};
  Object.defineProperty(evil, "paused", {
    get() { throw new Error("boom"); },
  });
  assert.equal(parseRouteKillSwitch(evil).paused, true);
});

test("unknown action denies; extra keys cannot unpause", () => {
  assert.equal(
    routeKillDecision({ paused: false }, { action: "admin" })
      .allowed,
    false,
  );
  assert.equal(
    routeKillDecision({ paused: true, force_live: true }).allowed,
    false,
  );
});
