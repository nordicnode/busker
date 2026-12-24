// Overlay session adapter: the stateful host surface for the
// house-ad slot (counters, rotation, focus measurement).
//
// Source: nordicnode009@gmail.com Space153 overlay session adapter
// (55f285f3), the one Space153 file PR #174 did not land because it
// imported Space-only cli ads.mjs/ad-command.mjs/rotation-store.mjs/
// impression.mjs. This is the selective main-native landing: same
// session contract, wired to main modules only — ads-command.mjs
// nextAd (house-only guard + approved/approver + eligibility),
// overlay.mjs houseAdEligibility/noColorRequested, kill-switch.mjs
// createKillSwitch/resolveKillSwitch, usage.mjs placeholders.
// Rotation timing mirrors backend house.mjs (60s rotate, idle
// freeze after 3 shown + 30s idle, one step only, no burst) and
// viewable mirrors backend impression.mjs (>=1000ms continuous
// focus or user action; only viewable consumes cap 6/day total).
//
// Serving stays disabled as shipped: enabled defaults false and
// the default creatives are the pending placeholders, which never
// render. A host must explicitly enable with approved house
// creatives. BYOK/Plus never carry ads, first 3 turns hidden,
// kill switch hides everything and clears the stored creative so
// resume alone never re-arms a stale ad. Ads are CLI chrome only,
// never model output; no prompt/code/path/identity is read,
// stored, or forwarded — session facts are allowlisted and
// killSwitch/paused can never be patched in by an update.
//
// Pure/host-injected: no network, storage, env reads of its own
// (env is host-supplied for NO_COLOR only), and no clock — the
// host passes nowMs/lastActivityMs to tick().

import { nextAd } from "./ads-command.mjs";
import {
  createKillSwitch,
  KILL_SWITCH_REASON,
  resolveKillSwitch,
} from "./kill-switch.mjs";
import {
  HOUSE_AD_DAILY_CAP,
  HOUSE_AD_PER_AD_CAP,
  HOUSE_AD_PER_AD_CAP_REASON,
  creativeExpiryReason,
  houseAdEligibility,
  perAdViewableCount,
  noColorRequested,
  normalizePlan,
} from "./overlay.mjs";
import { PLACEHOLDER_HOUSE_CREATIVES } from "./usage.mjs";

export const OVERLAY_ROTATE_MS = 60_000;
export const OVERLAY_FREEZE_IDLE_MS = 30_000;
export const OVERLAY_FREEZE_AFTER_SHOWN = 3;
export const OVERLAY_VIEWABLE_FOCUS_MS = 1_000;

const SESSION_FIELDS = [
  "creatives", "enabled", "plan", "tier", "route", "turnCount",
  "viewableToday", "viewableByCreative", "width", "linkMode",
];
const isCount = (v) => Number.isInteger(v) && v >= 0;

