// Abuse rate limits (plan 9, DATA lane): layered, metadata-only,
// fail-closed. Ported selectively from Space busker-landable-files
// abuse-rate-limit (file sha256 917f6a63…) — same contract, compact.
//
// - Metadata only: closed allowlist of opaque IDs, enumerated
//   cohort/spend-state, integer cost. No field can carry code,
//   prompts, paths, repos, emails, or secrets.
// - Limits HAL-SET, NO defaults: unset/invalid => params_unset deny
//   all. Cohort ceilings summing above $10/month cap are invalid.
// - Tightest layer wins; denial consumes nothing.
// - Corrupt/throwing store => store_unavailable, writes roll back;
//   bucket timestamps never move backwards (no clock refill).
// - Network layer off unless enabled; coarse bucket code, never IP.
// - Lease expiry frees slot, reserved cost stays; settle refunds once.
// Caller serialises admit/settle (DO / reservation transaction).
// PASS 318 selective hardening (nordicnode0012@gmail.com Space59
// vs main 4e3d83f, repo-native): prune drops corrupt leases
// instead of bricking the limiter forever, velocity retry-after
// accounts for a future-dated bucket, a tightened-to-zero
// concurrency limit does not promise a 1s retry, and a settle
// actual above the $10/month hard cap is garbled, never written
// into the daily counters.
// PASS 320 selective hardening (Space59 vs main e9f36fd,
// repo-native): prune also drops corrupt buckets/counters (the
// recovery path could not clear them, so admit stayed
// store_unavailable), and admit drops settled/expired leases
// instead of retaining every lease forever (nothing calls
// prune on the admission path, so the lease list — scanned on
// every admit — grew without bound).
// PASS 326 selective hardening (nordicnode0012@gmail.com Space59
// PASS 326 tar c85bf516 vs 29ccfb9, rate-limit dbea6c22 spec cd904e18;
// repo-native port, not verbatim): the lease list scanned on
// every admit/settle is bounded. A store returning an
// unbounded lease array made each check scan/write it whole;
// past the cap admit/settle deny store_unavailable and prune
// (settled/expired/corrupt dropped) is the recovery path.
// PASS 322 selective hardening (nordicnode0012@gmail.com Space59
// vs main d805ca5, repo-native): config is snapshotted at
// construction (a flipping/mutated getter cannot validate one
// limit and admit under another), lease TTL is bounded (an
// unbounded TTL wrote an unsafe-integer expiry that bricked
// every later admit/settle as corrupt), and junk getters in
// config/input/audit rows deny instead of throwing.

export const HARD_CAP_MONTH_MICROS = 10_000_000;
export const COHORTS = ["probationary", "established", "restricted"] as const;
export type Cohort = (typeof COHORTS)[number];
export const SPEND_STATES = ["normal", "watch", "throttled", "degraded", "killed"] as const;
export type SpendState = (typeof SPEND_STATES)[number];
export const DENY_REASONS = [
  "params_unset", "invalid_input", "killed_spend_cap", "account_suspended",
  "store_unavailable", "device_velocity", "account_velocity",
  "network_velocity", "device_concurrency", "account_concurrency",
  "account_daily_cost", "cohort_daily_cost",
] as const;
export type DenyReason = (typeof DENY_REASONS)[number];
export const SIGNAL_CODES = [
  "velocity", "token_burn", "concurrency", "abort_rate", "retry_replay",
  "ad_ratio", "impression_velocity", "device_churn", "cohort_cap",
  "network_velocity",
] as const;
export type SignalCode = (typeof SIGNAL_CODES)[number];
export const MAX_CLOCK_MS = 253_402_300_799_999;
// Validation ceilings (not defaults): values above these are
// garbled, and unbounded limits would overflow the velocity /
// lease arithmetic instead of bounding anything.
export const MAX_REQUESTS_PER_MINUTE = 1_000_000;
export const MAX_CONCURRENCY = 100_000;
export const MAX_LEASE_TTL_MS = 86_400_000;
export const MAX_ACCOUNT_DAILY_MICROS = 1_000_000_000;

