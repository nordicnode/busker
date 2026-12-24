import type { NightlyDb } from "./nightly.ts";

// Validated analytics queue ingestion (plan 7.4). Aggregate counters
// only: a message may carry an allowlisted event name, tier, day,
// count, and coarse route/model tags. Anything else — prompts, code,
// paths, repo names, free text, oversized bodies — is ack-dropped,
// never stored and never retried (poison messages must not loop).
// Valid counters upsert into analytics_counters (migration 0004);
// a database failure retries that message instead of acking it.
//
// PASS 335 selective hardening (nordicnode0012@gmail.com Space59
// PASS 335 tar 6fee4fad vs a8c52b9, telemetry ca7484f4 D1 bounded,
// repo-native; the completions heartbeat-bound half 087f2f2a is
// already landed via PR #197 PASS 331, so not duplicated here):
// each counter upsert races ANALYTICS_DB_TIMEOUT_MS (lower-only
// override). A hung D1 previously wedged the queue consumer with
// the message neither acked nor retried and every later message
// in the batch stuck behind it; now a timeout retries that
// message (the existing database-failure contract), the batch
// moves on, a late landing is ignored and a late rejection is
// swallowed, never unhandled.

export const ANALYTICS_EVENTS = new Set([
  "session_start",
  "request_complete",
  "ad_impression",
  "ad_click",
  "signup",
  "godot_task",
]);

const TIERS = new Set(["guest", "free", "plus", "byok", "unknown"]);
const ALLOWED_KEYS = new Set(["event", "tier", "day", "count", "route", "model"]);
const TAG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_ANALYTICS_MESSAGE_BYTES = 4096;

export interface AnalyticsCounter {
  day: string;
  event: string;
  tier: string;
  route: string;
  model: string;
  count: number;
}

export function parseAnalyticsMessage(
  value: unknown,
  today: string = new Date().toISOString().slice(0, 10),
): AnalyticsCounter | null {
  // PASS 353 selective (telemetry 480ea4e5 body/auth bounded,
  // repo-native): the byte cap is bytes, not UTF-16 code units
  // (a multibyte body previously passed at several times the
  // cap); structured bodies are never JSON.stringify'd whole
  // (unbounded work on a poison message before validation);
  // throwing getters ack-drop instead of wedging the batch.
  try {
    return parseAnalyticsMessageInner(value, today);
  } catch {
    return null;
  }
}

function parseAnalyticsMessageInner(
  value: unknown,
  today: string,
): AnalyticsCounter | null {
  let raw: unknown = value;
  if (typeof raw === "string") {
    if (new TextEncoder().encode(raw).length >
        MAX_ANALYTICS_MESSAGE_BYTES) return null;
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length > ALLOWED_KEYS.size) return null;
  for (const key of keys) {
    if (!ALLOWED_KEYS.has(key)) return null;
  }
  if (typeof obj.event !== "string" || !ANALYTICS_EVENTS.has(obj.event)) {
    return null;
  }
  const tier = obj.tier ?? "unknown";
  if (typeof tier !== "string" || !TIERS.has(tier)) return null;
  const day = obj.day ?? today;
  if (
    typeof day !== "string" ||
    !DAY_RE.test(day) ||
    !Number.isFinite(Date.parse(`${day}T00:00:00Z`)) ||
    day > today
  ) {
    return null;
  }
  const count = obj.count ?? 1;
  if (
    typeof count !== "number" ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 1000
  ) {
    return null;
  }
  const route = obj.route ?? "";
  const model = obj.model ?? "";
  if (typeof route !== "string" || (route !== "" && !TAG_RE.test(route))) {
    return null;
  }
  if (typeof model !== "string" || (model !== "" && !TAG_RE.test(model))) {
    return null;
  }
  return { day, event: obj.event, tier, route, model, count };
}

export interface AnalyticsMessage {
  body: unknown;
  ack(): void;
  retry(): void;
}

export interface AnalyticsBatchResult {
  accepted: number;
  dropped: number;
  retried: number;
}

/** Hard ceiling for one analytics counter upsert; callers may
 * only lower it. */
export const ANALYTICS_DB_TIMEOUT_MS = 2_000;
const ANALYTICS_TIMED_OUT = Symbol("busker.analytics.db_timed_out");

/** Lower-only override: 1..ANALYTICS_DB_TIMEOUT_MS, else the
 * option is not accepted (a slower bound could wedge the queue
 * consumer past every other guard). */
export function resolveAnalyticsDbTimeoutMs(value: unknown): number {
  if (value === undefined) return ANALYTICS_DB_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1 ||
    (value as number) > ANALYTICS_DB_TIMEOUT_MS
  ) {
    throw new Error("analytics_bad_db_timeout");
  }
  return value as number;
}

export interface AnalyticsBatchOptions {
  /** Lower-only: safe integer 1..ANALYTICS_DB_TIMEOUT_MS. */
  dbTimeoutMs?: number;
}

export async function consumeAnalyticsBatch(
  messages: readonly AnalyticsMessage[],
  db: NightlyDb,
  today: string = new Date().toISOString().slice(0, 10),
  options?: AnalyticsBatchOptions,
): Promise<AnalyticsBatchResult> {
  const dbTimeoutMs = resolveAnalyticsDbTimeoutMs(options?.dbTimeoutMs);
  const result: AnalyticsBatchResult = { accepted: 0, dropped: 0, retried: 0 };
  // PASS 370 selective (index ab583d2f handler fail-closed vs
  // main deaf605; repo-native, not verbatim): a batch/binding
  // the consumer cannot even read is ack-dropped whole,
  // storing nothing, instead of throwing and wedging the
  // queue slot on a poison batch. A present DB that fails
  // still retries per message below, exactly as before.
  if (!Array.isArray(messages)) return result;
  let dbReady = false;
  try {
    dbReady = typeof db?.prepare === "function";
  } catch {
    dbReady = false;
  }
  for (const message of messages) {
    let body: unknown;
    try {
      body = message.body;
    } catch {
      result.dropped++;
      continue;
    }
    const counter = dbReady ? parseAnalyticsMessage(body, today) : null;
    if (!counter) {
      try {
        message.ack();
      } catch { /* poison ack must not wedge the batch */ }
      result.dropped++;
      continue;
    }
    try {
      const upsert = Promise.resolve(
        db
          .prepare(
            "INSERT INTO analytics_counters" +
              " (day, event, tier, route, model, count)" +
              " VALUES (?, ?, ?, ?, ?, ?)" +
              " ON CONFLICT(day, event, tier, route, model)" +
              " DO UPDATE SET count = count + excluded.count",
          )
          .bind(
            counter.day,
            counter.event,
            counter.tier,
            counter.route,
            counter.model,
            counter.count,
          )
          .run(),
      );
      upsert.catch(() => undefined); // late rejection never unhandled
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const raced = await Promise.race([
          upsert,
          new Promise<typeof ANALYTICS_TIMED_OUT>((resolve) => {
            timer = setTimeout(() => resolve(ANALYTICS_TIMED_OUT), dbTimeoutMs);
            (timer as { unref?: () => void }).unref?.();
          }),
        ]);
        if (raced === ANALYTICS_TIMED_OUT) {
          throw new Error("analytics_db_timed_out");
        }
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      try {
        message.ack();
      } catch { /* stored; a poison ack must not wedge the batch */ }
      result.accepted++;
    } catch {
      try {
        message.retry();
      } catch { /* poison retry must not wedge the batch */ }
      result.retried++;
    }
  }
  return result;
}
