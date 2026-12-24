// Kill-switch integration for Busker CLI house ads (section 8).
//
// Adapted on landing (HAL): Space version imported ads.mjs and
// overlay.mjs createOverlay (counters/rotation/invokeAd/
// recordFocus), which are not on main. Core parse/resolve/switch/
// next/render below is verbatim from the Space package, wired to
// main suppression.mjs guardedNextAd/guardedRenderSlot;
// createKillSwitchSlot is a small main-native wrapper around
// overlay.mjs houseAdEligibility + guardedNextAd. It does NOT
// claim overlay counters, rotation, or focus measurement — those
// remain deferred until a main overlay surface exists. Serving
// stays disabled unless the host passes enabled:true, and
// placeholder/.example creatives render nothing either way.
//
// Paused hides ALL: no slot row in either link mode, /ad opens
// nothing. The switch is host-owned only — creatives, query
// fields and ad content can never pause or unpause it; only the
// host calling pause()/resume() (or supplying the initial state)
// changes it. Reason string "kill_switch" matches the backend
// (next.mjs / waterfall.mjs / impression.mjs).
//
// Fail closed: a switch source that throws, or an unrecognised
// config value, reads as PAUSED (ads hidden), never as live.
// Pure/host-injected: no network, storage, env or clock of its
// own; audit timestamps are host-supplied.

import { houseAdEligibility } from "./overlay.mjs";
import { guardedNextAd, guardedRenderSlot } from "./suppression.mjs";

export const KILL_SWITCH_REASON = "kill_switch";

const cleanLabel = (v) =>
  typeof v === "string" && v.trim() &&
  ![...v].some((ch) => ch.codePointAt(0) < 32 || ch.codePointAt(0) === 127)
    ? v.trim().slice(0, 64)
    : null;

// Parse a host config value (flag/env string already read by the
// host; this module never reads env itself). Recognised live
// values resume; anything unrecognised non-empty fails closed to
// paused so a typo hides ads instead of enabling them.
export function parseKillSwitchValue(value) {
  if (value === true) return true;
  if (value === false || value === null || value === undefined) return false;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (["", "0", "false", "off", "no", "live", "resumed"].includes(v))
      return false;
    return true; // "1"/"true"/"on"/"paused"/anything else: paused
  }
  return true; // unknown shape: fail closed
}

// Resolve any host switch source to a boolean: boolean, () =>
// boolean, a createKillSwitch() object, or {paused}/{killSwitch}.
// A throwing source reads as paused.
export function resolveKillSwitch(source) {
  try {
    if (typeof source === "function") return Boolean(source());
    if (source && typeof source === "object") {
      if (typeof source.isPaused === "function")
        return Boolean(source.isPaused());
      if ("paused" in source) return parseKillSwitchValue(source.paused);
      if ("killSwitch" in source)
        return resolveKillSwitch(source.killSwitch);
      return true; // unrecognised object: fail closed
    }
    return parseKillSwitchValue(source);
  } catch {
    return true;
  }
}

export const isPaused = (source) => resolveKillSwitch(source);

