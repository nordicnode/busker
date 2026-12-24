// Guest quota (selective TS port of backend Space delta
// guest-quota.mjs, PASS 227 bundle; no download actions, port of
// inspected rules). Exact 3 admitted requests/day/UTC per
// lowercase-hex HMAC-SHA-256 guest_key_hash, global 300/day INTERIM
// anti-Sybil bound. Count bound only: spend_authorized is always
// false and pool_micro_usd 0 — a paid guest still needs revenue-pool
// + budget authorization, and pool $0 refuses first without burning
// quota. Raw IP/device/user/prompt/code/output fields are refused
// whole; stored state is hashes/request ids/counts/timestamps only.
// Reserve counts immediately, exactly once by request_id; complete/
// release never refund. No guest auth is invented here; completions wiring is
// createGuestQuotaPort below (HMAC-hashed JWT subject).
//
// PASS 290 selective hardening (nordicnode0012@gmail.com Space 52
// files PASS 290 tar 70f2e555 vs d265dbf; Space publishes no
// read/download actions, so repo-native port, not verbatim): a
// throwing/junk guest port releases the funded pool hold instead
// of leaking it, junk pool figures never reserve, and a junk
// quota config fails closed instead of unbounding the quota.
//
// PASS 347 selective hardening (nordicnode0012@gmail.com Space59
// vs ed852f5, revenue-pool b677ac07, guest-quota 013fa650;
// Space publishes no read/download actions, so repo-native
// port, not verbatim): guest-quota RPCs are bounded in time.
// A hung DO fetch, DO storage get/put, or pool/guest reserve
// previously wedged the caller forever (routes bound their own
// admission race, but the port/DO/authorize paths did not);
// now each races GUEST_QUOTA_RPC_TIMEOUT_MS (lower-only
// override), a timeout fails closed unavailable, a late
// landing is ignored and a late rejection swallowed. A timed
// out reserve may have burned quota server-side; it is never
// refunded, consistent with reserve-counts-immediately.
//
// PASS 365 selective hardening (nordicnode0012@gmail.com Space59
// vs 467ac6e, guest-quota 41cb2028 admission bounded, boot
// 75cc2758 seam bounded, delta67 tar 94bb87e1; Space publishes
// no read/download actions, so repo-native port, not verbatim):
// admission inputs/state are bounded in shape as well as time.
// A throwing rpcTimeoutMs/hold getter previously escaped
// authorizeGuestPoolRequest (leaking the pool hold), corrupt
// saved DO state (negative counts) admitted past quota with
// remaining > daily max, and an unbounded subject reached the
// DO fetch. All fail closed unavailable now.

import { readBoundedJson } from "./bounded-body.ts";

export const GUEST_QUOTA_RPC_TIMEOUT_MS = 2_000;
/** PASS 351: quota bodies bounded in size as well as time;
 * request.json()/response.json() buffered without a cap. */
export const GUEST_QUOTA_BODY_MAX_BYTES = 4_096;
export const GUEST_DAILY_MAX = 3;
export const GUEST_GLOBAL_DAILY_MAX = 300;
/** PASS 365: saved DO state / port input shape bounds. State
 * holds today+yesterday, <= global max requests/day. */
export const GUEST_QUOTA_SAVED_STATE_MAX_BYTES = 262_144;
export const GUEST_SUBJECT_MAX_CHARS = 128;
export const GUEST_HMAC_SECRET_MAX_CHARS = 4_096;
const HASH = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const RPC_TIMED_OUT = Symbol("guest_quota_rpc_timed_out");

/** Lower-only RPC bound: 1..GUEST_QUOTA_RPC_TIMEOUT_MS, else
 * null (caller fails closed, never an unbounded RPC). */
export function resolveGuestQuotaRpcTimeoutMs(
  value: unknown,
): number | null {
  if (value === undefined) return GUEST_QUOTA_RPC_TIMEOUT_MS;
  return Number.isSafeInteger(value) && (value as number) >= 1 &&
      (value as number) <= GUEST_QUOTA_RPC_TIMEOUT_MS
    ? (value as number)
    : null;
}

