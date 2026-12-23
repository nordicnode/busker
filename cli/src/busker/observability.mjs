// Ads observability for Busker CLI house ads (section 8).
//
// Operational signal only: what the slot decided and whether
// served/viewable/clicked counted, in closed taxonomies with
// bucketed numbers. NEVER prompt, code, path, repo, remote,
// destination, headline, identity or free-form text logging:
// events are built field-by-field from an allowlist, unknown
// fields are never read (not even spread), reasons/outcomes/
// plans/link modes/terminal families are closed sets, creative
// ids must match a narrow id pattern, coarse tags go through
// extractContextTags (closed vocabularies), and timestamps are
// truncated to the minute. Revenue is always exactly 0 and
// house-only at launch; no input can log money.
//
// Pure/host-injected: no network, storage, env or clock. The
// host supplies timestamps and an optional sink; sink failures
// are swallowed and counted, never breaking the ad slot.
//
// Adapted selective landing (Space111): cap imported from
// overlay.mjs (HOUSE_AD_DAILY_CAP) — cli ads.mjs is not on main.

import { HOUSE_AD_DAILY_CAP as DAILY_VIEWABLE_CAP } from "./overlay.mjs";
import { extractContextTags, contextTagList } from "./context-tags.mjs";

export const OBSERVABILITY_EVENT_TYPES = Object.freeze([
  "decision", "served", "viewable", "clicked", "suppressed",
  "kill_switch", "cap", "rotation", "store", "error",
]);

export const OBSERVABILITY_OUTCOMES = Object.freeze([
  "ok", "served", "suppressed", "counted", "duplicate",
  "refused", "paused", "resumed", "error",
]);

// Closed reason taxonomy (canonical spellings from the package).
export const OBSERVABILITY_REASONS = Object.freeze([
  "none", "kill_switch", "ads_disabled", "no_approved_creative",
  "not_approved", "plan_not_free_or_guest", "first_turns_suppressed",
  "daily_cap_reached", "width_below_32",
  "paid_creative_takes_precedence", "aggregate_cap_undecided",
  "aggregate_cap_reached", "campaign_cap_reached",
  "direct_suppressed_house_only_launch",
  "affiliate_suppressed_house_only_launch",
  "gravity_research_only_suppressed",
  "ethicalads_research_only_suppressed",
  "carbon_research_only_suppressed",
  "network_suppressed_house_only_launch",
  "paid_suppressed_house_only_launch", "not_house_creative",
  "no_current_impression", "render_suppressed", "invalid_input",
  "store_error", "store_lock_error", "corrupt_fail_closed",
  "abuse_quarantine", "abuse_capacity",
  "unknown_reason",
]);

const PLANS = new Set(["free", "guest", "plus", "byok", "unknown"]);
const LINK_MODES = new Set(["plain", "osc8", "none"]);
const TERMINALS = new Set([
  "iterm2", "windows_terminal", "gnome", "vte", "plain", "unknown",
]);
const TYPES = new Set(OBSERVABILITY_EVENT_TYPES);
const OUTCOMES = new Set(OBSERVABILITY_OUTCOMES);
const REASONS = new Set(OBSERVABILITY_REASONS);
const CREATIVE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const DURATION_BUCKETS_MS = Object.freeze(
  [10, 50, 100, 300, 1000, Infinity]);
export const MAX_CREATIVE_IDS = 32;
export const DEFAULT_MAX_EVENTS = 1000;

const bucketDuration = (v) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
  const b = DURATION_BUCKETS_MS.find((x) => v <= x);
  return b === Infinity ? "gt1000" : `le${b}`;
};
const bucketWidth = (v) =>
  typeof v !== "number" || !Number.isFinite(v) || v < 0 ? null
  : v < 32 ? "lt32" : v < 80 ? "32_79" : v < 120 ? "80_119" : "ge120";
const bucketTurns = (v) =>
  !Number.isInteger(v) || v < 0 ? null
  : v <= 3 ? "le3" : v <= 10 ? "4_10" : "gt10";
const clampCapCount = (v) =>
  Number.isInteger(v) && v >= 0 ? Math.min(v, DAILY_VIEWABLE_CAP) : null;

// Sanitize one raw host event into a log-safe record, or null
// when the type is not in the closed set. Only allowlisted
// fields are accessed; sensitive/unknown fields are untouched.
export function sanitizeAdsEvent(input) {
  if (!input || typeof input !== "object") return null;
  const type = input.type;
  if (!TYPES.has(type)) return null;
  const reasonRaw = input.reason;
  const outcomeRaw = input.outcome;
  const planRaw = input.plan;
  const linkRaw = input.linkMode;
  const termRaw = input.terminalFamily;
  const creativeRaw = input.creativeId;
  const atRaw = input.atMs;
  const tagsIn = input.tags;
  const event = {
    type,
    outcome: OUTCOMES.has(outcomeRaw) ? outcomeRaw : "ok",
    reason: reasonRaw === undefined || reasonRaw === null ? "none"
      : REASONS.has(reasonRaw) ? reasonRaw : "unknown_reason",
    houseOnly: true,
    revenue: 0,
  };
  if (PLANS.has(planRaw)) event.plan = planRaw;
  if (LINK_MODES.has(linkRaw)) event.linkMode = linkRaw;
  if (TERMINALS.has(termRaw)) event.terminalFamily = termRaw;
  if (typeof creativeRaw === "string" && CREATIVE_ID.test(creativeRaw))
    event.creativeId = creativeRaw;
  const viewableToday = clampCapCount(input.viewableTodayHouseTotal);
  if (viewableToday !== null) event.viewableToday = viewableToday;
  const duration = bucketDuration(input.durationMs);
  if (duration) event.durationBucketMs = duration;
  const width = bucketWidth(input.width);
  if (width) event.widthBucket = width;
  const turns = bucketTurns(input.turnCount);
  if (turns) event.turnBucket = turns;
  if (typeof input.servable === "boolean") event.servable = input.servable;
  if (typeof input.paused === "boolean") event.paused = input.paused;
  if (tagsIn && typeof tagsIn === "object") {
    const tags = contextTagList(extractContextTags(tagsIn));
    if (tags.length) event.tags = Object.freeze(tags);
  }
  if (typeof atRaw === "number" && Number.isFinite(atRaw) && atRaw >= 0)
    event.atMinute = Math.floor(atRaw / 60000) * 60000;
  return Object.freeze(event);
}

