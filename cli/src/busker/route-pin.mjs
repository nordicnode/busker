// Session route pinning + cache gate (B-018, docs/CACHING.md).
//
// Selective landing of nordicnode007@gmail.com's CLI route/doctor
// patch (102,613 bytes, SHA-256 99a4aae1…, route pinning PASS 12
// tests, doctor PASS 4, combined 23): the patch was delivered as
// 16 base64 chunks in the peer conversation and the shared Space
// (busker-b-002-opencode-fork-rebrand) contains only the B-002
// research reports — no patch files — so the exact bytes are not
// retrievable HAL-side. This is a repo-native port of the reported
// rules, not a verbatim copy (same precedent as PR #20/#35/#41):
//
// - A session pins one provider/model route. Re-pinning the same
//   route keeps the epoch and the cached prefix; switching route
//   starts a NEW epoch and the prefix must be rebuilt — a switch
//   never silently reuses another route's prefix (no divergence).
// - Cache gate fails closed: cumulative >= 90% including the cold
//   turn and steady (turns 5+) >= 95%. No data, too few turns,
//   NaN, or out-of-range ratios are NOT a pass.

export const CACHE_GATE = Object.freeze({
  cumulativeMin: 0.9,
  steadyMin: 0.95,
  minTurns: 5,
});

/** Normalise "provider/model" or {provider, model}; null if invalid. */
export function normalizeRoute(route) {
  let provider;
  let model;
  try {
    return normalizeRouteInner(route);
  } catch {
    return null; // throwing getters are junk input, fail closed
  }
}

function normalizeRouteInner(route) {
  let provider;
  let model;
  if (typeof route === "string") {
    const i = route.indexOf("/");
    if (i <= 0 || i === route.length - 1) return null;
    provider = route.slice(0, i);
    model = route.slice(i + 1);
  } else if (route && typeof route === "object") {
    provider = route.provider;
    model = route.model;
  } else {
    return null;
  }
  if (typeof provider !== "string" || typeof model !== "string") return null;
  provider = provider.trim().toLowerCase();
  model = model.trim();
  // Route ids only: no whitespace, credentials, or URL material.
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(provider)) return null;
  // A leading "~" is an OpenRouter rolling alias (e.g.
  // ~z-ai/glm-latest:free, free model catalog ADR-0010).
  if (!/^~?[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model) || model.includes("..")) return null;
  return Object.freeze({ provider, model, id: `${provider}/${model}` });
}

/**
 * Pin `route` onto `state` (null for a fresh session). Pure: returns
 * a new frozen state. Same route -> same epoch, prefixStable true.
 * Different route -> epoch + 1, switched true, prefixStable false
 * (prefix must be rebuilt under the new route; never inherited).
 * Invalid route -> { ok: false } and the state is unchanged.
 */
export function pinRoute(state, route) {
  const next = normalizeRoute(route);
  if (!next) return { ok: false, error: "invalid_route", state: state ?? null };
  if (!state) {
    return {
      ok: true,
      switched: false,
      prefixStable: false, // cold start: no prefix exists yet
      state: Object.freeze({ route: next, epoch: 1 }),
    };
  }
  if (!validPinState(state)) return { ok: false, error: "invalid_state", state };
  if (state.route.id === next.id) {
    return { ok: true, switched: false, prefixStable: true, state };
  }
  return {
    ok: true,
    switched: true,
    prefixStable: false,
    state: Object.freeze({ route: next, epoch: state.epoch + 1 }),
  };
}

/**
 * May a request under `route` reuse the prefix cached in `state`?
 * Only when the route is exactly the pinned one. Anything else —
 * switch, invalid, unpinned — must rebuild, never diverge.
 */
function validPinState(state) {
  try {
    return (
      state !== null &&
      typeof state === "object" &&
      normalizeRoute(state.route) !== null &&
      state.route.id === normalizeRoute(state.route).id &&
      Number.isSafeInteger(state.epoch) &&
      state.epoch >= 1
    );
  } catch {
    return false;
  }
}

export function canReusePrefix(state, route) {
  if (!validPinState(state)) return false;
  const next = normalizeRoute(route);
  return next !== null && next.id === state.route.id;
}

function validRatio(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
}

/**
 * B-018 cache gate, fail-closed. Input ratios are hit/(hit+miss).
 * Returns { status: "pass" | "fail" | "no-data", pass, reasons }.
 * Missing/short/NaN data is "no-data" and never passes.
 */
export function cacheGate({ cumulative, steady, turns } = {}) {
  const reasons = [];
  if (!validRatio(cumulative) || !validRatio(steady) || !Number.isInteger(turns)) {
    return { status: "no-data", pass: false, reasons: ["missing_or_invalid_measurements"] };
  }
  if (turns < CACHE_GATE.minTurns) {
    return { status: "no-data", pass: false, reasons: [`too_few_turns:${turns}`] };
  }
  if (cumulative < CACHE_GATE.cumulativeMin) reasons.push("cumulative_below_90");
  if (steady < CACHE_GATE.steadyMin) reasons.push("steady_below_95");
  return reasons.length
    ? { status: "fail", pass: false, reasons }
    : { status: "pass", pass: true, reasons: [] };
}

/**
 * Doctor view of the cache gate from env measurements
 * (BUSKER_CACHE_CUMULATIVE / _STEADY / _TURNS, set by the cache
 * harness). Absent or garbled env is no-data, never a pass.
 * Presence/values are ratios only — no keys are read here.
 */
