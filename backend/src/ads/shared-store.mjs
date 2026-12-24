// Shared house store — one counters/dedupe store for every ads
// surface (B-021, house-only launch).
//
// Why this exists: the concurrency harness pinned the wiring hazard
// that separate in-memory impression stores do NOT share a cap —
// two endpoints each allow their own 6 viewable/day/user. The fix
// is structural, not documentary: the host creates ONE store here
// and builds next/impression/usage handlers from it via
// createSharedAdsHandlers. Those handlers fail closed when the
// store is missing, forged, misconfigured, or not distributed
// enough for the declared deployment — they never fall back to a
// fresh per-request store (which would silently reset the cap).
//
// Backends:
//   - memory (default): single-process only, distributed:false.
//     Correct for one isolate/process and for tests; the cap is
//     held by synchronous check-and-count in impression.mjs.
//   - D1: pass `counters` from createD1HouseCounters(db)
//     (counters.mjs). distributed:true — every isolate sharing the
//     database shares dedupe (PK) and the cap (trigger), enforced
//     inside one atomic insert statement.
// Declaring instances>1 / distributed:true / deployment:"multi"
// with a memory store refuses every surface
// (shared_store_not_distributed) instead of multiplying the cap.
//
// Launch contract unchanged: placeholder creatives pending/
// .example/not_approved serve nothing (servable 0), cap 6
// viewable/day/user TOTAL house counting >=1000ms focus or user
// action, served/viewable/clicked separate, dedupe before cap
// (duplicate at cap is a 200 no-op), revenue zero, direct/paid
// suppressed, aggregate direct cap undecided (Mikey #6, not
// invented). No network, no clock, no env: host supplies context.
// Query/body can never supply the store, enable ads, lift the
// kill switch, inject creatives, or lower the stored counter.

import {
  DAILY_VIEWABLE_CAP,
  PER_AD_VIEWABLE_CAP,
  isEligiblePlan,
  PLAN_REASON,
  PLACEHOLDER_HOUSE_CREATIVES,
  routeAdsReason,
  turnCountReason,
} from "./house.mjs";
import {
  createImpressionEndpoint,
  handleAdsImpressionRequest,
} from "./impression.mjs";
import { handleAdsNextRequest } from "./next.mjs";
import { handleAdsUsageRequest } from "./usage.mjs";

export const SHARED_STORE_KIND = "busker-shared-house-store";
export const SHARED_STORE_ERRORS = Object.freeze([
  "shared_store_missing",
  "shared_store_invalid",
  "shared_store_not_distributed",
  "shared_store_config_invalid",
  "shared_store_unavailable",
]);

/** Hard ceiling for one shared-store backend op; config may
 * only lower it. PASS 368 selective (nordicnode0012@gmail.com
 * Space delta 67 tar 4e32b42e, crosscheck 78cf07fa
 * ads/telemetry bounded, repo-native, not verbatim): the D1
 * counters adapter bounds its own ops, but a counters backend
 * that hangs previously hung recordEvent/counters/
 * viewableByCreative — and therefore the next/impression/
 * usage handlers — forever. Now each backend call races the
 * bound and a timeout maps to the existing fail-closed
 * contracts (503 unavailable, null counters = cap, per-ad
 * cap-all); a late landing still counts exactly once via
 * dedupe/cap SQL and a late rejection is swallowed. */
export const SHARED_STORE_OP_TIMEOUT_MS = 2_000;
const SHARED_STORE_TIMED_OUT = Symbol("shared_store_op_timed_out");

async function boundedStoreOp(work, opTimeoutMs) {
  const op = Promise.resolve(work);
  void op.catch(() => {});
  const signal = globalThis.AbortSignal.timeout(opTimeoutMs);
  const raced = await Promise.race([
    op,
    new Promise((resolve) => {
      if (signal.aborted) resolve(SHARED_STORE_TIMED_OUT);
      else signal.addEventListener("abort",
        () => resolve(SHARED_STORE_TIMED_OUT), { once: true });
    }),
  ]);
  if (raced === SHARED_STORE_TIMED_OUT)
    throw new Error("shared_store_op_timed_out");
  return raced;
}

