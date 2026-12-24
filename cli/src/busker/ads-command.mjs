// `busker ads next` — one-shot house-ad overlay decision/render command.
//
// Source: nordicnode009@gmail.com Space153 cli/src/busker/
// ads-command.mjs 9,779 B sha256 58e5f306…, adapted on landing
// (HAL): the Space version imported ./ads.mjs (not on main);
// this version wires to main's overlay.mjs (houseAdEligibility /
// renderHouseAd / renderableHouseAd / noColorRequested),
// suppression.mjs guardCreatives, and usage.mjs placeholders.
// Decision/parse/run shape and reasons are the Space contract.
//
// No network, ever: creatives come from PLACEHOLDER_HOUSE_CREATIVES
// (pending, .example destinations, never renderable, so nothing
// serves as packaged) or from a local JSON file named with
// --creatives, whose entries must be approved house creatives
// with a real https destination before any can render. This
// module is not wired into the CLI bin; serving stays disabled
// until a host enables it with real creatives.
//
// Output contract:
//   eligible + approved creative -> the slot row + "\n" on stdout
//   anything else                -> no stdout, exit 0 (slot absent)
//   --json                       -> one JSON decision object instead
//   bad usage                    -> usage on stderr, exit 2
// The host overlay owns timers/rotation state/persistence; this
// command is stateless. --index/--after pick among the approved
// creatives so the host can drive rotation externally.

import { readFileSync } from "node:fs";

import {
  HOUSE_AD_PER_AD_CAP,
  HOUSE_AD_PER_AD_CAP_REASON,
  creativeExpiryReason,
  houseAdEligibility,
  perAdViewableCount,
  noColorRequested,
  renderHouseAd,
  renderableHouseAd,
} from "./overlay.mjs";
// House-only launch: non-house creatives are suppressed inside
// nextAd itself, so no caller (one-shot --creatives file included)
// can render direct/affiliate/network by forgetting the guard.
import { guardCreatives } from "./suppression.mjs";
import { PLACEHOLDER_HOUSE_CREATIVES } from "./usage.mjs";

export { PLACEHOLDER_HOUSE_CREATIVES };

export const ADS_USAGE = `usage: busker ads next [options]

Print the next house-ad overlay row, or nothing if no slot may show.
Placeholder creatives only by default (pending, never serve); no network.

options:
  --plan <free|guest|plus|byok>  plan (default: $BUSKER_PLAN or guest)
  --route <pool|promo|byok>      inference route; byok never carries ads
  --turn-count <n>               conversation turns so far (default: 4)
  --viewable-today <n>           house viewables today, cap 6 (default: 0)
  --width <cols>                 terminal width (default: stdout/COLUMNS/80)
  --link-mode <plain|osc8|auto>  link rendering (default: auto allowlist)
                                 NO_COLOR or CLICOLOR=0 forces plain
  --index <n>                    pick approved creative n (mod count)
  --after <creative-id>          pick the approved creative after this id
  --creatives <path.json>        local approved-creative list (JSON array)
  --json                         print the decision as JSON
  -h, --help                     this help
`;

// OSC 8 allowlist: iTerm2, Windows Terminal, GNOME/VTE. Everything
// else, non-TTY, TERM=dumb, CI and no-color stay plain.
// FORCE_COLOR/CLICOLOR_FORCE never override NO_COLOR and never turn
// an unknown/non-TTY terminal into an OSC 8 terminal: colour
// support is not hyperlink support.
export function autoLinkMode(env = {}, isTTY = false) {
  if (!env || typeof env !== "object") env = {};
  if (noColorRequested(env)) return "plain";
  try {
    if (isTTY !== true || env.TERM === "dumb" || env.CI) return "plain";
    if (env.TERM_PROGRAM === "iTerm.app" || env.WT_SESSION) return "osc8";
    const vte = Number.parseInt(env.VTE_VERSION ?? "", 10);
    if (Number.isFinite(vte) && vte >= 5004) return "osc8";
  } catch {
    return "plain";
  }
  return "plain";
}

const INT_FLAGS = {
  "--turn-count": "turnCount",
  "--viewable-today": "viewableTodayHouseTotal",
  "--width": "width",
  "--index": "index",
};
const STR_FLAGS = {
  "--plan": "plan",
  "--route": "route",
  "--link-mode": "linkMode",
  "--after": "after",
  "--creatives": "creativesPath",
};