export interface RateLimitConfig {
  deviceRequestsPerMinute: number | null;
  accountRequestsPerMinute: number | null;
  networkLayerEnabled: boolean | null;
  networkRequestsPerMinute: number | null;
  deviceConcurrency: number | null;
  accountConcurrency: number | null;
  accountDailyCostMicros: number | null;
  cohortDailyCostMicros: Record<Cohort, number | null>;
  tightenBpsThrottled: number | null;
  tightenBpsDegraded: number | null;
  watchBps: number | null;
  leaseTtlMs: number | null;
}
export interface AdmissionInput {
  accountId: string; deviceId: string; cohort: Cohort;
  estimatedCostMicros: number; spendState: SpendState;
  accountSuspended: boolean; networkBucket?: string | null;
}
export interface AdmissionDecision {
  allowed: boolean; reasonCode: DenyReason | null;
  retryAfterSeconds: number | null; limit: number | null;
  observed: number | null; windowSeconds: number | null;
  watch: boolean; signalCode: SignalCode | null;
  leaseId: string | null; leaseExpiresAtMs: number | null;
}
export interface Lease {
  leaseId: string; accountId: string; deviceId: string; cohort: Cohort;
  day: string; reservedMicros: number; expiresAtMs: number; settled: boolean;
}
export interface BucketState { usedMilli: number; updatedAtMs: number }
export interface CounterState { usedMicros: number }
export interface RateLimitStore {
  getBucket(key: string): BucketState | undefined;
  setBucket(key: string, value: BucketState): void;
  getCounter(key: string): CounterState | undefined;
  setCounter(key: string, value: CounterState): void;
  getLeases(): Lease[]; setLeases(leases: Lease[]): void;
  deleteBucket?(key: string): void; deleteCounter?(key: string): void;
}