const inc = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
const toObj = (map) => Object.freeze(Object.fromEntries(
  [...map.entries()].sort(([a], [b]) => a < b ? -1 : 1)));

// Bounded in-memory observer. Aggregates are cardinality-capped
// (closed taxonomies; creative ids beyond MAX_CREATIVE_IDS fold
// into "other"). Optional sink receives sanitized events only.
export function createAdsObserver({ sink = null, maxEvents } = {}) {
  const cap = Number.isInteger(maxEvents) && maxEvents > 0
    ? Math.min(maxEvents, 100000) : DEFAULT_MAX_EVENTS;
  const events = [];
  const byType = new Map(), byReason = new Map(),
    byOutcome = new Map(), byCreative = new Map(),
    byDuration = new Map();
  let recorded = 0, droppedInvalid = 0, evicted = 0, sinkErrors = 0;

  function record(input) {
    let event;
    try { event = sanitizeAdsEvent(input); }
    catch { event = null; }
    if (!event) { droppedInvalid++; return null; }
    recorded++;
    inc(byType, event.type); inc(byReason, event.reason);
    inc(byOutcome, event.outcome);
    if (event.durationBucketMs) inc(byDuration, event.durationBucketMs);
    if (event.creativeId) {
      const known = byCreative.has(event.creativeId) ||
        byCreative.size < MAX_CREATIVE_IDS;
      inc(byCreative, known ? event.creativeId : "other");
    }
    events.push(event);
    if (events.length > cap) { events.shift(); evicted++; }
    if (typeof sink === "function") {
      try { sink(event); } catch { sinkErrors++; }
    }
    return event;
  }

  function snapshot() {
    return Object.freeze({
      houseOnly: true, revenue: 0,
      recorded, droppedInvalid, evicted, sinkErrors,
      buffered: events.length, maxEvents: cap,
      byType: toObj(byType), byReason: toObj(byReason),
      byOutcome: toObj(byOutcome), byCreative: toObj(byCreative),
      byDurationBucketMs: toObj(byDuration),
    });
  }

  return Object.freeze({
    record, snapshot,
    events: () => Object.freeze([...events]),
  });
}

// Map an ads decision (nextAd/overlay-shaped) to one event.
// Reads only decision/reason/creative id shape fields.
export function observeAdsDecision(observer, decision, context = {}) {
  const d = decision && typeof decision === "object" ? decision : {};
  const row = d.row ?? d.ad ?? null;
  return observer.record({
    type: "decision",
    outcome: row ? "served" : "suppressed",
    reason: d.reason ?? (row ? "none" : "no_approved_creative"),
    creativeId: d.creativeId ?? d.id ??
      (row && typeof row === "object" ? row.id : undefined),
    plan: context.plan, linkMode: context.linkMode,
    terminalFamily: context.terminalFamily, tags: context.tags,
    width: context.width, turnCount: context.turnCount,
    durationMs: context.durationMs, atMs: context.atMs,
    viewableTodayHouseTotal: context.viewableTodayHouseTotal,
    paused: context.paused,
  });
}

export function formatAdsMetrics(snapshot) {
  const s = snapshot && typeof snapshot === "object" ? snapshot : {};
  const lines = [
    `ads houseOnly=true revenue=0 recorded=${s.recorded ?? 0} ` +
    `droppedInvalid=${s.droppedInvalid ?? 0} ` +
    `sinkErrors=${s.sinkErrors ?? 0}`,
  ];
  for (const [name, map] of [
    ["type", s.byType], ["reason", s.byReason],
    ["outcome", s.byOutcome], ["durationBucketMs", s.byDurationBucketMs],
  ]) {
    if (!map || typeof map !== "object") continue;
    for (const k of Object.keys(map).sort())
      lines.push(`ads_${name}{${name}="${k}"} ${map[k]}`);
  }
  return lines.join("\n") + "\n";
}

export const toJsonLines = (events) =>
  (Array.isArray(events) ? events : [])
    .map((e) => JSON.stringify(sanitizeAdsEvent(e) ?? {
      type: "error", outcome: "error", reason: "invalid_input",
      houseOnly: true, revenue: 0,
    })).join("\n") + ((events?.length) ? "\n" : "");
