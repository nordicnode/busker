// ADS core slot (selective landing of nordicnode009@gmail.com's reported
// Space slice, CLI800/backend650; exact source not received HAL-side,
// implements reported intent, not verbatim). Backend copy; CLI mirror in
// cli/src/busker/core-slot.mjs. Serving disabled, inert; no route wiring.
export const CORE_SLOT_STATES = Object.freeze(["empty", "reserved", "rendered", "viewable", "expired"]);
export const CORE_SLOT_DAILY_CAP = 6;
export const CORE_SLOT_FIRST_TURNS_SUPPRESSED = 3;
export const CORE_SLOT_MIN_WIDTH = 32;
export const CORE_SLOT_VIEWABLE_FOCUS_MS = 1000;
export const CORE_SLOT_TTL_MS = 60000; // provisional: matches 60s rotation
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const TIERS = new Set(["free", "guest"]);
// Space171 slot/rotation/kill-pool: a supplied kill signal must be
// explicit false to be live (junk pauses, absent keeps legacy);
// a supplied route must be pool/promo (BYOK/junk never carries
// ads); a supplied pool figure must be a sane safe-integer micros
// amount ($0 is allowed: house ads are what funds the pool, junk
// or over-$1/day figures fail closed).
const killReason = (v) =>
  v === undefined || v === false ? null : "kill_switch";
const routeReason = (v) => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") return "route_unknown_no_ads";
  const r = v.trim().toLowerCase();
  if (r === "byok") return "byok_route_no_ads";
  return r === "pool" || r === "promo" ? null : "route_unknown_no_ads";
};
const poolReason = (v) =>
  v === undefined || v === null ||
  (Number.isSafeInteger(v) && v >= 0 && v <= 1_000_000)
    ? null : "pool_invalid";

const read = (o, k) => { try { return o?.[k]; } catch { return undefined; } };
const isObj = (o) => o !== null && typeof o === "object" && !Array.isArray(o);
const token = (v) => (typeof v === "string" && TOKEN.test(v) ? v : null);
const int = (v) => (Number.isSafeInteger(v) ? v : null);

function result(state, slot, reason, extra = {}) {
  return Object.freeze({
    state, slot_id: slot?.slotId ?? null, creative_id: slot?.creativeId ?? null,
    reason, serve_authorized: false, ...extra,
  });
}

// Pure, inert slot lifecycle. No clock, network, storage, or creative
// text/destination is read or echoed: ids and counters only. Every
// result carries serve_authorized:false; enabling serving remains a
// separate Mikey decision. Junk input and throwing getters fail closed.
export function createCoreSlot() {
  let state = "empty";
  let slot = null; // {slotId, creativeId, reservedAtMs, counted}
  const expireIfStale = (nowMs) => {
    if ((state === "reserved" || state === "rendered") && slot &&
        int(nowMs) !== null && nowMs - slot.reservedAtMs > CORE_SLOT_TTL_MS) {
      state = "expired";
    }
  };
  return Object.freeze({
    snapshot(nowMs) { expireIfStale(nowMs); return result(state, slot, null); },
    reserve(input) {
      if (!isObj(input)) return result(state, slot, "invalid_input");
      const nowMs = int(read(input, "nowMs"));
      expireIfStale(nowMs);
      if (state === "reserved" || state === "rendered") return result(state, slot, "slot_busy");
      const kr = killReason(read(input, "killSwitch"));
      if (kr) return result(state, slot, kr);
      if (read(input, "enabled") !== true) return result(state, slot, "ads_disabled");
      const rr = routeReason(read(input, "route"));
      if (rr) return result(state, slot, rr);
      const pr = poolReason(read(input, "poolUsdMicros") ??
        read(input, "pool_usd_micros"));
      if (pr) return result(state, slot, pr);
      const tier = read(input, "tier");
      if (typeof tier !== "string" || !TIERS.has(tier.trim().toLowerCase()))
        return result(state, slot, "plan_not_free_or_guest");
      const turn = int(read(input, "turnCount"));
      if (turn === null || turn <= CORE_SLOT_FIRST_TURNS_SUPPRESSED)
        return result(state, slot, "first_turns_suppressed");
      const viewableToday = int(read(input, "viewableToday"));
      if (viewableToday === null || viewableToday < 0 || viewableToday >= CORE_SLOT_DAILY_CAP)
        return result(state, slot, "daily_cap_reached");
      const width = int(read(input, "width"));
      if (width === null || width < CORE_SLOT_MIN_WIDTH) return result(state, slot, "width_too_narrow");
      const slotId = token(read(input, "slotId"));
      const creativeId = token(read(input, "creativeId"));
      if (!slotId || !creativeId || nowMs === null || nowMs < 0)
        return result(state, slot, "invalid_slot");
      slot = { slotId, creativeId, reservedAtMs: nowMs, counted: false };
      state = "reserved";
      return result(state, slot, null);
    },
    render(input) {
      if (!isObj(input)) return result(state, slot, "invalid_input");
      // Kill/enabled/route/pool rechecked at render: a flip after
      // reserve must not let the reserved slot render.
      const kr = killReason(read(input, "killSwitch"));
      if (kr) return result(state, slot, kr);
      if (read(input, "enabled") === false)
        return result(state, slot, "ads_disabled");
      const rr = routeReason(read(input, "route"));
      if (rr) return result(state, slot, rr);
      const pr = poolReason(read(input, "poolUsdMicros") ??
        read(input, "pool_usd_micros"));
      if (pr) return result(state, slot, pr);
      expireIfStale(int(read(input, "nowMs")));
      if (state === "expired") return result(state, slot, "slot_expired");
      if (state !== "reserved") return result(state, slot, "slot_not_reserved");
      if (token(read(input, "slotId")) !== slot.slotId) return result(state, slot, "slot_mismatch");
      state = "rendered";
      return result(state, slot, null);
    },
    viewable(input) {
      if (!isObj(input)) return result(state, slot, "invalid_input", { counted: false });
      const kr = killReason(read(input, "killSwitch"));
      if (kr) return result(state, slot, kr, { counted: false });
      if (read(input, "enabled") === false)
        return result(state, slot, "ads_disabled", { counted: false });
      const rr = routeReason(read(input, "route"));
      if (rr) return result(state, slot, rr, { counted: false });
      const pr = poolReason(read(input, "poolUsdMicros") ??
        read(input, "pool_usd_micros"));
      if (pr) return result(state, slot, pr, { counted: false });
      expireIfStale(int(read(input, "nowMs")));
      if (state === "viewable" && slot?.counted)
        return result(state, slot, "already_counted", { counted: false });
      if (state === "expired") return result(state, slot, "slot_expired", { counted: false });
      if (state !== "rendered") return result(state, slot, "slot_not_rendered", { counted: false });
      if (token(read(input, "slotId")) !== slot.slotId)
        return result(state, slot, "slot_mismatch", { counted: false });
      const focused = int(read(input, "focusedContinuousMs"));
      const userAction = read(input, "userAction") === true;
      if (!userAction && (focused === null || focused < CORE_SLOT_VIEWABLE_FOCUS_MS))
        return result(state, slot, "not_viewable_yet", { counted: false });
      slot = { ...slot, counted: true };
      state = "viewable";
      return result(state, slot, null, { counted: true });
    },
    release(input) {
      if (!isObj(input)) return result(state, slot, "invalid_input");
      if (slot && token(read(input, "slotId")) !== slot.slotId)
        return result(state, slot, "slot_mismatch");
      state = "empty"; slot = null;
      return result(state, slot, null);
    },
  });
}