async function boundedRpc<T>(
  op: Promise<T>,
  timeoutMs: number,
): Promise<T | typeof RPC_TIMED_OUT> {
  const tracked = Promise.resolve(op);
  // A rejection landing after the timeout won must never
  // surface as an unhandled rejection.
  tracked.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      tracked,
      new Promise<typeof RPC_TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(RPC_TIMED_OUT), timeoutMs);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface GuestQuotaConfig {
  dailyRequests: number;
  globalDailyRequests: number;
}

/** Env may only lower the bounds; above-max/malformed fails closed
 * (null), never clamped. Absent = the INTERIM defaults. */
export function parseGuestQuotaConfig(env: {
  GUEST_QUOTA_DAILY_REQUESTS?: string;
  GUEST_QUOTA_GLOBAL_DAILY_REQUESTS?: string;
}): GuestQuotaConfig | null {
  let dailyRaw: string | undefined, globalRaw: string | undefined;
  try {
    dailyRaw = env?.GUEST_QUOTA_DAILY_REQUESTS;
    globalRaw = env?.GUEST_QUOTA_GLOBAL_DAILY_REQUESTS;
  } catch {
    return null;
  }
  const parse = (v: string | undefined, max: number): number | null => {
    if (v === undefined || v === "") return max;
    if (typeof v !== "string" || v.length > 16 || !/^\d+$/.test(v)) {
      return null;
    }
    const n = Number(v);
    return n >= 1 && n <= max ? n : null;
  };
  const daily = parse(dailyRaw, GUEST_DAILY_MAX);
  const global = parse(globalRaw, GUEST_GLOBAL_DAILY_MAX);
  return daily === null || global === null
    ? null
    : { dailyRequests: daily, globalDailyRequests: global };
}

export interface GuestReserveInput {
  guest_key_hash: string;
  request_id: string;
  day: string;
}

export type GuestReserveDecision =
  | { allowed: true; replay: boolean; remaining: number; spend_authorized: false; pool_micro_usd: 0 }
  | { allowed: false; reason: "guest_quota_exhausted" | "guest_global_quota_exhausted" | "guest_request_conflict" | "guest_quota_unavailable" };

interface DayState {
  total: number;
  perGuest: Record<string, number>;
  requests: Record<string, string>; // request_id -> guest_key_hash
}

export class GuestQuotaState {
  private days = new Map<string, DayState>();
  private config: GuestQuotaConfig;

  constructor(config: GuestQuotaConfig) {
    // Snapshot + bound: junk/above-max config is 0 (admits
    // nothing), never an unbounded quota or a live getter.
    const bound = (v: unknown, max: number): number =>
      Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= max
        ? (v as number)
        : 0;
    try {
      this.config = {
        dailyRequests: bound(config?.dailyRequests, GUEST_DAILY_MAX),
        globalDailyRequests: bound(
          config?.globalDailyRequests, GUEST_GLOBAL_DAILY_MAX,
        ),
      };
    } catch {
      this.config = { dailyRequests: 0, globalDailyRequests: 0 };
    }
  }

  reserve(input: unknown): GuestReserveDecision {
    // Strict exact-key, single snapshot: content/raw-identity fields
    // refuse the whole request. PASS 365: keys are counted and the
    // 3 fields read once, instead of stringifying an unbounded
    // object before validation; types/lengths bound before regex.
    if (typeof input !== "object" || input === null ||
        Array.isArray(input)) {
      return { allowed: false, reason: "guest_quota_unavailable" };
    }
    let keys: string[];
    let guest_key_hash: unknown, request_id: unknown, day: unknown;
    try {
      keys = Object.keys(input);
      if (keys.length !== 3 ||
          keys.sort().join(",") !== "day,guest_key_hash,request_id") {
        return { allowed: false, reason: "guest_quota_unavailable" };
      }
      const raw = input as Record<string, unknown>;
      guest_key_hash = raw.guest_key_hash;
      request_id = raw.request_id;
      day = raw.day;
    } catch {
      return { allowed: false, reason: "guest_quota_unavailable" };
    }
    if (typeof guest_key_hash !== "string" ||
        typeof request_id !== "string" || typeof day !== "string" ||
        guest_key_hash.length !== 64 || request_id.length > 128 ||
        day.length !== 10 ||
        !HASH.test(guest_key_hash) || !ID.test(request_id) ||
        !DAY.test(day) || !isRealDay(day)) {
      return { allowed: false, reason: "guest_quota_unavailable" };
    }
    this.prune(day);
    let state = this.days.get(day);
    if (!state) {
      state = { total: 0, perGuest: {}, requests: {} };
      this.days.set(day, state);
    }
    const prior = state.requests[request_id];
    if (prior !== undefined) {
      if (prior !== guest_key_hash) {
        return { allowed: false, reason: "guest_request_conflict" };
      }
      // Same-params replay: no recount, terminal id stays burned.
      return {
        allowed: true, replay: true,
        remaining: Math.max(0, this.config.dailyRequests - (state.perGuest[guest_key_hash] ?? 0)),
        spend_authorized: false, pool_micro_usd: 0,
      };
    }
    if ((state.perGuest[guest_key_hash] ?? 0) >= this.config.dailyRequests) {
      return { allowed: false, reason: "guest_quota_exhausted" };
    }
    if (state.total >= this.config.globalDailyRequests) {
      return { allowed: false, reason: "guest_global_quota_exhausted" };
    }
    state.perGuest[guest_key_hash] = (state.perGuest[guest_key_hash] ?? 0) + 1;
    state.total += 1;
    state.requests[request_id] = guest_key_hash;
    return {
      allowed: true, replay: false,
      remaining: this.config.dailyRequests - (state.perGuest[guest_key_hash] as number),
      spend_authorized: false, pool_micro_usd: 0,
    };
  }

