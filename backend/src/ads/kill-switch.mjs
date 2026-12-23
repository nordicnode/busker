// Kill-switch integration for Busker ads (house-only launch).
//
// Adapted on landing (HAL): Space version also wrapped
// POST /v1/ads/receipt redemption (receipt.mjs), which is not on
// main; that wrapper is dropped here, everything else is verbatim
// from the Space package. This is the ADS gate only — distinct
// from the global backend kill-switch (src/kill-switch.ts, KV).
//
// One authoritative gate in front of every ads surface, so "paused"
// hides ALL of it, not just whichever handler remembered to check:
//   - GET /v1/ads/next decision + HTTP adapter (next.mjs)
//   - waterfall decision (waterfall.mjs)
//   - POST /v1/ads/impression counting (impression.mjs)
//   - slot rendering, plain and OSC 8 (house.mjs renderSlot)
//   - the /ad fallback open (ad-command.mjs), including a creative
//     stored before the pause: pausing clears it, so a stale ad can
//     never open after resume without being re-rendered/re-stored.
//
// Why a layer, when handlers already take killSwitch? Their checks
// were inconsistent (truthy in next/waterfall, === true in
// impression), so a host config value like "true" or 1 would
// hide the slot while still counting impressions. This
// module normalizes every accepted spelling to a real boolean once,
// fail-closed: any explicit true wins, any unparseable explicit
// value pauses, and only an explicit false (with nothing else set)
// means not paused. Enabling is the opposite strictness: only the
// boolean true enables (the HAL flag), exactly as adsNext requires;
// the kill switch overrides enabled in all cases.
//
// Pure and sync: no network, clock, storage, or env access. The host
// owns persistence of the paused/enabled state (config, KV, D1) and
// supplies actor + timestamp for audit entries; this module never
// invents either. Placeholder creatives remain pending/not_approved
// and serve nothing whether paused or not.

import { createAdCommand } from "./ad-command.mjs";
import { renderSlot } from "./house.mjs";
import { handleAdsImpressionRequest } from "./impression.mjs";
import { adsNext, handleAdsNextRequest } from "./next.mjs";
import { decideWaterfall } from "./waterfall.mjs";

export const ADS_KILL_SWITCH_REASON = "kill_switch";
export const ADS_DISABLED_REASON = "ads_disabled";

// Object keys a host may use to express the switch, in server
// context or an env-shaped config object. Client/query/body values
// must never be fed in here: hosts pass authoritative config only,
// and the wrappers below force the result over request fields.
export const KILL_SWITCH_KEYS = Object.freeze([
  "killSwitch",
  "kill_switch",
  "paused",
  "adsPaused",
  "ads_paused",
  "pauseAds",
  "pause_ads",
  "BUSKER_ADS_KILL_SWITCH",
  "ADS_KILL_SWITCH",
  "BUSKER_ADS_PAUSED",
  "ADS_PAUSED",
]);

const TRUE_WORDS = new Set([
  "true", "1", "yes", "on", "paused", "pause", "killed", "kill",
  "disabled", "off-line", "offline",
]);
const FALSE_WORDS = new Set([
  "false", "0", "no", "off", "active", "running", "resumed", "live",
]);

// Parse one kill-switch value. Returns true (paused), false (not
// paused), or null when the value is present but unparseable — the
// caller fails closed (paused) on null. undefined means "not set"
// and also returns null; normalizeKillSwitch distinguishes the two.
export function parseKillSwitchValue(value) {
  if (typeof value === "boolean") return value;
  if (value === 1) return true;
  if (value === 0) return false;
  if (typeof value === "string") {
    const word = value.trim().toLowerCase();
    if (TRUE_WORDS.has(word)) return true;
    if (FALSE_WORDS.has(word)) return false;
  }
  return null;
}

// Normalize a boolean/string/number or a config/context object into
// {paused, killSwitch, explicit, valid, reason}. Precedence is
// fail-closed: any explicit true pauses; any explicit unparseable
// value pauses (valid:false); explicit false counts only when no
// true/unparseable value is present. No keys set = not paused,
// not explicit (the enabled flag still defaults to disabled).
export function normalizeKillSwitch(input = false) {
  const values = [];
  if (input !== null && typeof input === "object" && !Array.isArray(input)) {
    for (const key of KILL_SWITCH_KEYS)
      if (input[key] !== undefined) values.push(input[key]);
  } else if (input !== undefined && input !== null) {
    values.push(input);
  } else if (input === null) {
    values.push(null); // explicit null is unparseable, not "unset"
  }
  let sawTrue = false;
  let sawFalse = false;
  let sawInvalid = false;
  for (const value of values) {
    const parsed = parseKillSwitchValue(value);
    if (parsed === true) sawTrue = true;
    else if (parsed === false) sawFalse = true;
    else sawInvalid = true;
  }
  const paused = sawTrue || sawInvalid;
  return Object.freeze({
    paused,
    killSwitch: paused,
    explicit: values.length > 0,
    valid: !sawInvalid,
    reason: paused ? ADS_KILL_SWITCH_REASON : null,
    // Kept for audit/debug shape only; never the raw values.
    sawTrue,
    sawFalse,
  });
}

