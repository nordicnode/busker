// Abuse scoring + appeal gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported abuse 13061B sha256 ba704f21… ok43 —
// the exact paste never arrived HAL-side, so this is a repo-native
// selective landing, not verbatim; weights/actions follow plan.md
// 9.1-9.4 exactly).
//
// Risk scoring starts in dry-run: scores and would-be actions are
// computed and reason-coded, but nothing is enforced until a
// separately reviewed switch turns enforcement on (plan 9.2: two
// weeks dry-run first, false-positive rate reviewed). Score >= 5
// would reduce cap 50% + require a phone check; >= 8 would suspend
// pending review. Every action carries its reasons, and every
// reduced/suspended account can appeal via /feedback; an overturn
// restores the account and counts as a false positive. Quotas are
// never keyed on IP (plan 9.3) — an IP signal is rejected, not
// weighted. VPN/hosting means a smaller allowance, never a ban
// (plan 9.4). Disposable email flags, never blocks (plan 9.1).
//
// This is policy enforcement, not legal clearance. It suspends
// nobody by itself, sends nothing, and changes no default.

export const ABUSE_ACTIONS = Object.freeze([
  "none", "flag", "reduce_cap_50_phone_check", "suspend_pending_review",
]);

const SIGNAL_KEYS = new Set([
  "usage_spread_hours", "daily_cap_streak_days", "github_age_days",
  "github_public_repos", "accounts_on_machine", "tool_signature_missing",
  "alias_email", "disposable_email", "vpn_or_hosting",
]);

function isPlainishObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function snapshot(object) {
  try {
    const out = {};
    for (const key of Object.keys(object)) out[key] = object[key];
    return out;
  } catch {
    return null;
  }
}

function boundedNumber(value, max) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;
}

// Score one account from allowlisted signals only. Unknown keys
// (including any IP-shaped signal) fail closed to null: a caller
// trying to key abuse decisions on IP is a bug, not a feature.
export function scoreAbuseRisk(signals, options = {}) {
  if (!isPlainishObject(signals) || !isPlainishObject(options)) return null;
  const snap = snapshot(signals);
  const opts = snapshot(options);
  if (snap === null || opts === null) return null;
  for (const key of Object.keys(snap)) {
    if (!SIGNAL_KEYS.has(key)) return null;
  }
  const enforce = opts.enforce === undefined ? false : opts.enforce;
  if (typeof enforce !== "boolean") return null;

  const num = (key, max, fallback) => {
    const value = snap[key] === undefined ? fallback : snap[key];
    return boundedNumber(value, max) ? value : null;
  };
  const bool = (key) => {
    const value = snap[key] === undefined ? false : snap[key];
    return typeof value === "boolean" ? value : null;
  };

  const spread = num("usage_spread_hours", 24, 0);
  const streak = num("daily_cap_streak_days", 3660, 0);
  const ageDays = num("github_age_days", 36500, null);
  const repos = num("github_public_repos", 100000, 0);
  const machineAccounts = num("accounts_on_machine", 1000, 1);
  const signatureMissing = bool("tool_signature_missing");
  const alias = bool("alias_email");
  const disposable = bool("disposable_email");
  const vpn = bool("vpn_or_hosting");
  if ([spread, streak, repos, machineAccounts].includes(null)) return null;
  if ([signatureMissing, alias, disposable, vpn].includes(null)) return null;
  if (snap.github_age_days !== undefined && ageDays === null) return null;

  let score = 0;
  const reasons = [];
  const add = (points, reason) => { score += points; reasons.push(reason); };

  if (spread > 20) add(3, "usage_spread_over_20h");
  if (streak >= 3) add(2, "daily_cap_from_day_one");
  if (ageDays !== null && ageDays < 90) add(2, "github_age_under_90_days");
  if (machineAccounts >= 3) add(4, "machine_shared_by_3_plus_accounts");
  if (signatureMissing) add(3, "tool_signature_missing");
  if (alias) add(1, "alias_email");
  if (ageDays !== null && ageDays >= 1095 && repos > 0) add(-3, "github_age_3_years_with_repos");
  else if (ageDays !== null && ageDays >= 365) add(-2, "github_age_1_year");

  // Plan 9.1: under 30 days is Guest-level, not a punishment.
  const guestLevel = ageDays !== null && ageDays < 30;
  if (disposable) reasons.push("disposable_email_flag_only");

  let wouldAction = "none";
  if (score >= 8) wouldAction = "suspend_pending_review";
  else if (score >= 5) wouldAction = "reduce_cap_50_phone_check";
  else if (disposable || machineAccounts >= 2) wouldAction = "flag";

  return Object.freeze({
    score,
    reasons: Object.freeze(reasons),
    would_action: wouldAction,
    // Dry-run is the default and the only mode this module ships:
    // enforcement requires an explicit, separately reviewed flip.
    action: enforce ? wouldAction : "none",
    dry_run: !enforce,
    guest_level: guestLevel,
    // Plan 9.4: smaller allowance, never a ban.
    allowance_factor: vpn ? 0.8 : 1,
    appeal_route: "/feedback",
  });
}

const APPEAL_KEYS = new Set(["action", "open_appeals", "decision"]);

// Validate an appeal against a reduced/suspended action. One open
// appeal at a time; a decision either upholds or overturns, and
// an overturn restores the account and records a false positive
// (the metric plan 9.2/B-034 gates enforcement on).
export function evaluateAbuseAppeal(input) {
  if (!isPlainishObject(input)) return null;
  const snap = snapshot(input);
  if (snap === null) return null;
  for (const key of Object.keys(snap)) {
    if (!APPEAL_KEYS.has(key)) return null;
  }
  if (!ABUSE_ACTIONS.includes(snap.action)) return null;
  const openAppeals = snap.open_appeals === undefined ? 0 : snap.open_appeals;
  if (!boundedNumber(openAppeals, 100) || !Number.isInteger(openAppeals)) return null;

  const appealable = snap.action === "reduce_cap_50_phone_check"
    || snap.action === "suspend_pending_review";
  if (!appealable) {
    return Object.freeze({ appealable: false, status: "no_adverse_action", restore: false });
  }
  if (snap.decision === undefined) {
    if (openAppeals >= 1) {
      return Object.freeze({ appealable: true, status: "appeal_already_open", restore: false });
    }
    return Object.freeze({
      appealable: true, status: "appeal_accepted_pending_review",
      restore: false, route: "/feedback",
    });
  }
  if (snap.decision === "overturn") {
    return Object.freeze({
      appealable: true, status: "overturned", restore: true,
      false_positive: true, action: "none",
    });
  }
  if (snap.decision === "uphold") {
    return Object.freeze({
      appealable: true, status: "upheld", restore: false,
      false_positive: false, action: snap.action,
    });
  }
  return null;
}