export function createOverlaySession({
  creatives = PLACEHOLDER_HOUSE_CREATIVES,
  enabled = false,
  killSwitch = null,
  paused = false,
  plan,
  tier = "guest",
  route = undefined,
  turnCount = 0,
  viewableToday = 0,
  viewableByCreative = undefined,
  width = 80,
  linkMode = "plain",
  env = {},
  open = null,
  sharedState = null,
  nowMs = null,
} = {}) {
  const shared = sharedState && typeof sharedState === "object" &&
      !Array.isArray(sharedState)
    ? sharedState : null;
  const sharedTotal = () => {
    try { return shared.viewableToday; } catch { return null; }
  };
  // Host-owned switch: a createKillSwitch object is used as-is, any
  // other source (function/{paused}/value) is resolved fresh on
  // every entry point so a host flip takes effect immediately.
  const ownSwitch = killSwitch && typeof killSwitch === "object" &&
      typeof killSwitch.isPaused === "function" &&
      typeof killSwitch.pause === "function"
    ? killSwitch
    : killSwitch === null
      ? createKillSwitch({ paused })
      : null;
  const isPausedNow = () =>
    ownSwitch ? ownSwitch.isPaused() : resolveKillSwitch(killSwitch);

  // Per-ad viewable counts (cap 3/ad/day, Space165): seeded from
  // the host/shared map, merged max-only so a stale session can
  // never resurrect per-ad headroom either.
  const seedPerAd = (map) => {
    const out = {};
    if (map && typeof map === "object" && !Array.isArray(map)) {
      try {
        for (const [id, value] of Object.entries(map))
          if (typeof id === "string" && id)
            out[id] = perAdViewableCount(map, id) ?? HOUSE_AD_PER_AD_CAP;
      } catch { /* junk map: counts stay empty, render gate reads raw */ }
    }
    return out;
  };
  let context = {
    creatives, enabled, plan, tier, route, turnCount,
    viewableToday, width, linkMode,
    viewableByCreative: seedPerAd(viewableByCreative ??
      (() => { try { return shared?.viewableByCreative; }
               catch { return undefined; } })()),
  };
  let stored = null; // creative object of the live impression
  let impressionSeq = 0;
  let impressionId = null;
  let viewableCounted = false;
  let opened = false;
  const counters = { served: 0, viewable: 0, clicked: 0 };
  // Rotation: index into the approved set (nextAd picks mod count),
  // shown counts impressions served this session.
  let rotationIndex = 0;
  let shown = 0;
  let nextRotationAtMs = Number.isFinite(nowMs)
    ? nowMs + OVERLAY_ROTATE_MS : null;
  let lastNowMs = Number.isSafeInteger(nowMs) && nowMs >= 0
    ? nowMs : null;
  let frozen = false;
  let frozenAtMs = null;
  let freezeExemptNext = false;

  const effectiveViewableToday = () =>
    shared ? sharedTotal() : context.viewableToday;
  const effectivePerAd = () => {
    if (!shared) return context.viewableByCreative;
    let raw;
    try { raw = shared.viewableByCreative; } catch { raw = undefined; }
    if (raw === undefined) return context.viewableByCreative;
    const merged = { ...context.viewableByCreative };
    for (const [id, value] of Object.entries(seedPerAd(raw)))
      merged[id] = Math.max(merged[id] ?? 0, value);
    return merged;
  };
  const planOf = () => context.plan ?? context.tier;
  const clearStored = () => {
    stored = null;
    impressionId = null;
    viewableCounted = false;
    opened = false;
  };
  // Eligibility re-check for counting: the facts may have changed
  // (plan/route/turn/kill/shared cap) since the row rendered.
  const gateNow = () => houseAdEligibility({
    enabled: context.enabled === true,
    killSwitch: isPausedNow(),
    tier: planOf(),
    route: context.route,
    turnCount: context.turnCount,
    viewableToday: effectiveViewableToday(),
  });
  const bumpViewableToday = () => {
    const current = effectiveViewableToday();
    const next = isCount(current) ? current + 1 : null;
    if (next === null) return false;
    if (shared) {
      try { shared.viewableToday = next; } catch { return false; }
      if (sharedTotal() !== next) return false;
    }
    context = { ...context, viewableToday: next };
    return true;
  };
  // Count the live impression viewable exactly once, only while
  // still eligible and under the daily cap. Returns the reason
  // when it does not count.
  const countViewable = () => {
    if (!stored) return "no_stored_ad";
    if (viewableCounted) return "already_counted";
    const gate = gateNow();
    if (!gate.eligible) return gate.reason;
    // Per-ad cap rechecked at counting: a shared session may have
    // taken this creative to 3 since the row rendered.
    const perAd = effectivePerAd();
    const mine = perAdViewableCount(perAd, stored.id) ??
      HOUSE_AD_PER_AD_CAP;
    if (mine >= HOUSE_AD_PER_AD_CAP)
      return HOUSE_AD_PER_AD_CAP_REASON;
    // Preflight shared per-ad writability before consuming the
    // daily total, so a frozen map cannot burn cap uncounted.
    if (shared) {
      try {
        const raw = shared.viewableByCreative;
        if (raw !== undefined) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw))
            return HOUSE_AD_PER_AD_CAP_REASON;
          raw[stored.id] = raw[stored.id];
          if (perAdViewableCount(raw, stored.id) !==
              (raw[stored.id] === undefined ? 0 : mine) &&
              raw[stored.id] !== undefined)
            return HOUSE_AD_PER_AD_CAP_REASON;
        }
      } catch { return HOUSE_AD_PER_AD_CAP_REASON; }
    }
    if (!bumpViewableToday()) return "daily_cap_reached";
    const nextPerAd = { ...perAd, [stored.id]: mine + 1 };
    context = { ...context, viewableByCreative: nextPerAd };
    if (shared) {
      try {
        if (shared.viewableByCreative === undefined)
          shared.viewableByCreative = {};
        shared.viewableByCreative[stored.id] = mine + 1;
      } catch { /* total already counted; local count still caps */ }
    }
    viewableCounted = true;
    counters.viewable += 1;
    return null;
  };

  const session = {
    pause(opts) {
      clearStored();
      return ownSwitch ? ownSwitch.pause(opts) : false;
    },
    resume(opts) {
      return ownSwitch ? ownSwitch.resume(opts) : false;
    },
    isPaused: () => isPausedNow(),
    update(patch = {}) {
      const src = patch && typeof patch === "object" ? patch : {};
      const rest = {};
      // All-or-nothing snapshot: a throwing patch getter applies
      // nothing and drops the stored ad, never crashes the host.
      try {
        for (const field of SESSION_FIELDS) {
          const value = src[field];
          if (value !== undefined) rest[field] = value;
        }
      } catch {
        clearStored();
        return;
      }
      // The daily total never lowers: a stale session must not
      // resurrect cap headroom (shared-store rule, PR #174 slot).
      if ("viewableToday" in rest) {
        const current = effectiveViewableToday();
        if (isCount(current) && isCount(rest.viewableToday))
          rest.viewableToday = Math.max(current, rest.viewableToday);
        else if (isCount(current)) rest.viewableToday = current;
        if (shared && isCount(rest.viewableToday)) {
          try { shared.viewableToday = rest.viewableToday; }
          catch { /* frozen shared state: reads fail closed */ }
        }
      }
      if ("viewableByCreative" in rest) {
        const merged = { ...effectivePerAd() };
        for (const [id, value] of
            Object.entries(seedPerAd(rest.viewableByCreative)))
          merged[id] = Math.max(merged[id] ?? 0, value);
        rest.viewableByCreative = merged;
        if (shared) {
          try { shared.viewableByCreative = { ...merged }; }
          catch { /* frozen shared state: reads fail closed */ }
        }
      }
      context = { ...context, ...rest };
      // A plan/route/turn change that makes the slot ineligible
      // drops the stored creative immediately, so /ad and focus
      // can never act on an ad the session no longer qualifies for.
      if (stored && !gateNow().eligible) clearStored();
    },
    recordTurn() {
      // First-turns remainder (Space171): a junk/negative/string
      // turnCount never recovered (stuck suppressed forever, or a
      // string silently kept). A recorded turn is a real turn:
      // count from 0 conservatively so first-3 suppression still
      // applies in full before any slot can show.
      context = { ...context,
        turnCount: isCount(context.turnCount)
          ? context.turnCount + 1 : 1 };
      return context.turnCount;
    },
    render(opts = {}) {
      try {
        const n = opts?.nowMs;
        if (Number.isSafeInteger(n) && n >= 0) lastNowMs = n;
      } catch { /* junk clock: keep last known */ }
      if (isPausedNow()) {
        clearStored();
        return {
          eligible: false, reasons: [KILL_SWITCH_REASON],
          creativeId: null, row: null, rejected: [],
          impressionId: null,
        };
      }
      const decision = nextAd({
        creatives: context.creatives,
        plan: planOf(),
        route: context.route,
        turnCount: context.turnCount,
        viewableTodayHouseTotal: effectiveViewableToday(),
        viewableByCreative: effectivePerAd(),
        width: context.width,
        // NO_COLOR/CLICOLOR=0 wins over a host osc8 preference.
        linkMode: noColorRequested(env) ? "plain" : context.linkMode,
        index: rotationIndex,
        enabled: context.enabled === true,
        killSwitch: false,
        nowMs: lastNowMs,
      });
      if (!decision.eligible || decision.row === null) {
        clearStored();
        return { ...decision, impressionId: null };
      }
      let creative = null;
      if (Array.isArray(context.creatives)) {
        for (let i = 0; i < context.creatives.length; i++) {
          try {
            const c = context.creatives[i];
            if (c?.id === decision.creativeId) { creative = c; break; }
          } catch { /* junk creative cannot be the rendered one */ }
        }
      }
      if (!creative) {
        clearStored();
        return {
          eligible: false, reasons: ["no_approved_creative"],
          creativeId: null, row: null,
          rejected: decision.rejected, impressionId: null,
        };
      }
      // Re-rendering the same creative (resize, repaint) is the
      // same impression: no recount, focus/open state kept.
      if (!stored || stored.id !== creative.id) {
        stored = creative;
        impressionSeq += 1;
        impressionId = `imp-${impressionSeq}`;
        viewableCounted = false;
        opened = false;
        counters.served += 1;
        shown += 1;
      }
      return { ...decision, impressionId };
    },
    // Host timer entry point. Junk times/busy never rotate; a
    // long sleep rotates at most once (no burst catch-up); idle
    // sessions freeze after 3 shown until activity resumes, then
    // rotate one boundary after the activity (backend parity).
    tick({ nowMs: now, lastActivityMs } = {}) {
      if (!Number.isFinite(now) || !Number.isFinite(lastActivityMs))
        return { rotated: false, frozen };
      if (Number.isSafeInteger(now) && now >= 0) lastNowMs = now;
      // House expiry: a stored creative that expired while shown
      // is dropped at the next tick, never counted or opened.
      if (stored && creativeExpiryReason(stored, lastNowMs))
        clearStored();
      // Rotation enforcement (Space171): while paused/disabled/
      // ineligible the slot is hidden, so rotation must not
      // advance unseen and skip creatives; the boundary is
      // pushed out so resume does not burst-rotate either.
      if (isPausedNow() || !gateNow().eligible) {
        if (nextRotationAtMs !== null && now >= nextRotationAtMs)
          nextRotationAtMs = now + OVERLAY_ROTATE_MS;
        return { rotated: false, frozen };
      }
      if (nextRotationAtMs === null) {
        nextRotationAtMs = now + OVERLAY_ROTATE_MS;
        return { rotated: false, frozen };
      }
      const rotateOnce = (boundary) => {
        rotationIndex += 1;
        clearStored();
        frozen = false;
        frozenAtMs = null;
        freezeExemptNext = false;
        const next = boundary + OVERLAY_ROTATE_MS;
        nextRotationAtMs = next <= now ? now + OVERLAY_ROTATE_MS : next;
        return { rotated: true, frozen };
      };
      if (frozen) {
        if (lastActivityMs <= frozenAtMs)
          return { rotated: false, frozen };
        const resumeBoundary = lastActivityMs + OVERLAY_ROTATE_MS;
        if (now < resumeBoundary) {
          frozen = false;
          frozenAtMs = null;
          freezeExemptNext = true;
          nextRotationAtMs = resumeBoundary;
          return { rotated: false, frozen };
        }
        return rotateOnce(resumeBoundary);
      }
      if (now < nextRotationAtMs) return { rotated: false, frozen };
      const boundary = nextRotationAtMs;
      if (!freezeExemptNext && shown >= OVERLAY_FREEZE_AFTER_SHOWN &&
          boundary - lastActivityMs >= OVERLAY_FREEZE_IDLE_MS) {
        frozen = true;
        frozenAtMs = boundary;
        if (lastActivityMs > boundary)
          return session.tick({ nowMs: now, lastActivityMs });
        return { rotated: false, frozen };
      }
      return rotateOnce(boundary);
    },
    // Manual rotation (host-driven): next render picks the next
    // approved creative; the live impression is dropped.
    rotate() {
      if (isPausedNow() || !gateNow().eligible)
        return session.snapshot();
      rotationIndex += 1;
      clearStored();
      return session.snapshot();
    },
    // Focus measurement: viewable only at >=1000ms continuous
    // focus or explicit user action, counted once per impression,
    // and only viewable consumes the daily cap.
    recordFocus({ focusedContinuousMs, userAction = false } = {}) {
      if (isPausedNow()) {
        clearStored();
        return { counted: false, reasons: [KILL_SWITCH_REASON] };
      }
      if (stored && creativeExpiryReason(stored, lastNowMs))
        clearStored();
      if (!stored) return { counted: false, reasons: ["no_stored_ad"] };
      const viewable = userAction === true ||
        (Number.isFinite(focusedContinuousMs) &&
          focusedContinuousMs >= OVERLAY_VIEWABLE_FOCUS_MS);
      if (!viewable)
        return { counted: false, reasons: ["viewable_below_1000ms"] };
      const reason = countViewable();
      return reason
        ? { counted: false, reasons: [reason] }
        : { counted: true, reasons: [], impressionId };
    },
    invokeAd(input = "/ad") {
      if (isPausedNow()) {
        clearStored();
        return {
          handled: true, opened: false, duplicate: false,
          reasons: [KILL_SWITCH_REASON],
          creativeId: null, destinationUrl: null,
        };
      }
      if (stored && creativeExpiryReason(stored, lastNowMs))
        clearStored();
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
      // A click is a user action: it makes the impression
      // viewable (cap permitting) and counts clicked once.
      // Clicked itself never caps, so the open proceeds even if
      // the viewable count was refused at cap.
      const countReason = countViewable();
      // Cap refusals still open (clicked never caps); an
      // eligibility refusal (plan/route/first-turns/kill-pool
      // facts changed since render) must not open at all.
      if (countReason && countReason !== "already_counted" &&
          countReason !== "daily_cap_reached" &&
          countReason !== HOUSE_AD_PER_AD_CAP_REASON) {
        clearStored();
        return {
          handled: true, opened: false, duplicate: false,
          reasons: [countReason], creativeId: null,
          destinationUrl: null,
        };
      }
      const destinationUrl = stored.destinationUrl;
      opened = true;
      counters.clicked += 1;
      open(destinationUrl);
      return {
        handled: true, opened: true, duplicate: false, reasons: [],
        creativeId: stored.id ?? null, destinationUrl,
      };
    },
    snapshot: () => Object.freeze({
      paused: isPausedNow(),
      enabled: context.enabled === true,
      plan: normalizePlan(planOf()),
      route: typeof context.route === "string"
        ? context.route.trim().toLowerCase() : null,
      turnCount: context.turnCount,
      viewableToday: effectiveViewableToday(),
      dailyCap: HOUSE_AD_DAILY_CAP,
      perAdCap: HOUSE_AD_PER_AD_CAP,
      viewableByCreative: Object.freeze({ ...effectivePerAd() }),
      counters: Object.freeze({ ...counters }),
      rotationIndex,
      shown,
      frozen,
      storedCreativeId: isPausedNow() ? null : stored?.id ?? null,
      impressionId: isPausedNow() ? null : impressionId,
    }),
  };
  return Object.freeze(session);
}