export function parseAdsNextArgs(argv) {
  if (!Array.isArray(argv)) return { error: "arguments must be a list" };
  const opts = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") { opts.json = true; continue; }
    if (arg === "-h" || arg === "--help") return { help: true };
    const key = typeof arg === "string"
      ? INT_FLAGS[arg] ?? STR_FLAGS[arg] : undefined;
    if (!key) return { error: "unknown option" };
    const value = argv[++i];
    if (typeof value !== "string")
      return { error: `${arg} needs a value` };
    if (INT_FLAGS[arg]) {
      if (!/^-?\d+$/.test(value))
        return { error: `${arg} needs an integer` };
      const parsedInt = Number.parseInt(value, 10);
      if (!Number.isSafeInteger(parsedInt))
        return { error: `${arg} needs a safe integer` };
      opts[key] = parsedInt;
    } else {
      opts[key] = value;
    }
  }
  if (opts.linkMode !== undefined &&
      !["plain", "osc8", "auto"].includes(opts.linkMode))
    return { error: "--link-mode must be plain|osc8|auto" };
  if (opts.width !== undefined && opts.width < 0)
    return { error: "--width must be >= 0" };
  return { opts };
}

const safeId = (c) =>
  typeof c?.id === "string" && c.id && !/[\u0000-\u001f\u007f;]/.test(c.id)
    ? c.id
    : null;

// Approved-shape check on main's rules: status approved with an
// approver, plus renderableHouseAd (type house, real https
// destination matching its domain, no placeholder/reserved host).
function creativeErrors(creative, nowMs) {
  if (!creative || typeof creative !== "object" || Array.isArray(creative))
    return ["invalid_creative"];
  if (typeof creative.id !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(creative.id))
    return ["invalid_creative"];
  if (creative.status !== "approved") return ["not_approved"];
  if (typeof creative.approvedBy !== "string" ||
      !creative.approvedBy.trim() ||
      !((typeof creative.approvedAt === "string" &&
          creative.approvedAt.trim()) ||
        (typeof creative.approvedAt === "number" &&
          Number.isFinite(creative.approvedAt))))
    return ["approved_without_approver"];
  const expiry = creativeExpiryReason(creative, nowMs);
  if (expiry) return [expiry];
  if (!renderableHouseAd(creative, nowMs)) return ["invalid_creative"];
  return [];
}

// Pure decision: no I/O. `creatives` defaults to the placeholders.
// Junk options/creatives fail closed (row null), never throw.
// enabled/killSwitch are host facts: this one-shot surface is
// only invoked by a host that has enabled the slot, so enabled
// defaults true here and the placeholder default still serves
// nothing; a host passing enabled:false gets ads_disabled.
export function nextAd(opts = {}) {
  let creatives, plan, route, turnCount, viewableTodayHouseTotal,
    viewableByCreative, width, linkMode, index, after, enabled,
    killSwitch, nowMs;
  try {
    ({
      creatives = PLACEHOLDER_HOUSE_CREATIVES, plan = "guest",
      route = undefined, turnCount = 4, viewableTodayHouseTotal = 0,
      viewableByCreative = undefined,
      width = 80, linkMode = "plain", index = 0, after = null,
      enabled = true, killSwitch = false, nowMs = null,
    } = opts && typeof opts === "object" && !Array.isArray(opts)
      ? opts : {});
  } catch {
    return { eligible: false, reasons: ["invalid_options"],
             creativeId: null, row: null, rejected: [] };
  }
  if (!Array.isArray(creatives))
    return { eligible: false, reasons: ["invalid_creatives"],
             creativeId: null, row: null, rejected: [] };
  const approved = [];
  const rejected = [];
  // Snapshot elements: a throwing element getter is one junk
  // creative, not a crash of the whole decision.
  const snapshot = [];
  for (let i = 0; i < creatives.length; i++) {
    try { snapshot.push(creatives[i]); }
    catch { snapshot.push(null); }
  }
  let guard;
  try { guard = guardCreatives(snapshot); }
  catch {
    return { eligible: false, reasons: ["invalid_creatives"],
             creativeId: null, row: null, rejected: [] };
  }
  const approvedIds = new Set();
  for (const creative of guard.allowed) {
    let errors;
    try { errors = creativeErrors(creative, nowMs); }
    catch { errors = ["invalid_creative"]; }
    if (errors.length) {
      let id = null;
      try { id = safeId(creative); } catch { /* junk id */ }
      rejected.push({ id, errors });
    } else if (approvedIds.has(creative.id)) {
      // Duplicate approved ids break rotation identity and let
      // the session open a different creative than rendered.
      rejected.push({ id: creative.id, errors: ["duplicate_creative_id"] });
    } else {
      approvedIds.add(creative.id);
      approved.push(creative);
    }
  }
  for (const s of guard.suppressed)
    rejected.push({ id: s.id, errors: ["not_house_creative", s.reason] });

  const gate = houseAdEligibility({
    enabled,
    killSwitch,
    tier: plan,
    route,
    turnCount,
    viewableToday: viewableTodayHouseTotal,
  });
  if (!gate.eligible)
    return { eligible: false, reasons: [gate.reason],
             creativeId: null, row: null, rejected };
  if (!Number.isInteger(width))
    return { eligible: false, reasons: ["invalid_width"],
             creativeId: null, row: null, rejected };
  if (width < 32)
    return { eligible: false, reasons: ["width_below_32"],
             creativeId: null, row: null, rejected };
  if (!approved.length)
    return {
      eligible: false, reasons: ["no_approved_creative"],
      creativeId: null, row: null, rejected,
    };
  if (!Number.isSafeInteger(index))
    return { eligible: false, reasons: ["invalid_index"],
             creativeId: null, row: null, rejected };
  if (after !== null && after !== undefined && typeof after !== "string")
    return { eligible: false, reasons: ["invalid_after"],
             creativeId: null, row: null, rejected };

  if (perAdViewableCount(viewableByCreative, "") === null)
    return { eligible: false, reasons: ["invalid_viewable_counter"],
             creativeId: null, row: null, rejected };
  let pick = ((index % approved.length) + approved.length) % approved.length;
  if (after !== null && after !== undefined) {
    const at = approved.findIndex((c) => c.id === after);
    if (at >= 0) pick = (at + 1) % approved.length;
  }
  // Per-ad cap: rotation skips a creative already at 3 viewables
  // today; every approved creative capped = slot absent.
  let creative = null;
  for (let step = 0; step < approved.length; step++) {
    const candidate = approved[(pick + step) % approved.length];
    if (perAdViewableCount(viewableByCreative, candidate.id) <
        HOUSE_AD_PER_AD_CAP) { creative = candidate; break; }
  }
  if (!creative)
    return { eligible: false, reasons: [HOUSE_AD_PER_AD_CAP_REASON],
             creativeId: null, row: null, rejected };
  // Junk link mode fails closed.
  if (linkMode !== "plain" && linkMode !== "osc8")
    return { eligible: false, reasons: ["render_suppressed"],
             creativeId: null, row: null, rejected };
  const row = renderHouseAd(creative, {
    link: linkMode === "osc8",
    width,
    nowMs,
  });
  return {
    eligible: row !== null,
    reasons: row === null ? ["render_suppressed"] : [],
    creativeId: row === null ? null : safeId(creative),
    row,
    rejected,
  };
}

