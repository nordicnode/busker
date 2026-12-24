// `/usage` ads transparency for Busker CLI house ads (section 8).
//
// Adapted on landing (HAL): Space version imported ads.mjs /
// approval.mjs, which are not on main. Constants come from main
// overlay.mjs (cap 6, first 3 turns), placeholder creatives
// mirror backend house.mjs PLACEHOLDER_HOUSE_CREATIVES exactly
// (waitlist/github/plus/sponsor, pending, .example, advertiser
// Busker), servable checks use main overlay renderableHouseAd +
// suppression guard + explicit approval fields, and eligibility
// reasons mirror the backend. Everything else is verbatim in
// substance from the Space package. This module is NOT wired
// into the existing `busker usage` command (overlay.mjs
// fetchUsage, GET /v1/usage) and does not claim /usage is live
// in fork chrome; a host must wire createUsageCommand/runUsage.
//
// The user can always ask what the ad slot did: plan eligibility,
// today's served/viewable/clicked counters (separate), the settled
// cap of 6 viewable/day/user total house, whether the kill switch
// has paused ads, which house creatives exist and whether any can
// serve, and the coarse context tags in play. Revenue is reported
// as exactly zero, always: launch is house-only placeholder
// creatives (pending, .example, never approvable), direct /
// affiliate / sponsor / network ads are suppressed, and no input
// field can make this report claim money was earned, credited or
// owed. Any revenue-shaped field in host state is ignored, never
// echoed.
//
// Allowlist only: the report is built field by field from host
// state; destinations, display domains, headlines, prompts, code,
// paths, repos and identity data are never read into it. Creatives
// are summarised as id/advertiser/status/servable only. Tags go
// through extractContextTags (closed vocabularies), so a tag can
// never carry content. Pure/host-injected: no network, storage,
// env or clock of its own.

import {
  contextTagList, extractContextTags, parseContextTagList,
} from "./context-tags.mjs";
import { resolveKillSwitch } from "./kill-switch.mjs";
import {
  HOUSE_AD_DAILY_CAP, HOUSE_AD_FIRST_TURNS_SUPPRESSED,
  renderableHouseAd,
} from "./overlay.mjs";
import { isSuppressed } from "./suppression.mjs";

export const USAGE_COMMAND = "/usage";
export const USAGE_ADS_COMMAND = "/usage ads";
const LABEL = "[Ad]";

// Mirror of backend house.mjs placeholders (see header). Pending,
// .example, not servable; destinations are never echoed here.
export const PLACEHOLDER_HOUSE_CREATIVES = Object.freeze([
  { id: "waitlist", headline: "Join the Busker waitlist for launch updates", displayDomain: "busker.example", destinationUrl: "https://busker.example/waitlist", advertiser: "Busker", status: "pending", approvedBy: null, approvedAt: null, impressionId: null },
  { id: "github", headline: "Star Busker on GitHub to follow development", displayDomain: "busker.example", destinationUrl: "https://busker.example/github", advertiser: "Busker", status: "pending", approvedBy: null, approvedAt: null, impressionId: null },
  { id: "plus", headline: "Join the Busker Plus waitlist for early access", displayDomain: "busker.example", destinationUrl: "https://busker.example/plus", advertiser: "Busker", status: "pending", approvedBy: null, approvedAt: null, impressionId: null },
  { id: "sponsor", headline: "Sponsor Busker to reach terminal-first developers", displayDomain: "busker.example", destinationUrl: "https://busker.example/sponsor", advertiser: "Busker", status: "pending", approvedBy: null, approvedAt: null, impressionId: null },
].map(Object.freeze));

export const USAGE_HELP = `usage: /usage [ads]

Show ads transparency: eligibility, today's served/viewable/clicked
counters, the daily cap, kill-switch state, house creatives and
coarse context tags. House ads only; revenue is always $0.
No arguments beyond the optional "ads". No network.
`;

