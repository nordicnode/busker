// Abuse/fraud guard for Busker CLI house ads (section 8).
//
// Local, session-scoped sanity check over the impression event
// stream (served/viewable/clicked) before the host forwards an
// event to the counting endpoint. It looks for shapes a genuine
// slot cannot produce: viewable/clicked for an impression that
// was never served, an impression id reused for a different
// creative, claimed continuous focus longer than the wall time
// since the impression was served (forged focus), viewable
// claims below 1000ms, replay storms, served bursts far above
// the 60s rotation cadence, and viewable attempts past the
// house cap of 6. Signals score inside a sliding window;
// crossing the threshold quarantines the slot (host hides it,
// forwards nothing) for a cooldown. Hammering during
// quarantine never extends it.
//
// This is a courtesy brake, not a security boundary — a
// modified client can drop it; the backend cap/dedupe/receipt
// rules remain authoritative. It grants nothing: placeholder
// creatives still serve nothing, revenue stays 0, and a clean
// verdict is not eligibility.
//
// No identity tracking: events are read field-by-field from an
// allowlist (type, impressionId, creativeId, focusedContinuousMs,
// userAction); prompt/code/path/repo/remote/destination/
// headline/identity/install-hash fields are never accessed.
// Impression ids live only in bounded in-memory state for the
// session and are never echoed in verdicts or snapshots.
// Pure/host-injected: no network, storage, env or clock; the
// host supplies nowMs on every call and recreates the guard
// per local day (the counted-viewable tally is session state).
//
// Fail closed: junk events/clocks are denied, capacity denies
// rather than evicting active impressions (eviction would
// reopen replay), and host config can only TIGHTEN defaults
// (lower thresholds/burst limit, longer quarantine), never
// loosen them — mirroring the cap-6 clamp.
//
// Adapted selective landing (Space123): cap imported from
// overlay.mjs (HOUSE_AD_DAILY_CAP) and VIEWABLE_FOCUS_MS pinned
// locally — cli ads.mjs is not on main.

import { HOUSE_AD_DAILY_CAP as DAILY_VIEWABLE_CAP } from "./overlay.mjs";

const VIEWABLE_FOCUS_MS = 1000;

export const ABUSE_REASON = "abuse_quarantine";
export const ABUSE_INVALID_REASON = "invalid_input";
export const ABUSE_CAPACITY_REASON = "abuse_capacity";

export const ABUSE_EVENT_TYPES = Object.freeze([
  "served", "viewable", "clicked",
]);

// Closed signal taxonomy with fixed weights. One odd event
// (a legit retry duplicate, a fast click) never quarantines;
// repeated or impossible shapes do.
export const ABUSE_SIGNALS = Object.freeze({
  duplicate_event: 1,        // replay of (impressionId, type)
  click_without_viewable: 1, // possible legitimately, once
  viewable_below_1000ms: 2,  // claim the slot cannot make
  negative_dwell: 2,         // event before its served stamp
  served_burst: 2,           // distinct served above cadence
  cap_busting: 2,            // viewable attempt past cap 6
  unknown_impression: 3,     // viewable/clicked, never served
  creative_mismatch: 3,      // id reused for another creative
  focus_forged: 3,           // focus claim > elapsed wall time
});

export const DEFAULT_ABUSE_CONFIG = Object.freeze({
  // Score at/above this inside the window quarantines.
  threshold: 6,
  windowMs: 600_000,        // 10min signal window
  quarantineMs: 900_000,    // 15min slot quarantine
  // Distinct served impressions per burst window; legit is
  // ~1/min rotation plus session starts.
  servedBurstLimit: 10,
  servedBurstWindowMs: 60_000,
  // Wall-clock tolerance for focus claims (timer granularity).
  focusToleranceMs: 250,
  maxImpressions: 512,
  impressionTtlMs: 3_600_000, // prune served state after 1h
});

export const MAX_QUARANTINE_MS = 86_400_000; // 1d tightening cap

const TYPES = new Set(ABUSE_EVENT_TYPES);
const CREATIVE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const isNow = (v) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;
const isToken = (t) =>
  typeof t === "string" && t.length >= 1 && t.length <= 128 &&
  ![...t].some((ch) => ch.codePointAt(0) < 32 ||
    ch.codePointAt(0) === 127) && !t.includes(";");