export function runAdsNext(argv, {
  stdout = (s) => process.stdout.write(s),
  stderr = (s) => process.stderr.write(s),
  env = process.env,
  isTTY = Boolean(process.stdout.isTTY),
  columns = process.stdout.columns,
  readFile = (path) => readFileSync(path, "utf8"),
} = {}) {
  const parsed = parseAdsNextArgs(argv);
  if (parsed.help) { stdout(ADS_USAGE); return 0; }
  if (parsed.error) {
    stderr(`busker ads next: ${parsed.error}\n${ADS_USAGE}`);
    return 2;
  }
  const o = parsed.opts;

  let creatives = PLACEHOLDER_HOUSE_CREATIVES;
  if (o.creativesPath !== undefined) {
    try {
      creatives = JSON.parse(readFile(o.creativesPath));
    } catch (err) {
      stderr(`busker ads next: cannot read creatives: ${err.message}\n`);
      return 2;
    }
    if (!Array.isArray(creatives)) {
      stderr("busker ads next: creatives file must be a JSON array\n");
      return 2;
    }
  }

  // Width is read fresh on every call; a throwing COLUMNS/
  // BUSKER_PLAN getter or junk env fails closed to the defaults
  // instead of crashing the one-shot command.
  const readEnv = (field) => {
    try { return env?.[field]; } catch { return undefined; }
  };
  const width = o.width ??
    (Number.isInteger(columns) && columns > 0 ? columns
      : Number.parseInt(readEnv("COLUMNS") ?? "", 10) || 80);
  // NO_COLOR/CLICOLOR=0 is the user's accessibility preference and
  // wins even over an explicit host-supplied --link-mode osc8.
  const linkMode = noColorRequested(env)
    ? "plain"
    : !o.linkMode || o.linkMode === "auto"
      ? autoLinkMode(env, isTTY)
      : o.linkMode;

  const decision = nextAd({
    creatives,
    plan: o.plan ?? readEnv("BUSKER_PLAN") ?? "guest",
    route: o.route ?? readEnv("BUSKER_ROUTE") ?? undefined,
    turnCount: o.turnCount ?? 4,
    viewableTodayHouseTotal: o.viewableTodayHouseTotal ?? 0,
    width,
    linkMode,
    index: o.index ?? 0,
    after: o.after ?? null,
  });

  if (o.json) stdout(JSON.stringify({ ...decision, linkMode, width }) + "\n");
  else if (decision.row !== null) stdout(decision.row + "\n");
  return 0;
}
