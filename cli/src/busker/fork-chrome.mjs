// Fork chrome host for the overlay session (overlay-session.mjs,
// landed PR #176 unwired): the bin/fork-command path now constructs
// a real session on every fork invocation and asks it to render, so
// the slot surface is exercised in production shape instead of only
// in unit tests.
//
// Serving is DISABLED here, hard-coded, and deliberately stricter
// than `busker usage`: BUSKER_HOUSE_ADS_ENABLED is NOT honoured on
// this surface. Ad destinations/approver/formula are still Mikey
// decisions and the shipped creatives are pending .example
// placeholders, so no env flag, argv flag, or config value can make
// fork chrome render an ad. Enabling serving later is a code change
// (flip FORK_CHROME_SERVING_ENABLED + approved creatives), never a
// runtime switch a user or a hostile repo config can trip.
//
// Facts fed to the session are allowlisted and content-free: an
// explicit --model means a direct BYOK route (plan/route "byok",
// never ads); without one the plan is guest, route unknown, turn 0
// (first 3 turns hidden anyway). The kill switch is honoured from
// the strict config parse (junk pauses, fail closed). No prompt,
// code, path, cwd, or identity is read or forwarded; env is passed
// to the session for NO_COLOR only. The row, if one ever renders,
// is CLI chrome on stderr, outside model output.
import { resolveBuskerConfig } from "./env-config-ad.mjs";
import { createOverlaySession } from "./overlay-session.mjs";
import { parseForkRoute } from "./route-pin.mjs";

export const FORK_CHROME_SERVING_ENABLED = false;

/** Allowlisted session facts for one fork invocation. */
export function forkChromeFacts(argv) {
  const { model } = parseForkRoute(argv);
  // Any explicit --model is the user's own key direct to a provider:
  // BYOK never carries ads, whatever the account tier.
  return model !== null
    ? { plan: "byok", route: "byok" }
    : { plan: "guest", route: undefined };
}

export function createForkChrome({
  argv = [],
  env = {},
  width,
  write = null,
  nowMs = null,
} = {}) {
  const facts = forkChromeFacts(argv);
  // Kill switch only. houseAdsEnabled is intentionally dropped:
  // see header. Junk kill value parses to paused (fail closed).
  const { killSwitch } = resolveBuskerConfig(env);
  const session = createOverlaySession({
    enabled: FORK_CHROME_SERVING_ENABLED,
    paused: killSwitch,
    plan: facts.plan,
    route: facts.route,
    turnCount: 0,
    viewableToday: 0,
    width: Number.isFinite(width) ? width : 80,
    env,
    nowMs,
  });
  return Object.freeze({
    session,
    // One render decision for this invocation. Writes the row to
    // stderr chrome only if the session ever returns one; while
    // serving is disabled that cannot happen and nothing prints.
    renderOnce() {
      const decision = session.render();
      if (decision.eligible && decision.row && typeof write === "function")
        write(decision.row);
      return decision;
    },
    snapshot: () => session.snapshot(),
    statusLine() {
      const s = session.snapshot();
      return (
        `House ad slot: wired into fork chrome, serving disabled ` +
        `(enabled=${s.enabled}, paused=${s.paused}, served=${s.counters.served}; ` +
        `BYOK/Plus no ads, first 3 turns hidden, cap ${s.dailyCap}/day)`
      );
    },
  });
}
