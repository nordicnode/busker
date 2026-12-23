import type { NightlyDb } from "./nightly.ts";

// Validated analytics queue ingestion (plan 7.4). Aggregate counters
// only: a message may carry an allowlisted event name, tier, day,
// count, and coarse route/model tags. Anything else — prompts, code,
// paths, repo names, free text, oversized bodies — is ack-dropped,
// never stored and never retried (poison messages must not loop).
// Valid counters upsert into analytics_counters (migration 0004);
// a database failure retries that message instead of acking it.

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
  let raw: unknown = value;
  if (typeof raw === "string") {
    if (raw.length > MAX_ANALYTICS_MESSAGE_BYTES) return null;
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  } else {
    // Reject oversized structured bodies too.
    try {
      if (JSON.stringify(raw).length > MAX_ANALYTICS_MESSAGE_BYTES) {
        return null;
      }
    } catch {
      return null;
    }
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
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

export async function consumeAnalyticsBatch(
  messages: readonly AnalyticsMessage[],
  db: NightlyDb,
  today: string = new Date().toISOString().slice(0, 10),
): Promise<AnalyticsBatchResult> {
  const result: AnalyticsBatchResult = { accepted: 0, dropped: 0, retried: 0 };
  for (const message of messages) {
    const counter = parseAnalyticsMessage(message.body, today);
    if (!counter) {
      message.ack();
      result.dropped++;
      continue;
    }
    try {
      await db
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
        .run();
      message.ack();
      result.accepted++;
    } catch {
      message.retry();
      result.retried++;
    }
  }
  return result;
}
