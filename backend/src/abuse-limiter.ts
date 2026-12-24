// Abuse limiter traffic wiring (plan 9): the layered limiter in
// src/abuse/rate-limit.ts gating paid Free/Guest completions,
// serialised by a singleton Durable Object (the limiter contract
// requires caller serialisation; an isolate-local store would
// let parallel isolates each admit under the same limits).
//
// Fail closed at every seam, mirroring the guest-quota port:
// absent DO binding, absent HMAC secret, unset/invalid HAL-SET
// ABUSE_* limits (params_unset), corrupt DO state, transport
// error, or a junk decision all deny paid traffic. Nothing here
// invents limits: until HAL sets every ABUSE_* var, paid
// Free/Guest is denied abuse_params_unset by design. BYOK,
// promo ($0) and Plus never reach this gate (routes.ts handles
// them first); the sponsor pool is the money being protected.
//
// Identity is metadata-only: the JWT subject is HMAC-hashed
// (separate account/device prefixes) before anything reaches
// the DO, so stored state is hashes/buckets/counters/leases
// only — never a raw user id, IP, prompt, or code. There is no
// device identity in a session yet, so the device layer keys
// on the same subject under its own prefix (it binds exactly
// like the account layer until real device ids exist; it never
// loosens anything). Cohort is probationary for everyone until
// an account-age cohort source exists, spend state is normal
// (kill-switch/pool/alert gates run upstream in routes.ts),
// and the network layer must stay off: there is no coarse
// network-bucket source yet (never an IP), so enabling it
// denies params_unset instead of admitting unbucketed.

import { boundedOp, readBoundedJson } from "./bounded-body.ts";
import {
  createRateLimiter,
  DENY_REASONS,
  InMemoryRateLimitStore,
  rateLimitConfigFromEnv,
  type AdmissionDecision,
  type DenyReason,
} from "./abuse/rate-limit.ts";

export type AbuseAdmission =
  | { allowed: true; leaseId: string }
  | {
      allowed: false;
      reason: DenyReason | "abuse_unavailable";
      retryAfterSeconds: number | null;
    };

/** Port the completions route depends on. Subject is the JWT
 * sub; it is HMAC-hashed before anything is stored or sent. */
export interface AbuseLimiterPort {
  admit(input: {
    subject: string;
    estimatedCostMicros: number;
  }): Promise<AbuseAdmission>;
  /** Settle the lease at the actual settled amount. False =
   * the reservation stays counting (conservative), never a
   * refund on trust. */
  settle(input: {
    leaseId: string;
    actualCostMicros: number;
  }): Promise<boolean>;
}

/** PASS 351: quota RPCs bounded in time and body size.
 * Lower-only override; junk fails closed, never unbounded. */
export const ABUSE_LIMITER_RPC_TIMEOUT_MS = 2_000;
export const ABUSE_LIMITER_BODY_MAX_BYTES = 4_096;
export function resolveAbuseLimiterRpcTimeoutMs(
  value: unknown,
): number | null {
  if (value === undefined) return ABUSE_LIMITER_RPC_TIMEOUT_MS;
  return Number.isSafeInteger(value) && (value as number) >= 1 &&
      (value as number) <= ABUSE_LIMITER_RPC_TIMEOUT_MS
    ? (value as number)
    : null;
}

const UNAVAILABLE: AbuseAdmission = {
  allowed: false,
  reason: "abuse_unavailable",
  retryAfterSeconds: null,
};
const LEASE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function parseAdmission(value: unknown): AbuseAdmission {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return UNAVAILABLE;
  }
  const v = value as Record<string, unknown>;
  if (v.allowed === true) {
    return typeof v.leaseId === "string" && LEASE_ID.test(v.leaseId)
      ? { allowed: true, leaseId: v.leaseId }
      : UNAVAILABLE;
  }
  if (
    v.allowed === false &&
    typeof v.reason === "string" &&
    (DENY_REASONS as readonly string[]).includes(v.reason)
  ) {
    const retry = v.retryAfterSeconds;
    return {
      allowed: false,
      reason: v.reason as DenyReason,
      retryAfterSeconds:
        Number.isSafeInteger(retry) && (retry as number) >= 0
          ? (retry as number)
          : null,
    };
  }
  return UNAVAILABLE;
}

async function identityHash(
  secret: string,
  prefix: string,
  subject: string,
): Promise<string> {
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
    new TextEncoder().encode(`${prefix}:${subject}`),
  );
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Wire the AbuseLimiter DO into completions. Absent binding or
 * absent HMAC secret fails closed (abuse_unavailable), never
 * admits and never falls back to a raw/unhashed identity. Any
 * DO/transport error or malformed decision also fails closed.
 */
