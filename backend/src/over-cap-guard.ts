// Over-cap guard (ADR-0009 amendment 2026-12-23). A paid settle with
// cost_source=provider_over_cap means the provider reported a cost
// ABOVE the request's reservation: the pool is charged the full
// reservation, but the excess was real spend outside the pool. That
// is a money incident, not routine, so the guard:
//
// 1. pauses paid models through the existing runtime flags: the KV
//    kill-switch value gets pool_enabled:false AND paid_enabled:false
//    (every paid provider route stops, Free/Guest AND Plus; paused
//    stays false so the $0 promo route and BYOK keep working) plus a
//    paid_pause_reason naming the request id and the overage (ids
//    and money only, never content);
// 2. raises a CRITICAL alert (source "provider", kind
//    provider_over_cap, scope per request) through the alerts module.
//    An unacked critical already blocks the paid gate in routes.ts,
//    across isolates, immediately (KV takes about a minute);
// 3. delivers the alert to ALERT_WEBHOOK_URL when one is configured.
//
// Resume is manual only: an operator writes paid_enabled:true (or
// removes it) and pool_enabled:true, drops the reason, in KV AND
// acks the alert (hal|mikey + reason). Plus resumes on the KV write
// (the alert gate never applied to Plus); Free/Guest also need the
// ack. Nothing here ever un-pauses.
//
// Idempotent per request: an in-isolate memo answers a replay with
// the first verdict; across isolates the alert insert is ON CONFLICT
// DO NOTHING (webhook fires only when newly raised) and the KV write
// is skipped when pool_enabled is already off.
//
// PASS 349 selective hardening (nordicnode0012@gmail.com Space59
// PASS 349 tar 8e13583c, alerts af903ead, repo-native, not
// verbatim): the guard is an alerts client and its dep RPCs are
// bounded — pause writer, alert raise and webhook notify each
// race OVER_CAP_RPC_TIMEOUT_MS (lower-only opTimeoutMs), and the
// KV pause writer bounds its own get/put. Previously a hung dep
// wedged handle() before the latch could set, so routes timing
// the guard out still left paid unlatched in this isolate.
// Timeout is the existing write_failed verdict + latch (notify
// timeout = notified:false, never a latch change); junk bound
// config latches write_failed without calling any dep; late
// landings ignored, late rejections swallowed (a late KV pause
// landing only pauses harder).
//
// Fail closed: if the pause write or the alert write fails (or the
// port is missing), the guard latches paidBlocked() for the life of
// the isolate, so routes.ts refuses paid (every tier) here even before
// any durable record lands. The latch clears only with the isolate;
// the durable records (if either landed) keep paid paused elsewhere.

import { KILL_SWITCH_KV_KEY, isValidPaidPauseReason } from "./kill-switch.ts";
import { parseRuntimeConfig } from "./runtime-config.ts";
import type { Alert, AlertPort } from "./alerts.ts";

export const OVER_CAP_ALERT_KIND = "provider_over_cap";

/** Hard ceiling for one guard dep RPC; config may only lower it. */
export const OVER_CAP_RPC_TIMEOUT_MS = 2_000;
const OVER_CAP_RPC_TIMED_OUT = Symbol("busker.over_cap.rpc_timed_out");

/** Lower-only guard RPC override: 1..OVER_CAP_RPC_TIMEOUT_MS,
 * else over_cap_bad_rpc_timeout. */
export function resolveOverCapRpcTimeoutMs(value: unknown): number {
  if (value === undefined) return OVER_CAP_RPC_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1 ||
    (value as number) > OVER_CAP_RPC_TIMEOUT_MS
  ) {
    throw new Error("over_cap_bad_rpc_timeout");
  }
  return value as number;
}