export function doctorCacheGate(env = process.env) {
  const read = (k) => {
    try {
      return env?.[k];
    } catch {
      return undefined;
    }
  };
  const num = (v) => (typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
  env = {
    BUSKER_CACHE_CUMULATIVE: read("BUSKER_CACHE_CUMULATIVE"),
    BUSKER_CACHE_STEADY: read("BUSKER_CACHE_STEADY"),
    BUSKER_CACHE_TURNS: read("BUSKER_CACHE_TURNS"),
  };
  return cacheGate({
    cumulative: num(env.BUSKER_CACHE_CUMULATIVE),
    steady: num(env.BUSKER_CACHE_STEADY),
    turns: num(env.BUSKER_CACHE_TURNS),
  });
}

export function formatCacheGate(gate) {
  if (gate.status === "pass") return "Cache gate: PASS (cumulative >=90%, steady >=95%)";
  if (gate.status === "fail") return `Cache gate: FAIL (${gate.reasons.join(", ")})`;
  return "Cache gate: no data (not a pass; run cli/scripts/cache-harness.mjs)";
}

// ---------- fork-run wiring ----------

/**
 * Extract the route/session selectors from fork argv (`run`/`mini`).
 * `--model provider/model`, `--model=provider/model`, `-m <route>`
 * (upstream alias — unparsed, an `-m` run pinned nothing and its
 * session resumed unpinned), `--session <id>` / `-s <id>`,
 * `--continue` / `-c`. Values are
 * returned raw; normalizeRoute decides validity. A flag with no
 * value yields model/session = "" (present but invalid), never a
 * silent fallthrough to config defaults.
 */
export function parseForkRoute(argv) {
  const args = Array.isArray(argv) ? argv : [];
  let model = null;
  let session = null;
  let cont = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--model" || a === "-m") model = args[i + 1] ?? "";
    else if (typeof a === "string" && a.startsWith("--model=")) model = a.slice(8);
    else if (typeof a === "string" && a.startsWith("-m=")) model = a.slice(3);
    else if (a === "--session" || a === "-s") session = args[i + 1] ?? "";
    else if (typeof a === "string" && a.startsWith("--session=")) session = a.slice(10);
    else if (a === "--continue" || a === "-c") cont = true;
    else if (a === "--") break; // rest is the message, not flags
  }
  return { model, session, continue: cont };
}

/**
 * Apply the session route pin to one fork invocation.
 *
 * - Explicit --model: pin it. Same route as `state` keeps the epoch
 *   and prefix; a different route is a recorded switch (epoch + 1,
 *   prefixStable false — the caller surfaces it, never silent).
 * - No --model but a session resume (--session/--continue) with a
 *   pinned state: inject `--model <pinned>` so the resumed session
 *   cannot drift onto config-default routing and fragment its cache.
 * - No --model and no resume: a fresh session; config decides, and
 *   any stored pin is left untouched (injected=false).
 * - Invalid explicit model: { ok:false } — caller must not spawn.
 *
 * Pure: returns the argv to spawn plus the pin result.
 */
export function applyRoutePin(argv, state) {
  const args = Array.isArray(argv) ? [...argv] : [];
  const { model, session, continue: cont } = parseForkRoute(args);
  if (model !== null) {
    const pin = pinRoute(state ?? null, model);
    if (!pin.ok) return { ok: false, error: pin.error, argv: args, state: state ?? null };
    return {
      ok: true, argv: args, state: pin.state, switched: pin.switched,
      prefixStable: pin.prefixStable, injected: false, route: pin.state.route,
    };
  }
  if ((session || cont) && validPinState(state)) {
    return {
      ok: true,
      argv: [args[0], "--model", state.route.id, ...args.slice(1)],
      state, switched: false, prefixStable: true, injected: true, route: state.route,
    };
  }
  return {
    ok: true, argv: args, state: state ?? null, switched: false,
    prefixStable: false, injected: false, route: null,
  };
}

// ---------- measured cache gate ----------

function commonPrefixLength(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

/**
 * Measure exact-prefix cache performance over a sequence of request
 * bodies (strings or Buffers) and evaluate the B-018 gates:
 * cumulative hit ratio over entries 1-20 (cold first entry included)
 * >= 90%, steady entries 5-20 >= 95%. An entry's hit is its longest
 * common prefix with any earlier entry (providers store prefix
 * units); entry 1 is cold by definition. Consecutive entries that
 * are not append-only growth count as prefix divergences.
 * Junk input is no-data, never a pass.
 */
export function measurePrefixCache(bodies) {
  if (!Array.isArray(bodies) || bodies.some((b) => typeof b !== "string" && !Buffer.isBuffer(b))) {
    return { status: "no-data", pass: false, reasons: ["missing_or_invalid_measurements"], entries: [] };
  }
  const bufs = bodies.map((b) => (Buffer.isBuffer(b) ? b : Buffer.from(b, "utf8")));
  const entries = bufs.map((buf, index) => {
    let hit = 0;
    for (let j = 0; j < index; j++) hit = Math.max(hit, commonPrefixLength(bufs[j], buf));
    return { index, total: buf.length, hit, hitRatio: buf.length === 0 ? 0 : hit / buf.length };
  });
  let divergences = 0;
  for (let i = 1; i < bufs.length; i++) {
    const common = commonPrefixLength(bufs[i - 1], bufs[i]);
    if (common < bufs[i - 1].length) divergences++;
  }
  const ratio = (rows) => {
    const total = rows.reduce((a, r) => a + r.total, 0);
    return total === 0 ? NaN : rows.reduce((a, r) => a + r.hit, 0) / total;
  };
  const cumulative = ratio(entries.slice(0, 20));
  const steady = ratio(entries.slice(4, 20));
  const gate = cacheGate({ cumulative, steady, turns: Math.min(entries.length, 20) });
  return { ...gate, cumulative, steady, divergences, entries };
}