  /** Complete/release never refund: deliberately no state change. */
  complete(): void {}

  private prune(today: string): void {
    // Keep today + yesterday only.
    const keep = new Set([today, shiftDay(today, -1)]);
    for (const day of this.days.keys()) {
      if (!keep.has(day)) this.days.delete(day);
    }
  }
}

function isRealDay(day: string): boolean {
  const d = new Date(day + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

function shiftDay(day: string, delta: number): string {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/**
 * Pool-first ordering: a $0/exhausted pool refuses (402) before any
 * guest quota is burned and with no upstream call; if the guest
 * quota then refuses, the funded pool hold is released.
 */
export async function authorizeGuestPoolRequest(input: {
  poolUsdMicros: number;
  reservePool(): Promise<{ allowed: boolean; release(): Promise<void> }>;
  reserveGuest(): Promise<GuestReserveDecision>;
  rpcTimeoutMs?: number;
}): Promise<
  | { allowed: true; guest: Extract<GuestReserveDecision, { allowed: true }> }
  | { allowed: false; status: 402 | 403 | 409 | 503; reason: string }
> {
  let pool: unknown;
  try {
    pool = input?.poolUsdMicros;
  } catch {
    pool = undefined;
  }
  if (!Number.isSafeInteger(pool) || (pool as number) <= 0 ||
      (pool as number) > 1_000_000) {
    return { allowed: false, status: 402, reason: "paid_pool_empty" };
  }
  let rpcTimeoutRaw: unknown;
  try {
    rpcTimeoutRaw =
      (input as { rpcTimeoutMs?: unknown } | null)?.rpcTimeoutMs;
  } catch {
    return { allowed: false, status: 503, reason: "guest_quota_unavailable" };
  }
  const timeoutMs = resolveGuestQuotaRpcTimeoutMs(rpcTimeoutRaw);
  if (timeoutMs === null) {
    return { allowed: false, status: 503, reason: "guest_quota_unavailable" };
  }
  let hold: { allowed: boolean; release(): Promise<void> };
  try {
    const raced = await boundedRpc(
      Promise.resolve().then(() => input.reservePool()), timeoutMs);
    if (raced === RPC_TIMED_OUT) {
      // Unknown whether a hold was taken; it expires by
      // reservation TTL and never admits on a guess.
      return { allowed: false, status: 503, reason: "paid_pool_unavailable" };
    }
    hold = raced;
  } catch {
    return { allowed: false, status: 503, reason: "paid_pool_unavailable" };
  }
  // From here a pool hold may exist: every failure (throwing/
  // junk hold shape, guest throw, junk decision, refusal)
  // releases it exactly once here, never leaks it until
  // reservation expiry. hold.allowed is read once: a throwing
  // or flipping getter must not escape or strand the hold.
  const release = async (): Promise<void> => {
    try {
      await boundedRpc(
        Promise.resolve().then(() => hold.release()), timeoutMs);
    } catch {
      // Release failure is reconciled by reservation expiry;
      // it never turns a refusal into an admission.
    }
  };
  let holdAllowed: unknown;
  try {
    holdAllowed = (hold as { allowed?: unknown } | null)?.allowed;
  } catch {
    holdAllowed = undefined;
  }
  if (holdAllowed === false) {
    return { allowed: false, status: 402, reason: "paid_pool_exhausted" };
  }
  if (holdAllowed !== true) {
    await release();
    return { allowed: false, status: 503, reason: "paid_pool_unavailable" };
  }
  let guest: GuestReserveDecision;
  try {
    const raced = await boundedRpc(
      Promise.resolve().then(() => input.reserveGuest()), timeoutMs);
    if (raced === RPC_TIMED_OUT) throw new Error("guest_quota_rpc_timed_out");
    guest = raced;
  } catch {
    await release();
    return { allowed: false, status: 503, reason: "guest_quota_unavailable" };
  }
  let allowed: unknown, reason: unknown;
  try {
    const raw = guest as unknown as Record<string, unknown> | null;
    allowed = raw?.allowed;
    reason = raw?.reason;
  } catch {
    allowed = undefined;
  }
  // An allowed decision must carry the full safe shape too:
  // spend_authorized/pool figures are never taken on trust.
  let shapeOk = false;
  try {
    const raw = guest as unknown as Record<string, unknown> | null;
    shapeOk =
      allowed === true &&
      typeof raw?.replay === "boolean" &&
      Number.isSafeInteger(raw?.remaining) &&
      (raw?.remaining as number) >= 0 &&
      (raw?.remaining as number) <= GUEST_DAILY_MAX &&
      raw?.spend_authorized === false &&
      raw?.pool_micro_usd === 0;
  } catch {
    shapeOk = false;
  }
  if (!shapeOk) {
    await release();
    const known =
      reason === "guest_quota_exhausted" ||
      reason === "guest_global_quota_exhausted" ||
      reason === "guest_request_conflict" ||
      reason === "guest_quota_unavailable"
        ? reason
        : "guest_quota_unavailable";
    const status = known === "guest_request_conflict" ? 409
      : known === "guest_quota_unavailable" ? 503 : 403;
    return { allowed: false, status, reason: known };
  }
  return {
    allowed: true,
    guest: guest as Extract<GuestReserveDecision, { allowed: true }>,
  };
}

/** Validate persisted DO state: bounded size, at most
 * today+yesterday entries, exact day shape, counts within
 * caps, and total == request log == per-guest sum (reserve
 * increments all three together). Anything else is corrupt
 * and must not admit. */
export function parseSavedGuestQuotaState(
  saved: unknown,
): Map<string, DayState> | null {
  if (typeof saved !== "string" ||
      saved.length > GUEST_QUOTA_SAVED_STATE_MAX_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(saved);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length > 2) return null;
  const days = new Map<string, DayState>();
  for (const entry of parsed) {
    if (!Array.isArray(entry) || entry.length !== 2) return null;
    const [day, state] = entry as [unknown, unknown];
    if (typeof day !== "string" || !DAY.test(day) || !isRealDay(day) ||
        days.has(day)) return null;
    if (typeof state !== "object" || state === null ||
        Array.isArray(state)) return null;
    const keys = Object.keys(state).sort();
    if (keys.join(",") !== "perGuest,requests,total") return null;
    const { total, perGuest, requests } = state as DayState;
    if (!Number.isSafeInteger(total) || total < 0 ||
        total > GUEST_GLOBAL_DAILY_MAX) return null;
    if (typeof perGuest !== "object" || perGuest === null ||
        Array.isArray(perGuest) ||
        typeof requests !== "object" || requests === null ||
        Array.isArray(requests)) return null;
    const guestEntries = Object.entries(perGuest);
    const requestEntries = Object.entries(requests);
    if (guestEntries.length > GUEST_GLOBAL_DAILY_MAX ||
        requestEntries.length !== total) return null;
    let sum = 0;
    for (const [hash, count] of guestEntries) {
      if (!HASH.test(hash) || !Number.isSafeInteger(count) ||
          count < 1 || count > GUEST_DAILY_MAX) return null;
      sum += count;
    }
    if (sum !== total) return null;
    const counted = new Map<string, number>();
    for (const [requestId, hash] of requestEntries) {
      if (!ID.test(requestId) || typeof hash !== "string" ||
          !HASH.test(hash)) return null;
      counted.set(hash, (counted.get(hash) ?? 0) + 1);
    }
    if (counted.size !== guestEntries.length) return null;
    for (const [hash, count] of guestEntries) {
      if (counted.get(hash) !== count) return null;
    }
    days.set(day, { total, perGuest, requests });
  }
  return days;
}

/** Durable Object shell: singleton, serialised reserve. Binding
 * GUEST_QUOTA is INTERIM; absent binding must fail closed in the
 * caller (503 guest_quota_unavailable), never admit. */
export class GuestQuota {
  private state: GuestQuotaState | null = null;

  private ctx: DurableObjectState;
  private env: {
    GUEST_QUOTA_DAILY_REQUESTS?: string;
    GUEST_QUOTA_GLOBAL_DAILY_REQUESTS?: string;
  };

  constructor(
    ctx: DurableObjectState,
    env: {
      GUEST_QUOTA_DAILY_REQUESTS?: string;
      GUEST_QUOTA_GLOBAL_DAILY_REQUESTS?: string;
    },
  ) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    // PASS 365: reserve is POST-only; any other method (or a
    // throwing method getter) fails closed, never reserves.
    let method: unknown;
    try {
      method = request?.method;
    } catch {
      method = undefined;
    }
    if (method !== "POST") {
      return Response.json(
        { allowed: false, reason: "guest_quota_unavailable" },
        { status: 405 },
      );
    }
    const config = parseGuestQuotaConfig(this.env);
    if (!config) {
      return Response.json(
        { allowed: false, reason: "guest_quota_unavailable" },
        { status: 503 },
      );
    }
    if (!this.state) {
      let saved: string | typeof RPC_TIMED_OUT | undefined;
      try {
        saved = await boundedRpc(
          Promise.resolve().then(() =>
            this.ctx.storage.get<string>("guest-quota-v1")),
          GUEST_QUOTA_RPC_TIMEOUT_MS,
        );
      } catch {
        saved = RPC_TIMED_OUT;
      }
      if (saved === RPC_TIMED_OUT) {
        // Never reserve against a guessed-empty state: that
        // would recount burned quota after a restart.
        return Response.json(
          { allowed: false, reason: "guest_quota_unavailable" },
          { status: 503 },
        );
      }
      this.state = new GuestQuotaState(config);
      if (saved !== undefined) {
        // PASS 365: saved state is validated bounded before it
        // can admit anyone — corrupt/oversize counts (negative,
        // above caps, totals disagreeing with the request log)
        // fail closed instead of admitting past quota.
        const days = parseSavedGuestQuotaState(saved);
        if (!days) {
          this.state = null;
          return Response.json(
            { allowed: false, reason: "guest_quota_unavailable" },
            { status: 503 },
          );
        }
        (this.state as unknown as { days: Map<string, DayState> }).days =
          days;
      }
    }
    let body: unknown;
    try {
      body = await readBoundedJson(
        request.body, request.headers, GUEST_QUOTA_BODY_MAX_BYTES,
        GUEST_QUOTA_RPC_TIMEOUT_MS, "guest_quota_body_unavailable",
      );
    } catch {
      return Response.json(
        { allowed: false, reason: "guest_quota_unavailable" },
        { status: 400 },
      );
    }
    const decision = this.state.reserve(body);
    const days = (this.state as unknown as { days: Map<string, DayState> }).days;
    let stored: void | typeof RPC_TIMED_OUT;
    try {
      stored = await boundedRpc(
        Promise.resolve().then(() =>
          this.ctx.storage.put(
            "guest-quota-v1", JSON.stringify([...days]))),
        GUEST_QUOTA_RPC_TIMEOUT_MS,
      );
    } catch {
      stored = RPC_TIMED_OUT;
    }
    if (stored === RPC_TIMED_OUT && decision.allowed) {
      // Counted in memory (burned, never refunded) but not
      // proven durable: refuse rather than admit a reserve a
      // restart could recount.
      return Response.json(
        { allowed: false, reason: "guest_quota_unavailable" },
        { status: 503 },
      );
    }
    return Response.json(decision, {
      status: decision.allowed ? 200
        : decision.reason === "guest_request_conflict" ? 409
        : decision.reason === "guest_quota_unavailable" ? 503 : 403,
    });
  }
}

/** Port the completions route depends on. Subject is the JWT sub;
 * it is HMAC-hashed before anything is stored or sent to the DO. */
export interface GuestQuotaPort {
  reserve(input: {
    subject: string;
    requestId: string;
    day: string;
  }): Promise<GuestReserveDecision>;
}

const UNAVAILABLE: GuestReserveDecision = {
  allowed: false,
  reason: "guest_quota_unavailable",
};

function parseDecision(value: unknown): GuestReserveDecision {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return UNAVAILABLE;
  }
  const v = value as Record<string, unknown>;
  if (v.allowed === true) {
    if (
      typeof v.replay !== "boolean" ||
      typeof v.remaining !== "number" ||
      !Number.isInteger(v.remaining) ||
      v.remaining < 0 ||
      v.remaining > GUEST_DAILY_MAX ||
      v.spend_authorized !== false ||
      v.pool_micro_usd !== 0
    ) {
      return UNAVAILABLE;
    }
    return {
      allowed: true,
      replay: v.replay,
      remaining: v.remaining,
      spend_authorized: false,
      pool_micro_usd: 0,
    };
  }
  if (
    v.allowed === false &&
    (v.reason === "guest_quota_exhausted" ||
      v.reason === "guest_global_quota_exhausted" ||
      v.reason === "guest_request_conflict" ||
      v.reason === "guest_quota_unavailable")
  ) {
    return { allowed: false, reason: v.reason };
  }
  return UNAVAILABLE;
}

async function guestKeyHash(secret: string, subject: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`busker-guest-v1:${subject}`),
  );
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Wire the GuestQuota DO into completions. Absent binding or absent
 * HMAC secret fails closed (guest_quota_unavailable), never admits
 * and never falls back to a raw/unhashed identity. Any DO/transport
 * error or malformed decision also fails closed.
 */