// Exact slash command only: "/usage" or "/usage ads" (optional
// surrounding space). Other "/usage <x>" belongs to the host's own
// usage surface and is not claimed here.
export function parseUsageCommand(input) {
  if (typeof input !== "string") return { matched: false };
  const text = input.trim().replace(/\s+/g, " ");
  if (text === USAGE_COMMAND || text === USAGE_ADS_COMMAND)
    return { matched: true, section: "ads" };
  if (text === "/usage --help" || text === "/usage -h" ||
      text === "/usage ads --help" || text === "/usage ads -h")
    return { matched: true, section: "ads", help: true };
  return { matched: false };
}

export const isUsageCommand = (input) => parseUsageCommand(input).matched;

const cleanCount = (v) =>
  Number.isInteger(v) && v > 0 ? v : 0;

// $1/day hard cap: larger claimed pool is junk (Space159).
export const POOL_DAILY_CAP_USD_MICROS = 1_000_000;
const validPoolMicros = (v) =>
  Number.isSafeInteger(v) && v >= 0 && v <= POOL_DAILY_CAP_USD_MICROS
    ? v : null;
const isRealLocalDate = (v) => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v))
    return false;
  const [y, m, d] = v.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  return d <= [31, leap ? 29 : 28, 31, 30, 31, 30,
    31, 31, 30, 31, 30, 31][m - 1];
};

const cleanText = (v, max = 64) =>
  typeof v === "string" && v.trim() &&
  ![...v].some((ch) => ch.codePointAt(0) < 32 || ch.codePointAt(0) === 127)
    ? v.trim().slice(0, max)
    : null;

// Reserved/placeholder destinations can never serve, whatever
// the status field claims (adaptation: approval.mjs not on main).
function isPlaceholderCreative(creative) {
  if (!creative || typeof creative !== "object") return true;
  if (creative.placeholder === true) return true;
  for (const raw of [creative.destinationUrl, creative.displayDomain]) {
    if (typeof raw !== "string") continue;
    let host = raw.toLowerCase();
    try { host = new URL(raw).hostname.toLowerCase(); } catch { /* bare domain */ }
    if (host === "localhost" || !host.includes(".") ||
        /\.(example|invalid|test|localhost|local|internal)$/.test(host) ||
        host === "example.com" || host.endsWith(".example.com"))
      return true;
  }
  return false;
}

// One creative, transparency summary only: never the destination,
// display domain or headline. Servable requires explicit approval
// (status + approver + timestamp), a renderable house creative
// under main overlay rules, no suppression markers, AND
// non-placeholder, so shipped placeholders report servable false
// whatever their status field claims.
export function summarizeCreative(input, nowMs = null) {
  const c = input && typeof input === "object" ? input : {};
  const placeholder = isPlaceholderCreative(c);
  const approved = c.status === "approved" &&
    typeof c.approvedBy === "string" && c.approvedBy.trim() !== "" &&
    c.approvedAt !== null && c.approvedAt !== undefined;
  const renderable = renderableHouseAd(
    c.type === undefined ? { ...c, type: "house" } : c, nowMs) !== null;
  return Object.freeze({
    id: cleanText(c.id),
    advertiser: cleanText(c.advertiser),
    status: cleanText(c.status, 32),
    placeholder,
    servable: !placeholder && approved && renderable && !isSuppressed(c),
  });
}

// Eligibility reasons mirroring backend house.mjs isEligible
// (plan/turn/cap only; enabled/paused are reported separately).
function eligibilityReasons(plan, turnCount, viewableToday) {
  const reasons = [];
  if (!["free", "guest"].includes(String(plan ?? "").trim().toLowerCase()))
    reasons.push("plan_not_free_or_guest");
  if (turnCount <= HOUSE_AD_FIRST_TURNS_SUPPRESSED)
    reasons.push("first_turns_suppressed");
  if (viewableToday >= HOUSE_AD_DAILY_CAP)
    reasons.push("daily_cap_reached");
  return reasons;
}