export function createAbuseLimiterPort(input: {
  namespace?: DurableObjectNamespace;
  hmacSecret?: string;
  rpcTimeoutMs?: number;
}): AbuseLimiterPort {
  const timeoutMs = resolveAbuseLimiterRpcTimeoutMs(
    (input as { rpcTimeoutMs?: unknown } | null)?.rpcTimeoutMs,
  );
  const stub = () =>
    input.namespace?.get(input.namespace.idFromName("abuse-limiter"));
  return {
    async admit({ subject, estimatedCostMicros }) {
      if (!input.namespace || !input.hmacSecret || !subject ||
          timeoutMs === null) {
        return UNAVAILABLE;
      }
      try {
        return await boundedOp((async () => {
          const [accountId, deviceId] = await Promise.all([
            identityHash(input.hmacSecret as string, "busker-abuse-account-v1", subject),
            identityHash(input.hmacSecret as string, "busker-abuse-device-v1", subject),
          ]);
          const response = await stub()?.fetch("https://abuse-limiter/admit", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ accountId, deviceId, estimatedCostMicros }),
          });
          if (!response) return UNAVAILABLE;
          return parseAdmission(await readBoundedJson(
            response.body, response.headers,
            ABUSE_LIMITER_BODY_MAX_BYTES, timeoutMs,
            "abuse_limiter_body_unavailable",
          ));
        })(), timeoutMs, "abuse_limiter_rpc_timed_out");
      } catch {
        return UNAVAILABLE;
      }
    },
    async settle({ leaseId, actualCostMicros }) {
      if (!input.namespace || !LEASE_ID.test(leaseId ?? "") ||
          timeoutMs === null) return false;
      try {
        return await boundedOp((async () => {
          const response = await stub()?.fetch("https://abuse-limiter/settle", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ leaseId, actualCostMicros }),
          });
          if (!response) return false;
          const body: unknown = await readBoundedJson(
            response.body, response.headers,
            ABUSE_LIMITER_BODY_MAX_BYTES, timeoutMs,
            "abuse_limiter_body_unavailable",
          );
          return (
            typeof body === "object" && body !== null &&
            (body as Record<string, unknown>).ok === true
          );
        })(), timeoutMs, "abuse_limiter_rpc_timed_out");
      } catch {
        return false;
      }
    },
  };
}

interface SavedState {
  buckets: [string, { usedMilli: number; updatedAtMs: number }][];
  counters: [string, { usedMicros: number }][];
  leases: unknown[];
}

/** Durable Object shell: singleton, serialised admit/settle.
 * Binding ABUSE_LIMITER; absent binding must fail closed in
 * the caller (503 abuse_unavailable), never admit. */
export class AbuseLimiter {
  private ctx: DurableObjectState;
  private env: Record<string, string | undefined>;
  private store: InMemoryRateLimitStore | null = null;
  private broken = false;
  // DO fetch handlers interleave at awaits (storage reads), so
  // admit/settle run through an explicit queue: the limiter's
  // read-check-write must be one critical section.
  private queue: Promise<unknown> = Promise.resolve();

  private timeoutMs: number | null;

  constructor(
    ctx: DurableObjectState,
    env: Record<string, string | undefined>,
    options: { rpcTimeoutMs?: number } = {},
  ) {
    this.ctx = ctx;
    this.env = env;
    this.timeoutMs = resolveAbuseLimiterRpcTimeoutMs(
      (options as { rpcTimeoutMs?: unknown } | null)?.rpcTimeoutMs,
    );
  }

  private async load(): Promise<InMemoryRateLimitStore | null> {
    if (this.broken) return null;
    if (this.store) return this.store;
    const store = new InMemoryRateLimitStore();
    let saved: string | undefined;
    try {
      if (this.timeoutMs === null) throw new Error("abuse_bad_rpc_timeout");
      saved = await boundedOp(
        Promise.resolve().then(() =>
          this.ctx.storage.get<string>("abuse-limiter-v1")),
        this.timeoutMs, "abuse_limiter_rpc_timed_out",
      );
    } catch {
      this.broken = true;
      return null;
    }
    if (saved !== undefined) {
      try {
        const parsed = JSON.parse(saved) as SavedState;
        if (
          !parsed || typeof parsed !== "object" ||
          !Array.isArray(parsed.buckets) ||
          !Array.isArray(parsed.counters) ||
          !Array.isArray(parsed.leases)
        ) {
          throw new Error("corrupt saved state");
        }
        for (const [key, value] of parsed.buckets) {
          if (typeof key !== "string") throw new Error("corrupt bucket");
          store.setBucket(key, value);
        }
        for (const [key, value] of parsed.counters) {
          if (typeof key !== "string") throw new Error("corrupt counter");
          store.setCounter(key, value);
        }
        store.setLeases(parsed.leases as never[]);
      } catch {
        // Corrupt state denies (store_unavailable); resetting
        // would clear every counter and fail open.
        this.broken = true;
        return null;
      }
    }
    this.store = store;
    return store;
  }