// The full gate: paused (kill switch) beats enabled; enabled counts
// only as boolean true. Returns {allowed, enabled, paused,
// killSwitch, reason} where reason is kill_switch, ads_disabled,
// or null when ads may proceed to their own eligibility checks.
export function resolveAdsGate(context = {}) {
  const { paused } = normalizeKillSwitch(context);
  const enabled = !paused && context?.enabled === true;
  return Object.freeze({
    allowed: enabled,
    enabled,
    paused,
    killSwitch: paused,
    reason: paused
      ? ADS_KILL_SWITCH_REASON
      : enabled
        ? null
        : ADS_DISABLED_REASON,
  });
}

// Return a copy of a server context with the gate forced into the
// exact fields every handler reads (enabled/killSwitch/paused as
// real booleans). Input is never mutated. `input` defaults to the
// context itself; pass a controller snapshot or config to override
// whatever the context claims.
export function applyKillSwitch(context = {}, input = context) {
  const base =
    context !== null && typeof context === "object" && !Array.isArray(context)
      ? context
      : {};
  const fields = gateFields(input, base);
  const gate = resolveAdsGate({
    enabled: fields.enabled !== undefined ? fields.enabled : base.enabled,
    ...fields,
  });
  const rest = { ...base };
  for (const key of KILL_SWITCH_KEYS) delete rest[key];
  return { ...rest, enabled: gate.enabled, killSwitch: gate.paused, paused: gate.paused };
}

function gateFields(input, base) {
  if (input !== null && typeof input === "object" && !Array.isArray(input)) {
    const fields = {};
    for (const key of KILL_SWITCH_KEYS)
      if (input[key] !== undefined) fields[key] = input[key];
    if (input.enabled !== undefined) fields.enabled = input.enabled;
    // A snapshot/config that says nothing about the switch must not
    // silently clear a pause already present in the base context.
    if (!Object.keys(fields).some((k) => k !== "enabled"))
      for (const key of KILL_SWITCH_KEYS)
        if (base[key] !== undefined) fields[key] = base[key];
    return fields;
  }
  return { killSwitch: input };
}

// Strip any ad out of a decision (or HTTP-shaped {status,headers,
// body}) when paused, whatever produced it: ad null, tier null,
// reason kill_switch, house tier not_selected, and no destination/
// headline anywhere in the result. Rejected ids/errors, tags, cap
// and pacing metadata are preserved (they carry no creative copy).
// Not paused = decision returned unchanged.
export function hideAdsDecision(decision, input = true) {
  const { paused } = normalizeKillSwitch(input);
  if (!paused || decision === null || typeof decision !== "object")
    return decision;
  if ("body" in decision && "status" in decision) {
    return { ...decision, body: hideAdsDecision(decision.body, true) };
  }
  const tiers = Array.isArray(decision.tiers)
    ? decision.tiers.map((t) =>
        t?.tier === "house"
          ? { tier: "house", status: "not_selected", reason: ADS_KILL_SWITCH_REASON }
          : t,
      )
    : decision.tiers;
  return {
    ...decision,
    ...( "tier" in decision ? { tier: null } : {}),
    ad: null,
    reason: ADS_KILL_SWITCH_REASON,
    reasons: [ADS_KILL_SWITCH_REASON],
    ...(tiers !== undefined ? { tiers } : {}),
  };
}

export const guardAdsDecision = hideAdsDecision;

// Rendering gate: paused renders nothing in either link mode (no
// label, no headline, no OSC 8 destination, no (/ad) suffix).
export function renderSlotUnlessPaused(creative, options = {}, input = false) {
  if (normalizeKillSwitch(input).paused) return null;
  return renderSlot(creative, options);
}

const cleanActor = (actor) =>
  typeof actor === "string" && actor.trim() &&
  !/[\u0000-\u001f\u007f]/.test(actor) && actor.trim().length <= 80
    ? actor.trim()
    : null;

const cleanAt = (at) =>
  (typeof at === "string" && at.trim() && !/[\u0000-\u001f\u007f]/.test(at)) ||
  (typeof at === "number" && Number.isFinite(at))
    ? at
    : null;