// Build the report from host state (overlay snapshot-shaped, all
// fields optional). Unknown/sensitive fields are never read;
// revenue-shaped fields are ignored by construction.
export function buildAdsUsageReport(state = {}) {
  const s = state && typeof state === "object" ? state : {};
  const countersIn =
    s.counters && typeof s.counters === "object" ? s.counters : {};
  const counters = Object.freeze({
    served: cleanCount(countersIn.served),
    viewable: cleanCount(countersIn.viewable),
    clicked: cleanCount(countersIn.clicked),
  });
  // Cap counter fails closed (Space159): take the larger valid
  // count; a supplied-but-junk cap counter reads as cap reached,
  // never as 0 remaining reopened. Clicked>viewable likewise.
  const suppliedCap = s.viewableTodayHouseTotal;
  const viewableToday = Math.min(HOUSE_AD_DAILY_CAP, Math.max(
    counters.viewable, counters.clicked,
    suppliedCap === undefined || suppliedCap === null
      ? 0
      : Number.isInteger(suppliedCap) && suppliedCap >= 0
        ? suppliedCap : HOUSE_AD_DAILY_CAP,
  ));
  const countersValid = counters.clicked <= counters.viewable &&
    counters.viewable <= counters.served &&
    (suppliedCap === undefined || suppliedCap === null ||
      (Number.isInteger(suppliedCap) && suppliedCap >= 0));
  const creatives = (Array.isArray(s.creatives)
    ? s.creatives
    : PLACEHOLDER_HOUSE_CREATIVES)
    .map((c) => summarizeCreative(c, s.nowMs ?? null));
  const plan = cleanText(s.plan, 32);
  const turnCount = Number.isInteger(s.turnCount) && s.turnCount >= 0
    ? s.turnCount : null;
  const paused = resolveKillSwitch(s.killSwitch ?? s.paused ?? false);
  const poolMicros = validPoolMicros(
    s.poolUsdMicros ?? s.dailyPaidPoolUsdMicros ??
    s.pool?.dailyPaidPoolUsdMicros);
  const pool = Object.freeze({
    dailyPaidPoolUsdMicros: poolMicros ?? 0,
    valid: poolMicros !== null,
    funded: poolMicros !== null && poolMicros > 0 && !paused,
    reason: poolMicros === null ? "pool_unknown_fail_closed"
      : poolMicros === 0 ? "pool_empty"
      : paused ? "kill_switch" : null,
  });
  const reasons = plan === null && turnCount === null
    ? null
    : eligibilityReasons(plan ?? "", turnCount ?? 0, viewableToday);

  return Object.freeze({
    section: "ads",
    label: LABEL,
    houseOnly: true,
    paused,
    pool,
    countersValid,
    plan,
    turnCount,
    eligible: reasons ? reasons.length === 0 : null,
    eligibilityReasons: Object.freeze(reasons ? [...reasons] : []),
    firstTurnsSuppressed: HOUSE_AD_FIRST_TURNS_SUPPRESSED,
    localDate: isRealLocalDate(s.localDate) ? s.localDate : null,
    counters,
    cap: Object.freeze({
      viewablePerDayTotalHouse: HOUSE_AD_DAILY_CAP,
      viewableToday,
      remainingToday: HOUSE_AD_DAILY_CAP - viewableToday,
    }),
    // Zero revenue, unconditionally: house placeholder ads earn
    // nothing, grant no credit and create no liability.
    revenue: Object.freeze({
      amount: 0, currency: "USD", credit: 0,
      source: "house_only_placeholder",
    }),
    directAffiliateNetwork: "suppressed",
    tags: Object.freeze(contextTagList(Array.isArray(s.tags)
      ? parseContextTagList(s.tags)
      : extractContextTags(s.tags ?? {}))),
    creatives: Object.freeze(creatives),
    servableCreatives: creatives.filter((c) => c.servable).length,
    currentCreativeId: cleanText(s.currentId ?? s.currentCreativeId),
  });
}