  private async persist(store: InMemoryRateLimitStore): Promise<boolean> {
    const raw = store as unknown as {
      keys(): string[];
      getBucket(k: string): unknown;
      getCounter(k: string): unknown;
      getLeases(): unknown[];
    };
    const buckets: [string, unknown][] = [];
    const counters: [string, unknown][] = [];
    for (const key of raw.keys()) {
      if (key.startsWith("vel:")) buckets.push([key, raw.getBucket(key)]);
      else counters.push([key, raw.getCounter(key)]);
    }
    try {
      if (this.timeoutMs === null) return false;
      await boundedOp(
        Promise.resolve().then(() => this.ctx.storage.put(
          "abuse-limiter-v1",
          JSON.stringify({ buckets, counters, leases: raw.getLeases() }),
        )),
        this.timeoutMs, "abuse_limiter_rpc_timed_out",
      );
      return true;
    } catch {
      return false;
    }
  }

  async fetch(request: Request): Promise<Response> {
    const run = this.queue.then(() => this.handle(request));
    // A failed critical section must not poison the queue.
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async handle(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (request.method !== "POST" || (path !== "/admit" && path !== "/settle")) {
      return Response.json(
        { allowed: false, reason: "store_unavailable", retryAfterSeconds: null },
        { status: 503 },
      );
    }
    let body: unknown;
    try {
      if (this.timeoutMs === null) throw new Error("abuse_bad_rpc_timeout");
      body = await readBoundedJson(
        request.body, request.headers,
        ABUSE_LIMITER_BODY_MAX_BYTES, this.timeoutMs,
        "abuse_limiter_body_unavailable",
      );
    } catch {
      body = null;
    }
    const fields =
      typeof body === "object" && body !== null && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    const store = await this.load();
    if (!store || !fields) {
      return path === "/admit"
        ? Response.json(
            { allowed: false, reason: "store_unavailable", retryAfterSeconds: null },
            { status: 503 },
          )
        : Response.json({ ok: false }, { status: 503 });
    }
    const nowMs = Date.now();
    store.prune(nowMs);
    const config = rateLimitConfigFromEnv(this.env);
    const limiter = createRateLimiter(config, store);

    if (path === "/settle") {
      const result = limiter.settle(
        fields.leaseId as string,
        fields.actualCostMicros as number,
        nowMs,
      );
      if (result.ok && !(await this.persist(store))) {
        // Settle landed in memory but not durably: report
        // failure so the caller keeps the reservation counting
        // rather than trusting a refund that may not survive.
        return Response.json({ ok: false }, { status: 503 });
      }
      return Response.json({ ok: result.ok }, {
        status: result.ok ? 200 : 409,
      });
    }

    // No coarse network-bucket source exists yet (never an IP):
    // an enabled network layer is params_unset, not unbucketed
    // admission.
    let decision: AdmissionDecision;
    if (config.networkLayerEnabled) {
      decision = {
        allowed: false, reasonCode: "params_unset",
        retryAfterSeconds: null, limit: null, observed: null,
        windowSeconds: null, watch: false, signalCode: null,
        leaseId: null, leaseExpiresAtMs: null,
      };
    } else {
      decision = limiter.admit(
        {
          accountId: fields.accountId as string,
          deviceId: fields.deviceId as string,
          cohort: "probationary",
          estimatedCostMicros: fields.estimatedCostMicros as number,
          spendState: "normal",
          accountSuspended: false,
        },
        nowMs,
      );
    }
    if (decision.allowed && !(await this.persist(store))) {
      // Admitted in memory but not durably: a restart would
      // forget the lease/counters and admit past the limits.
      // Roll the lease back at $0 and deny instead.
      if (decision.leaseId) limiter.settle(decision.leaseId, 0, nowMs);
      return Response.json(
        { allowed: false, reason: "store_unavailable", retryAfterSeconds: null },
        { status: 503 },
      );
    }
    if (decision.allowed) {
      return Response.json({ allowed: true, leaseId: decision.leaseId });
    }
    return Response.json(
      {
        allowed: false,
        reason: decision.reasonCode,
        retryAfterSeconds: decision.retryAfterSeconds,
      },
      {
        status:
          decision.reasonCode === "params_unset" ||
          decision.reasonCode === "store_unavailable" ||
          decision.reasonCode === "invalid_input"
            ? 503
            : 429,
      },
    );
  }
}