const cleanReason = (reason) =>
  typeof reason === "string" && reason.trim() &&
  !/[\u0000-\u001f\u007f]/.test(reason)
    ? reason.trim().slice(0, 80)
    : null;

// Stateful controller the host owns: one paused/enabled state, an
// allowlist audit log (action/actor/at/from/to/reason — no creative
// copy, no destinations), and wrappers for every ads surface that
// force the gate over request/context claims. Pause/resume/enable
// changes require a named actor (host-authenticated); a refused
// change leaves state untouched. The host persists snapshot()
// wherever its config lives and rehydrates via the constructor.
export function createKillSwitch({ paused = false, enabled = false } = {}) {
  let state = {
    paused: normalizeKillSwitch(paused).paused,
    enabled: enabled === true,
  };
  const audit = [];

  const snapshot = () =>
    Object.freeze({
      paused: state.paused,
      killSwitch: state.paused,
      enabled: state.enabled && !state.paused,
      allowed: state.enabled && !state.paused,
      reason: state.paused
        ? ADS_KILL_SWITCH_REASON
        : state.enabled
          ? null
          : ADS_DISABLED_REASON,
    });

  function transition(action, next, { actor, at = null, reason = null } = {}) {
    const who = cleanActor(actor);
    if (!who)
      return Object.freeze({
        ok: false, action, reasons: ["actor_missing"], ...snapshot(),
      });
    const from = snapshot();
    state = { ...state, ...next };
    const to = snapshot();
    const entry = Object.freeze({
      action,
      actor: who,
      at: cleanAt(at),
      reason: cleanReason(reason),
      from: { paused: from.paused, enabled: from.enabled },
      to: { paused: to.paused, enabled: to.enabled },
    });
    audit.push(entry);
    return Object.freeze({ ok: true, action, reasons: [], entry, ...to });
  }

  const forced = (context = {}) => ({
    ...context,
    enabled: state.enabled && !state.paused,
    killSwitch: state.paused,
    paused: state.paused,
  });

  return Object.freeze({
    snapshot,
    gate: snapshot,
    auditLog: () => audit.map((e) => ({ ...e, from: { ...e.from }, to: { ...e.to } })),
    pause: (opts) => transition("pause", { paused: true }, opts),
    resume: (opts) => transition("resume", { paused: false }, opts),
    setPaused: (value, opts) => {
      const parsed = parseKillSwitchValue(value);
      if (parsed === null)
        return Object.freeze({
          ok: false, action: "set_paused",
          reasons: ["kill_switch_value_invalid"], ...snapshot(),
        });
      return transition(parsed ? "pause" : "resume", { paused: parsed }, opts);
    },
    setEnabled: (value, opts) => {
      if (typeof value !== "boolean")
        return Object.freeze({
          ok: false, action: "set_enabled",
          reasons: ["enabled_value_invalid"], ...snapshot(),
        });
      return transition(value ? "enable" : "disable", { enabled: value }, opts);
    },
    // Server context with the gate forced in, for any handler.
    context: (base = {}) => forced(base),
    // Decisions: gate forced, then hidden again on the way out so
    // no path can leak an ad while paused.
    decideNext: (context = {}) =>
      hideAdsDecision(adsNext(forced(context)), state.paused),
    decideWaterfall: (context = {}) =>
      hideAdsDecision(decideWaterfall(forced(context)), state.paused),
    handleNext: (request = {}) =>
      hideAdsDecision(
        handleAdsNextRequest({ ...request, ...forced(request) }),
        state.paused,
      ),
    handleImpression: (request = {}) =>
      handleAdsImpressionRequest({ ...request, ...forced(request) }),
    render: (creative, options = {}) =>
      renderSlotUnlessPaused(creative, options, state.paused),
    // /ad fallback bound to this switch. While paused, remember()
    // stores nothing and invoke() refuses without opening or
    // counting a click; pausing after a store clears it, so resume
    // alone never re-arms a stale ad.
    createAdCommand: ({ open, onClick } = {}) => {
      const command = createAdCommand({ open, onClick });
      return Object.freeze({
        remember(creative) {
          if (state.paused) { command.clear(); return null; }
          return command.remember(creative);
        },
        clear: () => command.clear(),
        current: () => (state.paused ? null : command.current()),
        invoke(input, opts) {
          if (state.paused) {
            command.clear();
            return {
              handled: true, opened: false, duplicate: false,
              reasons: [ADS_KILL_SWITCH_REASON],
              creativeId: null, destinationUrl: null,
            };
          }
          return command.invoke(input, opts);
        },
      });
    },
  });
}