// Exact plain-text rendering for the terminal. No ESC, no
// destination, single section the host can print as-is.
export function formatAdsUsageReport(report) {
  const r = report ?? buildAdsUsageReport();
  const lines = [
    "Ads transparency (house ads only)",
    // Label from the module constant, never report data (Space137).
    `Label: ${LABEL} shown before every ad; /ad opens the shown ad`,
    `Paused (kill switch): ${r.paused ? "yes — ads hidden" : "no"}`,
    `Plan: ${r.plan ?? "unknown"}` +
      (r.eligible === null
        ? ""
        : r.eligible
          ? " (eligible)"
          : ` (not eligible: ${r.eligibilityReasons.join(", ")})`),
    `First ${r.firstTurnsSuppressed} turns: no ads`,
    `Today${r.localDate ? ` (${r.localDate})` : ""}: ` +
      `served ${r.counters.served}, viewable ${r.counters.viewable}, ` +
      `clicked ${r.counters.clicked}`,
    `Cap: ${r.cap.viewableToday}/${r.cap.viewablePerDayTotalHouse} ` +
      `viewable today, ${r.cap.remainingToday} remaining`,
    `Daily paid pool: $${((validPoolMicros(r.pool?.dailyPaidPoolUsdMicros) ?? 0) / 1_000_000).toFixed(2)}` +
      (r.pool?.funded === true
        ? " (funded by received sponsor revenue/credits)"
        : " (fail-closed: paid Free off until a sponsor has actually paid)"),
    "Revenue: $0 (house ads only; no paid, direct, affiliate or " +
      "network ads, no credit)",
    `Context tags: ${r.tags.length ? r.tags.join(", ") : "none"}` +
      " (coarse only; never prompts, code or paths)",
    `House creatives: ${r.creatives.length} ` +
      `(${r.servableCreatives} servable)`,
    ...r.creatives.map((c) =>
      `  - ${c.id ?? "unknown"} (${c.advertiser ?? "unknown"}, ` +
      `${c.status ?? "unknown"}${c.placeholder ? ", placeholder" : ""}, ` +
      `${c.servable ? "servable" : "not servable"})`),
  ];
  return lines.join("\n") + "\n";
}

// Stateful host handler: getState() supplies fresh overlay-shaped
// state per invocation; invoke() claims only exact /usage forms.
export function createUsageCommand({ getState = () => ({}) } = {}) {
  return Object.freeze({
    invoke(input) {
      const parsed = parseUsageCommand(input);
      if (!parsed.matched) return { handled: false };
      if (parsed.help)
        return { handled: true, help: USAGE_HELP, report: null, text: USAGE_HELP };
      let state;
      try { state = getState(); } catch { state = { killSwitch: true }; }
      const report = buildAdsUsageReport(state);
      return {
        handled: true, help: null, report,
        text: formatAdsUsageReport(report),
      };
    },
  });
}

// CLI-shaped runner: [] or ["ads"] prints the report, --json
// prints the report object, --help exit 0, anything else exit 2.
export function runUsage(argv = [], {
  state = {}, stdout = () => {}, stderr = () => {},
} = {}) {
  const args = [...argv];
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    stdout(USAGE_HELP);
    return 0;
  }
  const json = args.includes("--json");
  const rest = args.filter((a) => a !== "--json");
  if (rest.length > 1 || (rest.length === 1 && rest[0] !== "ads")) {
    stderr(`busker /usage: takes no arguments beyond "ads"\n${USAGE_HELP}`);
    return 2;
  }
  const report = buildAdsUsageReport(state);
  stdout(json
    ? JSON.stringify(report, null, 2) + "\n"
    : formatAdsUsageReport(report));
  return 0;
}