export function createGuestQuotaPort(input: {
  namespace?: DurableObjectNamespace;
  hmacSecret?: string;
  rpcTimeoutMs?: number;
}): GuestQuotaPort {
  return {
    async reserve({ subject, requestId, day }) {
      let rpcTimeoutRaw: unknown, namespace: unknown, secret: unknown;
      try {
        rpcTimeoutRaw =
          (input as { rpcTimeoutMs?: unknown } | null)?.rpcTimeoutMs;
        namespace = input?.namespace;
        secret = input?.hmacSecret;
      } catch {
        return UNAVAILABLE;
      }
      const timeoutMs = resolveGuestQuotaRpcTimeoutMs(rpcTimeoutRaw);
      // PASS 365: admission inputs bounded before any hashing
      // or DO fetch — subject is a JWT sub (<=128 printable in
      // auth), requestId/day must match the DO's own shapes.
      if (!namespace || typeof secret !== "string" || !secret ||
          secret.length > GUEST_HMAC_SECRET_MAX_CHARS ||
          typeof subject !== "string" || !subject ||
          subject.length > GUEST_SUBJECT_MAX_CHARS ||
          typeof requestId !== "string" || !ID.test(requestId) ||
          typeof day !== "string" || !DAY.test(day) || !isRealDay(day) ||
          timeoutMs === null) {
        return UNAVAILABLE;
      }
      try {
        const hashed = await boundedRpc(
          guestKeyHash(secret, subject), timeoutMs);
        if (hashed === RPC_TIMED_OUT) return UNAVAILABLE;
        const guest_key_hash = hashed;
        const ns = namespace as DurableObjectNamespace;
        const stub = ns.get(ns.idFromName("guest-quota"));
        const raced = await boundedRpc(
          (async () => {
            const response = await stub.fetch(
              "https://guest-quota/reserve", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  guest_key_hash,
                  request_id: requestId,
                  day,
                }),
              });
            return parseDecision(await readBoundedJson(
              response.body, response.headers,
              GUEST_QUOTA_BODY_MAX_BYTES, timeoutMs,
              "guest_quota_body_unavailable",
            ));
          })(),
          timeoutMs,
        );
        return raced === RPC_TIMED_OUT ? UNAVAILABLE : raced;
      } catch {
        return UNAVAILABLE;
      }
    },
  };
}