// Sanitize host config: junk falls back to defaults and valid
// values can only tighten (lower threshold/burst limit/TTL,
// longer window/quarantine, smaller focus tolerance).
export function normalizeAbuseConfig(input) {
  const src = input && typeof input === "object" ? input : {};
  const d = DEFAULT_ABUSE_CONFIG;
  const int = (v) => Number.isInteger(v) && v > 0;
  return Object.freeze({
    threshold: int(src.threshold)
      ? Math.min(src.threshold, d.threshold) : d.threshold,
    windowMs: int(src.windowMs)
      ? Math.min(Math.max(src.windowMs, d.windowMs), MAX_QUARANTINE_MS)
      : d.windowMs,
    quarantineMs: int(src.quarantineMs)
      ? Math.min(Math.max(src.quarantineMs, d.quarantineMs),
          MAX_QUARANTINE_MS)
      : d.quarantineMs,
    servedBurstLimit: int(src.servedBurstLimit)
      ? Math.min(src.servedBurstLimit, d.servedBurstLimit)
      : d.servedBurstLimit,
    servedBurstWindowMs: int(src.servedBurstWindowMs)
      ? Math.min(Math.max(src.servedBurstWindowMs,
          d.servedBurstWindowMs), MAX_QUARANTINE_MS)
      : d.servedBurstWindowMs,
    focusToleranceMs: Number.isInteger(src.focusToleranceMs) &&
        src.focusToleranceMs >= 0
      ? Math.min(src.focusToleranceMs, d.focusToleranceMs)
      : d.focusToleranceMs,
    maxImpressions: int(src.maxImpressions)
      ? Math.min(src.maxImpressions, d.maxImpressions)
      : d.maxImpressions,
    impressionTtlMs: int(src.impressionTtlMs)
      ? Math.min(src.impressionTtlMs, d.impressionTtlMs)
      : d.impressionTtlMs,
  });
}