// Mutable host-owned switch. pause()/resume() are idempotent and
// return whether the state changed; every real transition is
// audit-logged (allowlist: action/at/source, no creative data)
// and pushed to subscribers (a throwing listener is isolated).
export function createKillSwitch({ paused = false, source = "host" } = {}) {
  let state = parseKillSwitchValue(paused);
  const audit = [];
  const listeners = new Set();

  function transition(next, { at = null, source: from } = {}) {
    if (state === next) return false;
    state = next;
    const entry = Object.freeze({
      action: next ? "paused" : "resumed",
      at: typeof at === "number" && Number.isFinite(at) ? at : null,
      source: cleanLabel(from) ?? cleanLabel(source) ?? "host",
    });
    audit.push(entry);
    for (const listener of listeners) {
      try { listener(entry); } catch { /* host listener isolated */ }
    }
    return true;
  }

  const api = {
    isPaused: () => state,
    killed: () => state,
    pause: (opts) => transition(true, opts),
    resume: (opts) => transition(false, opts),
    setPaused: (value, opts) =>
      transition(parseKillSwitchValue(value), opts),
    subscribe(listener) {
      if (typeof listener !== "function")
        throw new Error("kill-switch listener must be a function");
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => Object.freeze({
      paused: state,
      transitions: audit.length,
      audit: Object.freeze([...audit]),
    }),
  };
  return Object.freeze(api);
}

// nextAd behind the switch (suppression guard included): paused
// decides nothing, echoes no creative/destination, and cannot be
// overridden by fields in opts.
export function killSwitchNextAd(input = {}) {
  const src = input && typeof input === "object" ? input : {};
  const killSwitch = src.killSwitch ?? false;
  // Allowlisted decision fields only (Space132 privacy audit);
  // unknown host fields and any client "paused" claim are never
  // read or forwarded.
  const opts = {};
  for (const field of ["creatives", "link", "plan", "tier", "route",
    "turnCount", "viewableTodayHouseTotal", "viewableByCreative",
    "width", "linkMode",
    "index", "after", "enabled"])
    if (src[field] !== undefined) opts[field] = src[field];
  if (resolveKillSwitch(killSwitch))
    return {
      eligible: false, reasons: [KILL_SWITCH_REASON],
      creativeId: null, row: null, rejected: [], suppressed: [],
    };
  return guardedNextAd(opts);
}

// Slot render behind the switch: paused renders nothing in plain
// or OSC 8 mode, whatever the creative.
export function killSwitchRenderSlot(creative, input = {}) {
  const src = input && typeof input === "object" ? input : {};
  if (resolveKillSwitch(src.killSwitch ?? false)) return null;
  const opts = {};
  for (const field of ["width", "linkMode", "link_mode", "link"])
    if (src[field] !== undefined) opts[field] = src[field];
  return guardedRenderSlot(creative, opts);
}

// Main-native slot wrapper (adaptation, see header): one switch
// checked on every entry point, eligibility via overlay.mjs
// (disabled by default, Free/Guest, first 3 turns, cap 6), and a
// stored creative for /ad that pausing clears so resume alone
// never re-arms a stale ad. Opening requires a host-supplied
// opener; without one invokeAd opens nothing. No counters,
// rotation, or focus measurement is claimed here — that is
// overlay-session.mjs (Space153 adapter remainder). Session
// facts plan/route/width/linkMode are honoured here exactly as
// in guardedNextAd: a BYOK/junk route or a sub-32 width hides
// the slot even when the tier alone would be eligible.
//
// Shared cap (Space104 shared-store, adapted): hosts running
// several slots/sessions pass ONE sharedState object
// ({viewableToday}) to every slot, so the daily cap total is
// shared instead of each slot minting its own headroom. Render
// reads the shared total (junk/throwing reads fail closed at
// cap via houseAdEligibility); update({viewableToday}) writes
// through and never lowers a valid shared total, so a stale
// session cannot resurrect headroom. Without sharedState the
// slot keeps its own context total, as before.
export function createKillSwitchSlot({
  killSwitch = null,
  paused = false,
  creatives = [],
  enabled = false,
  plan,
  tier = "free",
  route = undefined,
  turnCount = 0,
  viewableToday = 0,
  width = undefined,
  linkMode = undefined,
  link = true,
  open = null,
  sharedState = null,
} = {}) {
  const shared = sharedState && typeof sharedState === "object" &&
      !Array.isArray(sharedState)
    ? sharedState : null;
  const sharedTotal = () => {
    try { return shared.viewableToday; } catch { return null; }
  };
  const sw = killSwitch && typeof killSwitch === "object" &&
      typeof killSwitch.isPaused === "function" &&
      typeof killSwitch.pause === "function"
    ? killSwitch
    : createKillSwitch({
        paused: killSwitch === null ? paused : resolveKillSwitch(killSwitch),
      });
  let context = {
    creatives, enabled, plan, tier, route, turnCount,
    viewableToday, width, linkMode, link,
  };
  let stored = null;
  // One /ad open per rendered slot (Space101 concurrency): repeat
  // invokes for the same stored creative are duplicates, never a
  // second launch. A fresh eligible render re-arms; pause or an
  // ineligible render clears both.
  let opened = false;

  const hidden = (reasons) => ({
    eligible: false, reasons, creativeId: null, row: null,
    rejected: [], suppressed: [],
  });

  return Object.freeze({
    pause: (opts) => { stored = null; opened = false; return sw.pause(opts); },
    resume: (opts) => sw.resume(opts),
    isPaused: () => sw.isPaused(),
    killSwitch: sw,
    update(patch = {}) {
      // Allowlisted session facts only (Space132 privacy audit):
      // unknown patch fields are never read or stored, and
      // killSwitch/paused can never be patched in.
      const src = patch && typeof patch === "object" ? patch : {};
      const rest = {};
      for (const field of ["creatives", "enabled", "plan", "tier",
        "route", "turnCount", "viewableToday", "width", "linkMode",
        "link"])
        if (src[field] !== undefined) rest[field] = src[field];
      context = { ...context, ...rest };
      if (shared && "viewableToday" in rest) {
        const current = sharedTotal();
        const next = rest.viewableToday;
        try {
          shared.viewableToday =
            Number.isInteger(current) && current >= 0 &&
            Number.isInteger(next) && next >= 0
              ? Math.max(current, next)
              : current === undefined ? next : current;
        } catch { /* frozen shared state: render reads fail closed */ }
      }
    },
    render() {
      if (sw.isPaused()) { stored = null; opened = false; return hidden([KILL_SWITCH_REASON]); }
      const gate = houseAdEligibility({
        enabled: context.enabled, killSwitch: false,
        tier: context.plan ?? context.tier, route: context.route,
        turnCount: context.turnCount,
        viewableToday: shared ? sharedTotal() : context.viewableToday,
      });
      if (!gate.eligible) { stored = null; opened = false; return hidden([gate.reason]); }
      const decision = guardedNextAd({
        creatives: context.creatives, link: context.link,
        plan: context.plan ?? context.tier, route: context.route,
        turnCount: context.turnCount,
        viewableTodayHouseTotal:
          shared ? sharedTotal() : context.viewableToday,
        width: context.width, linkMode: context.linkMode,
        enabled: context.enabled,
      });
      stored = decision.eligible
        ? context.creatives.find((c) => c?.id === decision.creativeId) ?? null
        : null;
      opened = false;
      return decision;
    },
    invokeAd(input = "/ad") {
      if (sw.isPaused()) {
        stored = null;
        opened = false;
        return {
          handled: true, opened: false, duplicate: false,
          reasons: [KILL_SWITCH_REASON],
          creativeId: null, destinationUrl: null,
        };
      }
      if (input !== "/ad" || !stored)
        return {
          handled: input === "/ad", opened: false, duplicate: false,
          reasons: ["no_stored_ad"], creativeId: null,
          destinationUrl: null,
        };
      if (typeof open !== "function")
        return {
          handled: true, opened: false, duplicate: false,
          reasons: ["opener_missing"], creativeId: stored.id ?? null,
          destinationUrl: null,
        };
      if (opened)
        return {
          handled: true, opened: false, duplicate: true,
          reasons: [], creativeId: stored.id ?? null,
          destinationUrl: null,
        };
      const destinationUrl = stored.destinationUrl;
      opened = true;
      open(destinationUrl);
      return {
        handled: true, opened: true, duplicate: false, reasons: [],
        creativeId: stored.id ?? null, destinationUrl,
      };
    },
    snapshot: () => Object.freeze({
      paused: sw.isPaused(),
      enabled: context.enabled === true,
      storedCreativeId: sw.isPaused() ? null : stored?.id ?? null,
    }),
  });
}