const registry = new WeakSet();
const namedStores = new Map();

// Junk cap config can only lower the settled cap of 6, never lift
// it (CLI impression parity).
const clampCap = (cap) =>
  Number.isInteger(cap) && cap >= 0
    ? Math.min(cap, DAILY_VIEWABLE_CAP)
    : DAILY_VIEWABLE_CAP;

const hasControls = (t) =>
  [...String(t)].some((ch) => ch.codePointAt(0) < 32 || ch.codePointAt(0) === 127);
const isToken = (t) =>
  typeof t === "string" && t.length >= 1 && t.length <= 128 &&
  !hasControls(t) && !t.includes(";");
const isLocalDate = (t) => {
  if (typeof t !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(t)) return false;
  const d = new Date(`${t}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t;
};
const validBucket = (bucket) =>
  bucket !== null && typeof bucket === "object" && !Array.isArray(bucket) &&
  isToken(bucket.installDayHash) && isLocalDate(bucket.localDate);

const isCount = (n) => Number.isInteger(n) && n >= 0;
const validCounters = (c) =>
  c !== null && typeof c === "object" && !Array.isArray(c) &&
  isCount(c.served) && isCount(c.viewable) && isCount(c.clicked)
    ? { served: c.served, viewable: c.viewable, clicked: c.clicked }
    : null;

const unavailable = () => ({
  status: 503, counted: false, errors: ["shared_store_unavailable"],
});

// Create the one shared store. `counters` is the D1 adapter from
// createD1HouseCounters(db); omit it for the in-memory backend.
// A malformed counters backend throws at wiring time (host bug,
// loud) rather than degrading to per-request counting. The D1
// schema fixes the cap at 6 in its trigger/CHECK, so a lower cap
// config with a D1 backend also throws (Space107): a descriptor
// claiming cap 3 while the database counts to 6 would be a silent
// lie, and a pre-read check here would race across isolates.
export function createSharedHouseStore({
  cap = DAILY_VIEWABLE_CAP,
  creatives = PLACEHOLDER_HOUSE_CREATIVES,
  counters = null,
  opTimeoutMs,
} = {}) {
  if (opTimeoutMs !== undefined &&
      (!Number.isSafeInteger(opTimeoutMs) || opTimeoutMs < 1 ||
       opTimeoutMs > SHARED_STORE_OP_TIMEOUT_MS))
    throw new TypeError(
      "createSharedHouseStore opTimeoutMs invalid: lower-only " +
      `1..${SHARED_STORE_OP_TIMEOUT_MS}`);
  const backendTimeoutMs = opTimeoutMs ?? SHARED_STORE_OP_TIMEOUT_MS;
  const storeCap = clampCap(cap);
  const storeCreatives = Object.freeze(
    Array.isArray(creatives) ? [...creatives] : []);
  let backend = "memory";
  let endpoint = null;
  if (counters !== null && counters !== undefined) {
    if (typeof counters !== "object" ||
        typeof counters.recordEvent !== "function" ||
        typeof counters.counters !== "function" ||
        typeof counters.viewableTodayHouseTotal !== "function" ||
        typeof counters.viewableByCreative !== "function")
      throw new TypeError(
        "createSharedHouseStore counters backend invalid: " +
        "pass createD1HouseCounters(db) or omit for memory");
    if (storeCap !== DAILY_VIEWABLE_CAP)
      throw new TypeError(
        "createSharedHouseStore cap with D1 backend must be " +
        `${DAILY_VIEWABLE_CAP} (schema trigger/CHECK); ` +
        "a lower cap is memory-backend only");
    backend = "d1";
  } else {
    endpoint = createImpressionEndpoint({
      cap: storeCap, creatives: storeCreatives,
    });
  }
  const distributed = backend === "d1";

  // Same result contract as impression.mjs / counters.mjs:
  // 202 counted, 200 duplicate, 409 daily_cap_reached, 422 invalid.
  // A backend failure is 503 shared_store_unavailable, counted
  // false — never a guessed count.
  async function recordEvent(rawEvent = {}, options = {}) {
    if (backend === "memory")
      return endpoint.handle(rawEvent, { nowMs: options?.nowMs ?? null });
    let result;
    try {
      result = await boundedStoreOp(
        counters.recordEvent(rawEvent, options ?? {}),
        backendTimeoutMs);
    } catch {
      return unavailable();
    }
    if (result === null || typeof result !== "object" ||
        !Number.isInteger(result.status) ||
        typeof result.counted !== "boolean")
      return unavailable();
    return result;
  }

  // Bucket counters, or null when the bucket is invalid or the
  // backend read fails — callers fail closed on null.
  async function readCounters(bucket) {
    if (!validBucket(bucket)) return null;
    if (backend === "memory") {
      const key = `${bucket.installDayHash}:${bucket.localDate}`;
      return validCounters(
        endpoint.snapshot()[key] ?? { served: 0, viewable: 0, clicked: 0 });
    }
    try {
      return validCounters(await boundedStoreOp(
        counters.counters(bucket), backendTimeoutMs));
    } catch {
      return null;
    }
  }

  // Cap input for GET /v1/ads/next. Invalid bucket or failed read
  // returns the cap itself: blocked, never unlimited.
  async function viewableTodayHouseTotal(bucket) {
    const counts = await readCounters(bucket);
    return counts ? counts.viewable : storeCap;
  }

  // Per-ad viewable counts for the bucket (Space165 cap 3/ad).
  // Memory backend reads the endpoint; D1 reads the event log via
  // counters.viewableByCreative. A failed or junk D1 read fails
  // closed at the cap for every store creative — unknown per-ad
  // counts must never reopen a capped creative. Invalid bucket
  // returns null (the total read already blocks at the cap).
  async function viewableByCreative(bucket) {
    if (!validBucket(bucket)) return null;
    if (backend === "memory") {
      const key = `${bucket.installDayHash}:${bucket.localDate}`;
      return endpoint.perAdSnapshot()[key] ?? {};
    }
    const capAll = () => Object.fromEntries(
      storeCreatives
        .map((c) => c?.id)
        .filter((id) => typeof id === "string" && id)
        .map((id) => [id, PER_AD_VIEWABLE_CAP]));
    let counts;
    try {
      counts = await boundedStoreOp(
        counters.viewableByCreative(bucket), backendTimeoutMs);
    } catch {
      return capAll();
    }
    if (counts === null || typeof counts !== "object" ||
        Array.isArray(counts))
      return capAll();
    const validated = {};
    for (const [id, value] of Object.entries(counts)) {
      if (!isToken(id) || !Number.isSafeInteger(value) || value < 0)
        return capAll();
      validated[id] = value;
    }
    return validated;
  }

  const descriptor = Object.freeze({
    kind: SHARED_STORE_KIND,
    backend,
    distributed,
    cap: storeCap,
  });
  const store = Object.freeze({
    kind: SHARED_STORE_KIND,
    backend,
    distributed,
    cap: storeCap,
    creatives: storeCreatives,
    descriptor,
    recordEvent,
    // Impression-endpoint shape, so the store can be injected
    // anywhere an endpoint is accepted (memory backend only;
    // D1 recordEvent is async, use createSharedAdsHandlers).
    handle: backend === "memory" ? endpoint.handle : null,
    counters: readCounters,
    viewableTodayHouseTotal,
    viewableByCreative,
    // Memory backend enumerates buckets; D1 has no enumeration
    // here (read counters(bucket) for the bucket you own).
    snapshot: () => (backend === "memory" ? endpoint.snapshot() : null),
  });
  registry.add(store);
  return store;
}

// Process-wide named store: repeated calls with the same name
// return the SAME instance, so independently wired routes in one
// process cannot each mint their own cap. Asking an existing name
// for a different backend or cap throws instead of silently
// keeping the first configuration.
export function sharedHouseStoreFor(name = "default", options = {}) {
  if (!isToken(name))
    throw new TypeError("sharedHouseStoreFor name invalid");
  const existing = namedStores.get(name);
  if (existing) {
    const wantsD1 = options?.counters !== null &&
      options?.counters !== undefined;
    if (wantsD1 !== existing.distributed)
      throw new Error(
        `shared store "${name}" already created with backend ` +
        `${existing.backend}; refusing to reconfigure`);
    if (options?.cap !== undefined && clampCap(options.cap) !== existing.cap)
      throw new Error(
        `shared store "${name}" already created with cap ` +
        `${existing.cap}; refusing to reconfigure`);
    return existing;
  }
  const store = createSharedHouseStore(options ?? {});
  namedStores.set(name, store);
  return store;
}

export function isSharedHouseStore(value) {
  return value !== null && typeof value === "object" && registry.has(value);
}

// Validate a host-supplied store for a declared deployment.
// Returns {ok, store, errors}; never substitutes a fresh store.
export function assertSharedHouseStore(store, {
  instances = 1,
  distributed = false,
  deployment = "single",
} = {}) {
  const fail = (error) => ({ ok: false, store: null, errors: [error] });
  if (!Number.isInteger(instances) || instances < 1 ||
      typeof distributed !== "boolean" ||
      !["single", "multi", "distributed"].includes(deployment))
    return fail("shared_store_config_invalid");
  if (store === null || store === undefined)
    return fail("shared_store_missing");
  if (!isSharedHouseStore(store)) return fail("shared_store_invalid");
  const needsDistributed =
    instances > 1 || distributed || deployment !== "single";
  if (needsDistributed && !store.distributed)
    return fail("shared_store_not_distributed");
  return { ok: true, store, errors: [] };
}

const asObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? value : {};

// Build next/impression/usage handlers over ONE shared store.
// deps are authoritative host context: store, enabled, killSwitch,
// creatives, deployment shape. Per-request server context carries
// plan/turnCount/bucket (installDayHash+localDate)/width/index/
// after/tags/body/method/query. Request fields can never replace
// the store, enable ads, lift the kill switch, or inject creatives;
// the stored viewable total wins over any supplied/query total
// (max of the two, so a stale lower total cannot reopen the cap).
// Handlers are async uniformly (D1 backend); await every call.
export function createSharedAdsHandlers(deps = {}) {
  const config = asObject(deps);
  const checked = assertSharedHouseStore(config.store, config);
  const store = checked.ok ? checked.store : null;
  const storeError = checked.ok ? null : checked.errors[0];
  const enabled = config.enabled === true;
  const killSwitch = config.killSwitch === true;
  const creatives = config.creatives ?? store?.creatives ??
    PLACEHOLDER_HOUSE_CREATIVES;
  const descriptor = store ? store.descriptor : null;
  // Host clock only (value or function), never request/query/body:
  // without it expiry-bearing creatives are unprovable and the
  // next/impression/usage surfaces fail closed on them.
  const hostNowMs = () => {
    try {
      const v = typeof config.nowMs === "function"
        ? config.nowMs() : config.nowMs;
      return Number.isSafeInteger(v) && v >= 0 ? v : null;
    } catch { return null; }
  };

  const bucketOf = (request) => ({
    installDayHash: request.installDayHash,
    localDate: request.localDate,
  });

  async function next(request = {}) {
    const req = asObject(request);
    // Kill switch / disabled keep their canonical reasons even
    // when the store is broken: paused/disabled is the truth.
    if (!killSwitch && enabled && storeError) {
      return {
        status: 200,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
        },
        body: {
          ad: null,
          reason: storeError,
          reasons: [storeError],
          rejected: [],
          tags: {},
          cap: { houseViewablePerDay: DAILY_VIEWABLE_CAP },
        },
      };
    }
    let viewableTodayHouseTotal = DAILY_VIEWABLE_CAP;
    let viewableByCreative = undefined;
    if (store) {
      const stored = await store.viewableTodayHouseTotal(bucketOf(req));
      const supplied = Number.isInteger(req.viewableTodayHouseTotal) &&
          req.viewableTodayHouseTotal >= 0
        ? req.viewableTodayHouseTotal : 0;
      viewableTodayHouseTotal = Math.max(stored, supplied);
      // Per-ad counts merge max-only: a stale supplied map can
      // never reopen per-ad headroom the store already consumed.
      const storedPerAd = typeof store.viewableByCreative === "function"
        ? await store.viewableByCreative(bucketOf(req)) : null;
      const merged = {};
      for (const map of [storedPerAd, req.viewableByCreative]) {
        if (!map || typeof map !== "object" || Array.isArray(map)) continue;
        for (const [id, value] of Object.entries(map))
          if (Number.isInteger(value) && value >= 0)
            merged[id] = Math.max(merged[id] ?? 0, value);
          else merged[id] = Math.max(merged[id] ?? 0, 3);
      }
      viewableByCreative = merged;
    }
    return handleAdsNextRequest({
      method: req.method,
      query: req.query,
      enabled,
      killSwitch,
      creatives,
      hasEligiblePaid: req.hasEligiblePaid === true,
      impressionIdFactory: config.impressionIdFactory ?? null,
      plan: req.plan,
      route: req.route,
      turnCount: req.turnCount,
      viewableTodayHouseTotal,
      viewableByCreative,
      width: req.width,
      index: req.index,
      after: req.after,
      tags: req.tags,
      nowMs: hostNowMs(),
    });
  }

  async function impression(request = {}) {
    const req = asObject(request);
    const method = String(req.method ?? "POST").toUpperCase();
    if (method !== "POST" || killSwitch || !enabled) {
      // Canonical 405 / kill_switch / ads_disabled shapes; the
      // endpoint is never reached on these paths.
      return handleAdsImpressionRequest({
        method: req.method, body: req.body, enabled, killSwitch,
        creatives: Array.isArray(creatives) ? creatives : [],
      });
    }
    // Plan gate (host session plan, never body): Plus/BYOK/junk
    // supplied plans count nothing and never reach the store, so
    // dedupe/cap stay unconsumed. Omitted plan = legacy behavior.
    // Route gate likewise for a supplied BYOK/junk route, and the
    // first-turns gate for a supplied 0-3/junk turnCount.
    const gateReason =
      req.plan !== undefined && !isEligiblePlan(req.plan) ? PLAN_REASON
      : routeAdsReason(req.route)
        ?? (req.turnCount !== undefined
          ? turnCountReason(req.turnCount) : null);
    if (gateReason) {
      return {
        status: 200,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
        },
        body: { counted: false, errors: [gateReason] },
      };
    }
    if (storeError) {
      return {
        status: 503,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
        },
        body: { counted: false, errors: [storeError] },
      };
    }
    const result = await store.recordEvent(req.body ?? {}, {
      now: req.now,
      nowMs: hostNowMs(),
    });
    return {
      status: result.status,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
      },
      body: result,
    };
  }

  async function usage(request = {}) {
    const req = asObject(request);
    const counters = store ? await store.counters(bucketOf(req)) : null;
    const reply = handleAdsUsageRequest({
      method: req.method,
      query: req.query,
      enabled,
      killSwitch,
      creatives,
      plan: req.plan,
      turnCount: req.turnCount,
      localDate: req.localDate,
      counters,
      nowMs: hostNowMs(),
    });
    if (reply.status === 200)
      reply.body = {
        ...reply.body,
        sharedStore: descriptor ?? { ok: false, error: storeError },
      };
    return reply;
  }

  return Object.freeze({
    ok: checked.ok,
    errors: checked.errors,
    store: descriptor,
    next,
    impression,
    usage,
  });
}