async function boundedOverCap<T>(
  op: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const tracked = Promise.resolve(op);
  tracked.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raced = await Promise.race([
      tracked,
      new Promise<typeof OVER_CAP_RPC_TIMED_OUT>((resolve) => {
        timer = setTimeout(
          () => resolve(OVER_CAP_RPC_TIMED_OUT),
          timeoutMs,
        );
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    if (raced === OVER_CAP_RPC_TIMED_OUT) {
      throw new Error("over_cap_rpc_timed_out");
    }
    return raced;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
/** Legacy shared provider source: no observer reconciles it any more
 * (alerts.ts header), so an over-cap critical is never auto-resolved,
 * and migration 0011's CHECK already allows it (no new migration). */
export const OVER_CAP_ALERT_SOURCE = "provider" as const;

export interface OverCapEvent {
  /** Server-generated reservation id: the request id. */
  requestId: string;
  reservedUsdMicros: number;
  providerReportedUsdMicros: number;
}

export type PausePaidOutcome = "paused" | "already_paused";

/** Writes the paid pause. Throws when the write cannot be made. */
export interface PaidPauseWriter {
  pausePaid(reason: string): Promise<PausePaidOutcome>;
}

export interface OverCapVerdict {
  /** True when this call handled the request for the first time. */
  first: boolean;
  requestId: string;
  overageUsdMicros: number;
  pause: PausePaidOutcome | "write_failed";
  alert: "raised" | "already_raised" | "write_failed";
  notified: boolean;
  /** Paid is latched closed in this isolate (a write failed). */
  latched: boolean;
}

export interface OverCapGuardPort {
  onProviderOverCap(event: OverCapEvent): Promise<OverCapVerdict>;
  paidBlocked(): boolean;
}

const SCOPE_OK = /^[a-z0-9_-]{1,60}$/;
const REQUEST_ID_OK = /^[A-Za-z0-9._:-]{1,128}$/;

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Alert scope for one request, within the D1 scope CHECK
 * ([a-z0-9_-], 1..64): "req-" + id, or a hash prefix when the id
 * does not fit. */
export async function overCapScope(requestId: string): Promise<string> {
  if (SCOPE_OK.test(requestId)) return `req-${requestId}`;
  return `req-${(await sha256Hex(requestId)).slice(0, 32)}`;
}

export function overCapReason(
  requestId: string,
  overageUsdMicros: number,
  atMs: number,
): string {
  let at = "unknown";
  try {
    at = new Date(atMs).toISOString();
  } catch {
    at = "unknown";
  }
  const reason =
    `provider_over_cap request_id=${requestId} overage_usd_micros=${overageUsdMicros} at=${at}`;
  return isValidPaidPauseReason(reason)
    ? reason
    : `provider_over_cap overage_usd_micros=${overageUsdMicros} at=${at}`;
}

function sane(event: unknown): OverCapEvent | null {
  try {
    if (typeof event !== "object" || event === null) return null;
    const e = event as Record<string, unknown>;
    const requestId = e.requestId;
    const reserved = e.reservedUsdMicros;
    const reported = e.providerReportedUsdMicros;
    if (typeof requestId !== "string" || !REQUEST_ID_OK.test(requestId)) {
      return null;
    }
    if (
      !Number.isSafeInteger(reserved) || (reserved as number) < 0 ||
      !Number.isSafeInteger(reported) ||
      (reported as number) <= (reserved as number)
    ) {
      return null;
    }
    return {
      requestId,
      reservedUsdMicros: reserved as number,
      providerReportedUsdMicros: reported as number,
    };
  } catch {
    return null;
  }
}

export class OverCapGuard implements OverCapGuardPort {
  private readonly handled = new Map<string, Promise<OverCapVerdict>>();
  private latched = false;
  private readonly deps: {
    alerts?: AlertPort | null;
    pause?: PaidPauseWriter | null;
    notify?: ((alert: Alert) => Promise<void>) | null;
    nowMs?: () => number;
    opTimeoutMs?: number;
  };
  /** Resolved RPC bound; null = junk config, latch write_failed. */
  private readonly opTimeoutMs: number | null;

  constructor(deps: {
    alerts?: AlertPort | null;
    pause?: PaidPauseWriter | null;
    notify?: ((alert: Alert) => Promise<void>) | null;
    nowMs?: () => number;
    opTimeoutMs?: number;
  }) {
    this.deps = deps;
    try {
      this.opTimeoutMs = resolveOverCapRpcTimeoutMs(
        (deps as { opTimeoutMs?: unknown } | null)?.opTimeoutMs,
      );
    } catch {
      this.opTimeoutMs = null;
    }
  }

  paidBlocked(): boolean {
    return this.latched;
  }

  onProviderOverCap(event: OverCapEvent): Promise<OverCapVerdict> {
    const e = sane(event);
    if (!e) {
      // An over-cap we cannot even describe is still an incident:
      // latch closed, record nothing (no junk in alerts/KV).
      this.latched = true;
      return Promise.resolve({
        first: false,
        requestId: "",
        overageUsdMicros: 0,
        pause: "write_failed",
        alert: "write_failed",
        notified: false,
        latched: true,
      });
    }
    const prior = this.handled.get(e.requestId);
    if (prior) {
      return prior.then((v) => ({ ...v, first: false }));
    }
    const run = this.handle(e);
    this.handled.set(e.requestId, run);
    // Bounded memo: the durable records carry idempotency beyond it.
    if (this.handled.size > 1024) {
      const oldest = this.handled.keys().next().value;
      if (oldest !== undefined) this.handled.delete(oldest);
    }
    return run;
  }

  private async handle(e: OverCapEvent): Promise<OverCapVerdict> {
    const overage = e.providerReportedUsdMicros - e.reservedUsdMicros;
    if (this.opTimeoutMs === null) {
      // Junk bound config: never call a dep unbounded.
      this.latched = true;
      return {
        first: true,
        requestId: e.requestId,
        overageUsdMicros: overage,
        pause: "write_failed",
        alert: "write_failed",
        notified: false,
        latched: true,
      };
    }
    const opTimeoutMs = this.opTimeoutMs;
    let now = 0;
    try {
      const n = this.deps.nowMs ? this.deps.nowMs() : Date.now();
      now = Number.isSafeInteger(n) && n >= 0 ? n : 0;
    } catch {
      now = 0;
    }

    // 1. Pause paid (KV flag). Missing writer = cannot pause = fail.
    let pause: OverCapVerdict["pause"];
    try {
      const writer = this.deps.pause;
      if (!writer || typeof writer.pausePaid !== "function") {
        throw new Error("no pause writer");
      }
      const out: unknown = await boundedOverCap(
        Promise.resolve(writer.pausePaid(
          overCapReason(e.requestId, overage, now),
        )),
        opTimeoutMs,
      );
      if (out !== "paused" && out !== "already_paused") {
        throw new Error("junk pause outcome");
      }
      pause = out;
    } catch {
      pause = "write_failed";
    }

    // 2. Critical alert (blocks the paid gate until acked).
    const alertRecord: Alert = {
      kind: OVER_CAP_ALERT_KIND,
      severity: "critical",
      source: OVER_CAP_ALERT_SOURCE,
      scope: await overCapScope(e.requestId),
      payload: {
        request_id: e.requestId,
        overage_micro_usd: overage,
        reserved_micro_usd: e.reservedUsdMicros,
        provider_reported_micro_usd: e.providerReportedUsdMicros,
        paid_pause: pause,
      },
    };
    let alert: OverCapVerdict["alert"];
    try {
      const port = this.deps.alerts;
      const raise = port?.raise;
      if (!port || typeof raise !== "function") {
        throw new Error("no alert raise");
      }
      const created: unknown = await boundedOverCap(
        Promise.resolve(raise.call(port, alertRecord)),
        opTimeoutMs,
      );
      if (typeof created !== "boolean") throw new Error("junk raise");
      alert = created ? "raised" : "already_raised";
    } catch {
      alert = "write_failed";
    }

    // 3. Webhook: only for a newly raised alert, or when the durable
    // alert could not be written (the webhook is then the only
    // operator signal). Failure never changes the pause.
    let notified = false;
    if (alert !== "already_raised" && this.deps.notify) {
      try {
        await boundedOverCap(
          Promise.resolve(this.deps.notify(alertRecord)),
          opTimeoutMs,
        );
        notified = true;
      } catch {
        notified = false;
      }
    }

    if (pause === "write_failed" || alert === "write_failed") {
      this.latched = true;
    }
    return {
      first: true,
      requestId: e.requestId,
      overageUsdMicros: overage,
      pause,
      alert,
      notified,
      latched: this.latched,
    };
  }
}

/** KV writer for the paid pause: read the live kill-switch value,
 * set pool_enabled:false AND paid_enabled:false (every paid route,
 * Plus included; `paused` untouched so BYOK and $0 promo keep
 * working) plus paid_pause_reason, and write it back.
 * - key absent (bootstrap): there is no seeded value to add the
 *   pause to, and seeding one would drop the bootstrap vars, so the
 *   write cannot be made -> throws (the guard latches paid closed in
 *   this isolate; the critical alert still blocks Free/Guest);
 * - present but garbled: both parsers already fail closed (paused,
 *   pool and paid off) -> already_paused, operator data untouched;
 * - pool_enabled and paid_enabled both already off -> already_paused
 *   (first reason kept, idempotent across isolates);
 * - only one of them off (e.g. pool turned off by an operator with
 *   Plus still live) -> both written off; an existing reason is kept;
 * - read or write error -> throws (the guard fails closed).
 * The written value is re-validated with the runtime parser before
 * the put, so the guard can never write a value that parses open. */
export function createKvPaidPauseWriter(
  kv: KVNamespace,
  options: { rpcTimeoutMs?: number } = {},
): PaidPauseWriter {
  const timeoutMs = resolveOverCapRpcTimeoutMs(
    (options as { rpcTimeoutMs?: unknown } | null)?.rpcTimeoutMs,
  );
  return {
    async pausePaid(reason: string): Promise<PausePaidOutcome> {
      if (!isValidPaidPauseReason(reason)) throw new Error("bad reason");
      const stored: unknown = await boundedOverCap(
        Promise.resolve(kv.get(KILL_SWITCH_KV_KEY, { type: "json" })),
        timeoutMs,
      );
      if (stored === null) {
        throw new Error("kill-switch not seeded: paid pause cannot be recorded");
      }
      const current = parseRuntimeConfig(stored);
      if (!current.valid) return "already_paused";
      if (!current.poolEnabled && !current.paidEnabled) return "already_paused";
      const prior = (stored as Record<string, unknown>).paid_pause_reason;
      const next = {
        ...(stored as Record<string, unknown>),
        pool_enabled: false,
        paid_enabled: false,
        paid_pause_reason: isValidPaidPauseReason(prior) ? prior : reason,
      };
      const check = parseRuntimeConfig(next);
      if (!check.valid || check.poolEnabled || check.paidEnabled || check.paused) {
        throw new Error("pause value would not parse closed for paid only");
      }
      await boundedOverCap(
        Promise.resolve(kv.put(KILL_SWITCH_KV_KEY, JSON.stringify(next))),
        timeoutMs,
      );
      return "paused";
    },
  };
}