export class InMemoryRateLimitStore implements RateLimitStore {
  #buckets = new Map<string, BucketState>();
  #counters = new Map<string, CounterState>();
  #leases: Lease[] = [];
  getBucket(key: string): BucketState | undefined {
    const v = this.#buckets.get(key); return v ? { ...v } : undefined;
  }
  setBucket(key: string, value: BucketState): void { this.#buckets.set(key, { ...value }); }
  getCounter(key: string): CounterState | undefined {
    const v = this.#counters.get(key); return v ? { ...v } : undefined;
  }
  setCounter(key: string, value: CounterState): void { this.#counters.set(key, { ...value }); }
  deleteBucket(key: string): void { this.#buckets.delete(key); }
  deleteCounter(key: string): void { this.#counters.delete(key); }
  getLeases(): Lease[] { return this.#leases.map((l) => ({ ...l })); }
  setLeases(leases: Lease[]): void { this.#leases = leases.map((l) => ({ ...l })); }
  keys(): string[] { return [...this.#buckets.keys(), ...this.#counters.keys()].sort(); }
  prune(nowMs: number): void {
    if (!validClock(nowMs)) return;
    const today = utcDay(nowMs);
    // Corrupt buckets/counters are dropped too (PASS 320):
    // keeping one made every later admit/settle fail
    // store_unavailable, with prune unable to clear it — the
    // same bricking PASS 318 fixed for leases.
    for (const [k, v] of this.#buckets) {
      if (!validBucket(v) || nowMs - v.updatedAtMs >= 60_000) this.#buckets.delete(k);
    }
    for (const [k, v] of this.#counters) {
      if (!validCounter(v) || !k.endsWith(`:${today}`)) this.#counters.delete(k);
    }
    // Corrupt leases are dropped: keeping one made every later
    // admit/settle fail store_unavailable forever, with prune
    // (the recovery path) unable to clear it.
    this.#leases = this.#leases.filter((l) => validLease(l) && !l.settled && l.expiresAtMs > nowMs);
  }
}

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const LEASE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const INPUT_KEYS = new Set(["accountId", "deviceId", "cohort", "estimatedCostMicros", "spendState", "accountSuspended", "networkBucket"]);
const validClock = (v: unknown): v is number => isInt(v) && v >= 0 && v <= MAX_CLOCK_MS;
export function utcDay(nowMs: number): string { return new Date(nowMs).toISOString().slice(0, 10); }
function validDay(day: unknown): day is string {
  if (typeof day !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day); if (!m) return false;
  const d = new Date(Date.UTC(2000, Number(m[2]) - 1, Number(m[3])));
  d.setUTCFullYear(Number(m[1]));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}
function validBucket(v: unknown): v is BucketState {
  const b = v as BucketState;
  return !!v && typeof v === "object" && !Array.isArray(v) && isInt(b.usedMilli) && b.usedMilli >= 0 && isInt(b.updatedAtMs) && b.updatedAtMs >= 0;
}
function validCounter(v: unknown): v is CounterState {
  const c = v as CounterState;
  return !!v && typeof v === "object" && !Array.isArray(v) && isInt(c.usedMicros) && c.usedMicros >= 0;
}
function validLease(v: unknown): v is Lease {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const l = v as Lease;
  return typeof l.leaseId === "string" && LEASE_ID_RE.test(l.leaseId)
    && typeof l.accountId === "string" && ID_RE.test(l.accountId)
    && typeof l.deviceId === "string" && ID_RE.test(l.deviceId)
    && (COHORTS as readonly string[]).includes(l.cohort) && validDay(l.day)
    && isInt(l.reservedMicros) && l.reservedMicros > 0
    && isInt(l.expiresAtMs) && l.expiresAtMs >= 0 && typeof l.settled === "boolean";
}
/** Leases scanned per check at most; past this, fail closed. */
export const MAX_LEASES_SCANNED = 100_000;

function validLeases(v: unknown): v is Lease[] {
  return Array.isArray(v) && v.length <= MAX_LEASES_SCANNED
    && v.every(validLease) && new Set(v.map((l) => l.leaseId)).size === v.length;
}

/** A completion lease is a concurrency slot, not a reservation
 * for geological time: cap TTL at 24h (session TTL cap agrees).
 * Unbounded, now+ttl overflowed safe integers and the written
 * lease read back as corrupt, bricking admit/settle. */
export const LEASE_TTL_CAP_MS = 86_400_000;

export function rateLimitConfigValid(c: RateLimitConfig): boolean {
  try {
    return rateLimitConfigValidInner(c);
  } catch {
    return false;
  }
}

function rateLimitConfigValidInner(c: RateLimitConfig): boolean {
  if (!c || typeof c !== "object") return false;
  const pos = (v: unknown, max = Number.MAX_SAFE_INTEGER) =>
    isInt(v) && v > 0 && v <= max;
  const nonNeg = (v: unknown, max = Number.MAX_SAFE_INTEGER) =>
    isInt(v) && v >= 0 && v <= max;
  if (!pos(c.deviceRequestsPerMinute, MAX_REQUESTS_PER_MINUTE) || !pos(c.accountRequestsPerMinute, MAX_REQUESTS_PER_MINUTE)) return false;
  if (typeof c.networkLayerEnabled !== "boolean") return false;
  if (c.networkLayerEnabled && !pos(c.networkRequestsPerMinute, MAX_REQUESTS_PER_MINUTE)) return false;
  if (!c.networkLayerEnabled && c.networkRequestsPerMinute !== null && !pos(c.networkRequestsPerMinute, MAX_REQUESTS_PER_MINUTE)) return false;
  if (!pos(c.deviceConcurrency, MAX_CONCURRENCY) || !pos(c.accountConcurrency, MAX_CONCURRENCY)) return false;
  if (!nonNeg(c.accountDailyCostMicros, MAX_ACCOUNT_DAILY_MICROS)) return false;
  if (!c.cohortDailyCostMicros || typeof c.cohortDailyCostMicros !== "object") return false;
  let sum = 0;
  for (const cohort of COHORTS) {
    const v = c.cohortDailyCostMicros[cohort];
    if (!nonNeg(v, HARD_CAP_MONTH_MICROS)) return false; sum += v as number;
  }
  if (sum > HARD_CAP_MONTH_MICROS) return false;
  const bps = (v: unknown) => isInt(v) && v > 0 && v <= 10_000;
  if (!bps(c.tightenBpsThrottled) || !bps(c.tightenBpsDegraded) || !bps(c.watchBps)) return false;
  if ((c.tightenBpsDegraded as number) > (c.tightenBpsThrottled as number)) return false;
  return pos(c.leaseTtlMs) && (c.leaseTtlMs as number) <= LEASE_TTL_CAP_MS;
}

export const ABUSE_PARAM_NAMES = [
  "ABUSE_DEVICE_REQ_PER_MIN", "ABUSE_ACCOUNT_REQ_PER_MIN",
  "ABUSE_NETWORK_LAYER_ENABLED", "ABUSE_NETWORK_REQ_PER_MIN",
  "ABUSE_DEVICE_CONCURRENCY", "ABUSE_ACCOUNT_CONCURRENCY",
  "ABUSE_ACCOUNT_DAILY_COST_MICROS",
  "ABUSE_COHORT_PROBATIONARY_DAILY_MICROS",
  "ABUSE_COHORT_ESTABLISHED_DAILY_MICROS",
  "ABUSE_COHORT_RESTRICTED_DAILY_MICROS",
  "ABUSE_TIGHTEN_BPS_THROTTLED", "ABUSE_TIGHTEN_BPS_DEGRADED",
  "ABUSE_WATCH_BPS", "ABUSE_LEASE_TTL_MS",
] as const;
export type AbuseParamName = (typeof ABUSE_PARAM_NAMES)[number];
const PARAM_RANGES: Partial<Record<AbuseParamName, [number, number]>> = {
  ABUSE_DEVICE_REQ_PER_MIN: [1, MAX_REQUESTS_PER_MINUTE],
  ABUSE_ACCOUNT_REQ_PER_MIN: [1, MAX_REQUESTS_PER_MINUTE],
  ABUSE_NETWORK_REQ_PER_MIN: [1, MAX_REQUESTS_PER_MINUTE],
  ABUSE_DEVICE_CONCURRENCY: [1, MAX_CONCURRENCY],
  ABUSE_ACCOUNT_CONCURRENCY: [1, MAX_CONCURRENCY],
  ABUSE_ACCOUNT_DAILY_COST_MICROS: [0, MAX_ACCOUNT_DAILY_MICROS],
  ABUSE_COHORT_PROBATIONARY_DAILY_MICROS: [0, HARD_CAP_MONTH_MICROS],
  ABUSE_COHORT_ESTABLISHED_DAILY_MICROS: [0, HARD_CAP_MONTH_MICROS],
  ABUSE_COHORT_RESTRICTED_DAILY_MICROS: [0, HARD_CAP_MONTH_MICROS],
  ABUSE_TIGHTEN_BPS_THROTTLED: [1, 10_000],
  ABUSE_TIGHTEN_BPS_DEGRADED: [1, 10_000],
  ABUSE_WATCH_BPS: [1, 10_000],
  ABUSE_LEASE_TTL_MS: [1, MAX_LEASE_TTL_MS],
};
function readParam(env: Record<string, unknown>, key: AbuseParamName): unknown {
  try { return env[key]; } catch { return Symbol("unreadable"); }
}
function parseParamInt(raw: unknown): number | null {
  // Canonical decimal only: no trim/sign/decimal/leading zeros,
  // so a garbled value can never parse as a looser limit.
  if (typeof raw !== "string" || !/^(0|[1-9]\d*)$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

/** HAL-SET env limits; missing/invalid => null => params_unset. No defaults. */
export function rateLimitConfigFromEnv(env: Record<string, unknown>): RateLimitConfig {
  const num = (key: AbuseParamName): number | null =>
    parseParamInt(readParam(env, key));
  const networkRaw = readParam(env, "ABUSE_NETWORK_LAYER_ENABLED");
  return {
    deviceRequestsPerMinute: num("ABUSE_DEVICE_REQ_PER_MIN"),
    accountRequestsPerMinute: num("ABUSE_ACCOUNT_REQ_PER_MIN"),
    // Exact boolean only: a garbled value is invalid (null =>
    // params_unset), never a silently disabled network layer.
    networkLayerEnabled:
      networkRaw === "true" ? true : networkRaw === "false" ? false : null,
    networkRequestsPerMinute: num("ABUSE_NETWORK_REQ_PER_MIN"),
    deviceConcurrency: num("ABUSE_DEVICE_CONCURRENCY"),
    accountConcurrency: num("ABUSE_ACCOUNT_CONCURRENCY"),
    accountDailyCostMicros: num("ABUSE_ACCOUNT_DAILY_COST_MICROS"),
    cohortDailyCostMicros: {
      probationary: num("ABUSE_COHORT_PROBATIONARY_DAILY_MICROS"),
      established: num("ABUSE_COHORT_ESTABLISHED_DAILY_MICROS"),
      restricted: num("ABUSE_COHORT_RESTRICTED_DAILY_MICROS"),
    },
    tightenBpsThrottled: num("ABUSE_TIGHTEN_BPS_THROTTLED"),
    tightenBpsDegraded: num("ABUSE_TIGHTEN_BPS_DEGRADED"),
    watchBps: num("ABUSE_WATCH_BPS"),
    leaseTtlMs: num("ABUSE_LEASE_TTL_MS"),
  };
}

export interface AbuseParamsStatus {
  configured: boolean;
  valid: boolean;
  params_unset: boolean;
  network_layer_enabled: boolean | null;
  missing: AbuseParamName[];
  invalid: { name: AbuseParamName; reason: string }[];
  cross_field_invalid: string[];
  defaults_invented: false;
  admission_when_invalid: "deny_params_unset";
}
/** Operator status for the HAL-SET params: names + reasons only,
 *  values never echoed, no defaults invented. Anything missing
 *  or garbled reports params_unset, matching admission. */
export function abuseParamsStatus(env: Record<string, unknown>): AbuseParamsStatus {
  const missing: AbuseParamName[] = [];
  const invalid: { name: AbuseParamName; reason: string }[] = [];
  const values = new Map<AbuseParamName, number>();
  const networkRaw = readParam(env, "ABUSE_NETWORK_LAYER_ENABLED");
  const networkEnabled =
    networkRaw === "true" ? true : networkRaw === "false" ? false : null;
  for (const name of ABUSE_PARAM_NAMES) {
    const raw = readParam(env, name);
    if (name === "ABUSE_NETWORK_LAYER_ENABLED") {
      if (raw === undefined) missing.push(name);
      else if (networkEnabled === null)
        invalid.push({ name, reason: "not_boolean" });
      continue;
    }
    if (raw === undefined) {
      // Network rate is required unless the layer is explicitly
      // off; an unknown layer state cannot waive it.
      if (name !== "ABUSE_NETWORK_REQ_PER_MIN" || networkEnabled !== false)
        missing.push(name);
      continue;
    }
    if (typeof raw !== "string") {
      invalid.push({ name, reason: "not_a_string" }); continue;
    }
    const n = parseParamInt(raw);
    if (n === null) {
      invalid.push({ name, reason: "not_canonical_integer" }); continue;
    }
    const [lo, hi] = PARAM_RANGES[name]!;
    if (n < lo || n > hi) {
      invalid.push({ name, reason: "out_of_range" }); continue;
    }
    values.set(name, n);
  }
  const cross: string[] = [];
  const cohort = [
    values.get("ABUSE_COHORT_PROBATIONARY_DAILY_MICROS"),
    values.get("ABUSE_COHORT_ESTABLISHED_DAILY_MICROS"),
    values.get("ABUSE_COHORT_RESTRICTED_DAILY_MICROS"),
  ];
  if (cohort.every((v) => v !== undefined) &&
      cohort.reduce((a, b) => a! + b!, 0) > HARD_CAP_MONTH_MICROS)
    cross.push("cohort_daily_sum_above_hard_cap");
  const throttled = values.get("ABUSE_TIGHTEN_BPS_THROTTLED");
  const degraded = values.get("ABUSE_TIGHTEN_BPS_DEGRADED");
  if (throttled !== undefined && degraded !== undefined && degraded > throttled)
    cross.push("tighten_bps_degraded_above_throttled");
  const valid = missing.length === 0 && invalid.length === 0 && cross.length === 0;
  return {
    configured: valid, valid, params_unset: !valid,
    network_layer_enabled: networkEnabled,
    missing, invalid, cross_field_invalid: cross,
    defaults_invented: false,
    admission_when_invalid: "deny_params_unset",
  };
}

function inputValid(input: AdmissionInput, networkEnabled: boolean): boolean {
  try {
    return inputValidInner(input, networkEnabled);
  } catch {
    return false;
  }
}

function inputValidInner(input: AdmissionInput, networkEnabled: boolean): boolean {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  for (const k of Object.keys(input)) if (!INPUT_KEYS.has(k)) return false;
  if (typeof input.accountId !== "string" || !ID_RE.test(input.accountId)) return false;
  if (typeof input.deviceId !== "string" || !ID_RE.test(input.deviceId)) return false;
  if (!(COHORTS as readonly string[]).includes(input.cohort)) return false;
  if (!isInt(input.estimatedCostMicros) || input.estimatedCostMicros <= 0) return false;
  if (!(SPEND_STATES as readonly string[]).includes(input.spendState)) return false;
  if (typeof input.accountSuspended !== "boolean") return false;
  if (networkEnabled) {
    if (typeof input.networkBucket !== "string" || !ID_RE.test(input.networkBucket)) return false;
  } else if (input.networkBucket !== undefined && input.networkBucket !== null && typeof input.networkBucket !== "string") return false;
  return true;
}
function deny(reasonCode: DenyReason, retryAfterSeconds: number | null = null,
  limit: number | null = null, observed: number | null = null,
  windowSeconds: number | null = null, signalCode: SignalCode | null = null): AdmissionDecision {
  return { allowed: false, reasonCode, retryAfterSeconds, limit, observed, windowSeconds, watch: false, signalCode, leaseId: null, leaseExpiresAtMs: null };
}
interface LayerCheck {
  reason: DenyReason; signal: SignalCode; limit: number; observed: number;
  windowSeconds: number; retryAfterSeconds: number; usageBpsAfter: number;
  denied: boolean; write: { apply: () => void; rollback: () => void } | null;
}
export interface RateLimiter {
  admit(input: AdmissionInput, nowMs: number): AdmissionDecision;
  settle(leaseId: string, actualCostMicros: number, nowMs: number): {
    ok: boolean;
    reasonCode: "settled" | "unknown_lease" | "already_settled" | "invalid_input" | "store_unavailable";
    refundedMicros: number; extraMicros: number;
  };
}

export function createRateLimiter(configInput: RateLimitConfig, store: RateLimitStore,
  idGen: () => string = () => crypto.randomUUID()): RateLimiter {
  // Snapshot once, then validate the snapshot: a flipping getter
  // or later mutation of the caller's object must not validate
  // one set of limits and admit under another.
  let config: RateLimitConfig;
  try {
    config = {
      ...configInput,
      cohortDailyCostMicros: { ...configInput?.cohortDailyCostMicros },
    };
  } catch {
    config = configInput;
  }
  const valid = rateLimitConfigValid(config);
  function admit(inputRaw: AdmissionInput, nowMs: number): AdmissionDecision {
    if (!valid) return deny("params_unset");
    // Same snapshot rule for the admission input: validate and
    // admit the exact same account/cost/cohort values.
    let input: AdmissionInput;
    try {
      if (!inputRaw || typeof inputRaw !== "object" || Array.isArray(inputRaw)) {
        return deny("invalid_input");
      }
      for (const k of Object.keys(inputRaw)) {
        if (!INPUT_KEYS.has(k)) return deny("invalid_input");
      }
      input = { ...inputRaw };
    } catch {
      return deny("invalid_input");
    }
    if (!validClock(nowMs) || !inputValid(input, config.networkLayerEnabled === true)) return deny("invalid_input");
    if (input.spendState === "killed") return deny("killed_spend_cap");
    if (input.accountSuspended) return deny("account_suspended");
    try { return admitChecked(input, nowMs); } catch { return deny("store_unavailable"); }
  }
  function admitChecked(input: AdmissionInput, nowMs: number): AdmissionDecision {
    const tightenBps = input.spendState === "throttled" ? (config.tightenBpsThrottled as number)
      : input.spendState === "degraded" ? (config.tightenBpsDegraded as number) : 10_000;
    const eff = (limit: number) => Math.floor((limit * tightenBps) / 10_000);
    const day = utcDay(nowMs);
    const checks: LayerCheck[] = [];
    const velocity = (key: string, rawLimit: number, reason: DenyReason, signal: SignalCode): LayerCheck => {
      const limit = eff(rawLimit); const capacityMilli = limit * 1000;
      const prev = store.getBucket(key);
      if (prev !== undefined && !validBucket(prev)) throw new Error("corrupt bucket");
      let usedMilli = 0;
      if (prev) {
        const elapsed = Math.max(0, nowMs - prev.updatedAtMs);
        usedMilli = Math.max(0, prev.usedMilli - Math.floor((elapsed * limit * 1000) / 60_000));
      }
      const excessMilli = usedMilli + 1000 - capacityMilli;
      const updatedAtMs = Math.max(nowMs, prev?.updatedAtMs ?? 0);
      return {
        reason, signal, limit, observed: Math.floor(usedMilli / 1000), windowSeconds: 60,
        // A future-dated bucket (clock skew in the store) does
        // not refill until its timestamp: retry-after must
        // include that freeze, not promise 60s into an hour.
        retryAfterSeconds: Math.max(1, Math.ceil(
          (Math.max(0, (prev?.updatedAtMs ?? nowMs) - nowMs) +
            (limit === 0 ? 60_000 : (excessMilli * 60_000) / (limit * 1000))) / 1000)),
        usageBpsAfter: limit === 0 ? 10_000 : Math.floor(((usedMilli + 1000) * 10_000) / capacityMilli),
        denied: excessMilli > 0,
        write: {
          apply: () => store.setBucket(key, { usedMilli: usedMilli + 1000, updatedAtMs }),
          rollback: () => {
            if (prev) store.setBucket(key, { ...prev });
            else if (store.deleteBucket) store.deleteBucket(key);
            else store.setBucket(key, { usedMilli: 0, updatedAtMs });
          },
        },
      };
    };
    checks.push(velocity(`vel:device:${input.deviceId}`, config.deviceRequestsPerMinute as number, "device_velocity", "velocity"));
    checks.push(velocity(`vel:account:${input.accountId}`, config.accountRequestsPerMinute as number, "account_velocity", "velocity"));
    if (config.networkLayerEnabled) {
      checks.push(velocity(`vel:network:${input.networkBucket as string}`, config.networkRequestsPerMinute as number, "network_velocity", "network_velocity"));
    }
    const allLeases = store.getLeases();
    if (!validLeases(allLeases)) throw new Error("corrupt leases");
    const leases = allLeases.filter((l) => !l.settled && l.expiresAtMs > nowMs);
    const concurrency = (count: number, rawLimit: number, reason: DenyReason): LayerCheck => {
      const limit = eff(rawLimit);
      const soonest = leases.filter((l) => reason === "device_concurrency" ? l.deviceId === input.deviceId : l.accountId === input.accountId)
        .reduce((min, l) => Math.min(min, l.expiresAtMs), Infinity);
      return {
        reason, signal: "concurrency", limit, observed: count, windowSeconds: 0,
        retryAfterSeconds: limit === 0 ? 60
          : soonest === Infinity ? 1 : Math.max(1, Math.ceil((soonest - nowMs) / 1000)),
        usageBpsAfter: limit === 0 ? 10_000 : Math.floor(((count + 1) * 10_000) / limit),
        denied: count >= limit, write: null,
      };
    };
    checks.push(concurrency(leases.filter((l) => l.deviceId === input.deviceId).length, config.deviceConcurrency as number, "device_concurrency"));
    checks.push(concurrency(leases.filter((l) => l.accountId === input.accountId).length, config.accountConcurrency as number, "account_concurrency"));
    const secondsToMidnight = Math.max(1, Math.ceil((nowMs - (nowMs % 86_400_000) + 86_400_000 - nowMs) / 1000));
    const dailyCost = (key: string, rawLimit: number, reason: DenyReason, signal: SignalCode): LayerCheck => {
      const limit = eff(rawLimit);
      const prev = store.getCounter(key);
      if (prev !== undefined && !validCounter(prev)) throw new Error("corrupt counter");
      const used = prev?.usedMicros ?? 0;
      return {
        reason, signal, limit, observed: used, windowSeconds: 86_400,
        retryAfterSeconds: secondsToMidnight,
        usageBpsAfter: limit === 0 ? 10_000 : Math.floor(((used + input.estimatedCostMicros) * 10_000) / limit),
        denied: used + input.estimatedCostMicros > limit,
        write: {
          apply: () => store.setCounter(key, { usedMicros: used + input.estimatedCostMicros }),
          rollback: () => {
            if (prev) store.setCounter(key, { ...prev });
            else if (store.deleteCounter) store.deleteCounter(key);
            else store.setCounter(key, { usedMicros: 0 });
          },
        },
      };
    };
    checks.push(dailyCost(`cost:account:${input.accountId}:${day}`, config.accountDailyCostMicros as number, "account_daily_cost", "token_burn"));
    checks.push(dailyCost(`cost:cohort:${input.cohort}:${day}`, config.cohortDailyCostMicros[input.cohort] as number, "cohort_daily_cost", "cohort_cap"));
    for (const check of checks) {
      if (check.denied) return deny(check.reason, check.retryAfterSeconds, check.limit, check.observed, check.windowSeconds, check.signal);
    }
    const leaseId = idGen();
    if (typeof leaseId !== "string" || !LEASE_ID_RE.test(leaseId) || leases.some((l) => l.leaseId === leaseId)) throw new Error("lease id collision");
    const lease: Lease = {
      leaseId, accountId: input.accountId, deviceId: input.deviceId, cohort: input.cohort,
      day, reservedMicros: input.estimatedCostMicros,
      expiresAtMs: nowMs + (config.leaseTtlMs as number), settled: false,
    };
    const writes = [...checks.flatMap((c) => (c.write ? [c.write] : [])), {
      // Settled/expired leases are dropped on admit (PASS 320):
      // retaining them grew the list without bound (nothing on
      // the admission path calls prune) and every admit scans
      // it. Reserved cost of an expired lease stays in the
      // daily counters, as documented; a later settle of a
      // dropped lease is unknown_lease, same as after prune.
      apply: () => store.setLeases([...leases, lease]),
      rollback: () => store.setLeases(allLeases.map((l) => ({ ...l }))),
    }];
    const applied: typeof writes = [];
    try {
      for (const w of writes) { w.apply(); applied.push(w); }
    } catch (err) {
      for (const w of applied.reverse()) { try { w.rollback(); } catch { /* stay denied */ } }
      throw err;
    }
    const watchCheck = checks.reduce((a, b) => (b.usageBpsAfter > a.usageBpsAfter ? b : a));
    const watch = watchCheck.usageBpsAfter >= (config.watchBps as number);
    return {
      allowed: true, reasonCode: null, retryAfterSeconds: null,
      limit: watch ? watchCheck.limit : null, observed: watch ? watchCheck.observed : null,
      windowSeconds: watch ? watchCheck.windowSeconds : null, watch,
      signalCode: watch ? watchCheck.signal : null,
      leaseId: lease.leaseId, leaseExpiresAtMs: lease.expiresAtMs,
    };
  }
  function settle(leaseId: string, actualCostMicros: number, nowMs: number) {
    const fail = (reasonCode: "unknown_lease" | "already_settled" | "invalid_input" | "store_unavailable") =>
      ({ ok: false, reasonCode, refundedMicros: 0, extraMicros: 0 });
    // An actual above the $10/month hard cap is garbled (the
    // estimate it settles was bounded by a cohort ceiling under
    // that cap): refuse and leave the lease unsettled with its
    // reservation counting, never poison the daily counters
    // with an absurd figure no later admit can reason about.
    if (!valid || typeof leaseId !== "string" || !isInt(actualCostMicros) || actualCostMicros < 0 || actualCostMicros > HARD_CAP_MONTH_MICROS || !validClock(nowMs)) return fail("invalid_input");
    try {
      const leases = store.getLeases();
      if (!validLeases(leases)) return fail("store_unavailable");
      const idx = leases.findIndex((l) => l.leaseId === leaseId);
      if (idx < 0) return fail("unknown_lease");
      const lease = leases[idx] as Lease;
      if (lease.settled) return fail("already_settled");
      const delta = actualCostMicros - lease.reservedMicros;
      const keys = [`cost:account:${lease.accountId}:${lease.day}`, `cost:cohort:${lease.cohort}:${lease.day}`];
      const prevs = keys.map((key) => {
        const prev = store.getCounter(key);
        if (prev !== undefined && !validCounter(prev)) throw new Error("corrupt counter");
        return prev;
      });
      if (prevs.some((prev) => (prev?.usedMicros ?? 0) + delta > Number.MAX_SAFE_INTEGER)) {
        return fail("store_unavailable");
      }
      const writes = [...keys.map((key, i) => ({
        apply: () => store.setCounter(key, { usedMicros: Math.max(0, (prevs[i]?.usedMicros ?? 0) + delta) }),
        rollback: () => {
          const prev = prevs[i];
          if (prev) store.setCounter(key, { ...prev });
          else if (store.deleteCounter) store.deleteCounter(key);
          else store.setCounter(key, { usedMicros: 0 });
        },
      })), {
        apply: () => store.setLeases(leases.map((l, i) => (i === idx ? { ...l, settled: true } : l))),
        rollback: () => store.setLeases(leases.map((l) => ({ ...l }))),
      }];
      const applied: typeof writes = [];
      try {
        for (const w of writes) { w.apply(); applied.push(w); }
      } catch (err) {
        for (const w of applied.reverse()) { try { w.rollback(); } catch { /* stay failed */ } }
        throw err;
      }
      return { ok: true, reasonCode: "settled" as const, refundedMicros: Math.max(0, -delta), extraMicros: Math.max(0, delta) };
    } catch { return fail("store_unavailable"); }
  }
  return { admit, settle };
}

/** Audit row for abuse_actions (migration 0006): codes+numbers only. */
export function abuseActionForDecision(
  decision: AdmissionDecision,
  input: Pick<AdmissionInput, "accountId" | "deviceId">,
  nowMs: number,
): ReturnType<typeof abuseActionForDecisionInner> {
  try {
    return abuseActionForDecisionInner(decision, input, nowMs);
  } catch {
    return null;
  }
}

function abuseActionForDecisionInner(
  decision: AdmissionDecision,
  input: Pick<AdmissionInput, "accountId" | "deviceId">,
  nowMs: number,
): {
  createdAt: string; accountId: string; deviceId: string; signalCode: SignalCode;
  actionCode: "watch" | "throttle"; observedValue: number; thresholdValue: number;
  windowSeconds: number; expiresAt: string; actor: "system";
} | null {
  if (!decision || typeof decision !== "object" || !validClock(nowMs)) return null;
  if (!input || typeof input.accountId !== "string" || !ID_RE.test(input.accountId)
    || typeof input.deviceId !== "string" || !ID_RE.test(input.deviceId)) return null;
  if (!decision.signalCode || !(SIGNAL_CODES as readonly string[]).includes(decision.signalCode)) return null;
  if (decision.allowed && !decision.watch) return null;
  if (!decision.allowed && (decision.limit === null || decision.observed === null)) return null;
  const windowSeconds = decision.windowSeconds ?? 60;
  const observedValue = decision.observed ?? 0;
  const thresholdValue = decision.limit ?? 0;
  if (!isInt(windowSeconds) || windowSeconds < 0 || !isInt(observedValue) || observedValue < 0
    || !isInt(thresholdValue) || thresholdValue < 0) return null;
  if (decision.retryAfterSeconds !== null && (!isInt(decision.retryAfterSeconds) || decision.retryAfterSeconds < 0)) return null;
  const expiresMs = nowMs + (decision.retryAfterSeconds ?? Math.max(windowSeconds, 60)) * 1000;
  if (!isInt(expiresMs) || expiresMs > MAX_CLOCK_MS) return null;
  return {
    createdAt: new Date(nowMs).toISOString(), accountId: input.accountId, deviceId: input.deviceId,
    signalCode: decision.signalCode, actionCode: decision.allowed ? "watch" : "throttle",
    observedValue, thresholdValue, windowSeconds,
    expiresAt: new Date(expiresMs).toISOString(), actor: "system",
  };
}