export function createAdsAbuseGuard({ config } = {}) {
  const cfg = normalizeAbuseConfig(config);
  // impressionId -> { creativeId, servedAt, types:Set }
  const impressions = new Map();
  let signals = []; // { at, signal, weight } ascending
  let servedStamps = []; // distinct served, ascending
  let countedViewable = 0;
  let quarantineUntil = 0;
  let lastAt = null;

  const prune = (nowMs) => {
    signals = signals.filter((s) => s.at > nowMs - cfg.windowMs);
    servedStamps = servedStamps.filter(
      (t) => t > nowMs - cfg.servedBurstWindowMs);
    for (const [id, imp] of impressions)
      if (imp.servedAt <= nowMs - cfg.impressionTtlMs)
        impressions.delete(id);
  };
  const score = () => signals.reduce((n, s) => n + s.weight, 0);

  function verdict(allowed, reason, nowMs, fired) {
    return Object.freeze({
      allowed, reason,
      signals: Object.freeze([...fired]),
      score: score(), threshold: cfg.threshold,
      quarantined: quarantineUntil > nowMs,
      quarantineUntil: quarantineUntil > nowMs ? quarantineUntil : null,
      retryAfterMs: quarantineUntil > nowMs
        ? quarantineUntil - nowMs : 0,
      countedViewable, cap: DAILY_VIEWABLE_CAP,
      revenue: 0,
    });
  }

  // Inspect one impression event before forwarding/counting.
  // Only allowlisted fields are read; anything else on the
  // object is never accessed.
  function inspect(event, nowMs) {
    if (!isNow(nowMs))
      return Object.freeze({
        allowed: false, reason: ABUSE_INVALID_REASON,
        signals: Object.freeze([]), score: score(),
        threshold: cfg.threshold, quarantined: false,
        quarantineUntil: null, retryAfterMs: null,
        countedViewable, cap: DAILY_VIEWABLE_CAP, revenue: 0,
      });
    prune(nowMs);
    if (quarantineUntil > nowMs)
      // Denied, unrecorded: hammering cannot extend quarantine.
      return verdict(false, ABUSE_REASON, nowMs, []);
    if (quarantineUntil) { // expired: fresh signal history
      quarantineUntil = 0;
      signals = [];
    }

    const src = event && typeof event === "object" ? event : {};
    const type = src.type;
    const impressionId = src.impressionId;
    const creativeId = src.creativeId;
    const focusedContinuousMs = src.focusedContinuousMs;
    const userAction = src.userAction;
    if (!TYPES.has(type) || !isToken(impressionId) ||
        typeof creativeId !== "string" || !CREATIVE_ID.test(creativeId))
      return verdict(false, ABUSE_INVALID_REASON, nowMs, []);

    const fired = [];
    const fire = (signal) => {
      fired.push(signal);
      signals.push({ at: nowMs, signal, weight: ABUSE_SIGNALS[signal] });
    };
    const imp = impressions.get(impressionId);

    if (lastAt !== null && nowMs < lastAt) fire("negative_dwell");

    if (type === "served") {
      if (imp && imp.creativeId !== creativeId) {
        fire("creative_mismatch");
      } else if (imp) {
        fire("duplicate_event");
      } else if (impressions.size >= cfg.maxImpressions) {
        return verdict(false, ABUSE_CAPACITY_REASON, nowMs, fired);
      } else {
        impressions.set(impressionId,
          { creativeId, servedAt: nowMs, types: new Set(["served"]) });
        servedStamps.push(nowMs);
        if (servedStamps.length > cfg.servedBurstLimit)
          fire("served_burst");
      }
    } else {
      if (!imp) {
        fire("unknown_impression");
      } else if (imp.creativeId !== creativeId) {
        fire("creative_mismatch");
      } else if (imp.types.has(type)) {
        fire("duplicate_event");
      } else {
        if (nowMs < imp.servedAt) fire("negative_dwell");
        if (type === "viewable") {
          const focus = typeof focusedContinuousMs === "number" &&
            Number.isFinite(focusedContinuousMs)
            ? focusedContinuousMs : null;
          if (userAction !== true &&
              (focus === null || focus < VIEWABLE_FOCUS_MS))
            fire("viewable_below_1000ms");
          if (focus !== null &&
              focus > nowMs - imp.servedAt + cfg.focusToleranceMs)
            fire("focus_forged");
          if (countedViewable >= DAILY_VIEWABLE_CAP)
            fire("cap_busting");
        }
        if (type === "clicked" && !imp.types.has("viewable"))
          fire("click_without_viewable");
        // Record the type even when signalled, so repeats read
        // as duplicates; only a signal-free viewable counts
        // toward the cap tally.
        imp.types.add(type);
        if (type === "viewable" && fired.length === 0)
          countedViewable += 1;
      }
    }
    lastAt = lastAt === null ? nowMs : Math.max(lastAt, nowMs);

    if (score() >= cfg.threshold) {
      quarantineUntil = nowMs + cfg.quarantineMs;
      return verdict(false, ABUSE_REASON, nowMs, fired);
    }
    // Any fired signal denies this event (fail closed); clean
    // events pass. A single legit duplicate/fast click denies
    // only itself, far below the quarantine threshold.
    return verdict(fired.length === 0,
      fired.length === 0 ? "none" : fired[0], nowMs, fired);
  }

  const api = {
    config: cfg,
    inspect,
    // Peek for slot rendering: hide while quarantined.
    check(nowMs) {
      if (!isNow(nowMs))
        return Object.freeze({
          allowed: false, reason: ABUSE_INVALID_REASON,
          quarantined: false, retryAfterMs: null, score: score(),
        });
      prune(nowMs);
      const quarantined = quarantineUntil > nowMs;
      return Object.freeze({
        allowed: !quarantined,
        reason: quarantined ? ABUSE_REASON : "none",
        quarantined,
        retryAfterMs: quarantined ? quarantineUntil - nowMs : 0,
        score: score(),
      });
    },
    // Counts only — no impression ids, no identity, no stamps.
    snapshot(nowMs) {
      if (isNow(nowMs)) prune(nowMs);
      const bySignal = {};
      for (const s of signals)
        bySignal[s.signal] = (bySignal[s.signal] ?? 0) + 1;
      return Object.freeze({
        score: score(), threshold: cfg.threshold,
        signals: Object.freeze(bySignal),
        impressions: impressions.size,
        countedViewable, cap: DAILY_VIEWABLE_CAP,
        quarantined: isNow(nowMs) && quarantineUntil > nowMs,
        quarantineUntil: quarantineUntil || null,
        revenue: 0,
      });
    },
  };
  return Object.freeze(api);
}
