// Session pin + cache turn stats (selective TS port of backend
// Space delta session.mjs 724d4913, PASS 245 bundle, 50 files; no
// read/download actions, port of inspected rules, not verbatim).
//
// ADR-0005: first route pins for the session (prompt prefix /
// provider cache never diverges); a fallback re-pin bumps epoch and
// resets the turns 5-20 window, cumulative stats never reset.
// B-018: cumulative + turns 5-20 window, 85% floor from 5 turns
// INTERIM (alerts.ts). recordTurn: exact keys, input_tokens >= 1,
// identical replay is replay:true uncounted, differing replay is
// 409 turn_already_recorded, ttl over cap refused never clamped,
// returned pin is a copy, cache_key opaque (no content/session id).
// In-memory per isolate. aggregateStats is the cross-session
// aggregator: live sessions on one pinned route summed, so a
// raised cache alert resolves only via that route's aggregate
// observe or ack (routes.ts wiring).
//
// PASS 284 selective hardening (Space PASS 284 tar 855bd30a vs
// 34ff94d, repo-native): capacity/id/route/expiry/token bounds
// are junk-safe — a NaN/0/huge capacity, control-bearing id, or
// unsafe token figure can never unbound memory or overflow stats.
// PASS 309 selective core hardening (Space 57 tar 9da0f42f vs
// 829ad4e, repo-native): same-route pin extends the lease so
// active-session cache stats survive ttl; recordUsage junk
// figures refuse instead of clamping into fake turns.
// Tool/streaming/session selective hardening (nordicnode008@gmail.com
// report, repo-native): a backwards clock never shortens a live
// lease, and callers that pass `now` get expired sessions refused
// and purged instead of recording turns into a dead lease.
// PASS 293 selective hardening (Space PASS 293 tar a030b982 vs
// 2268295, repo-native): pins/stats can be bound to an
// authenticated owner — session_id is client-chosen, so the
// same id under another subject is a different session and
// can neither re-pin nor pollute this one's cache stats.

// PASS 316 selective hardening (nordicnode0012@gmail.com Space59
// vs main 4e3d83f, repo-native): recording a turn is activity and
// refreshes LRU order, so an active session is not evicted ahead
// of idle newer ones, losing its pin/cache stats mid-session.
//
// Compaction-epoch labelling (PR #222 named limit, docs/CACHING.md
// rule 4): a turn may carry the signed transcript's compaction
// epoch. Stats keep a current-epoch bucket beside the cumulative
// totals, reset when the epoch advances, so the mostly-cold first
// post-compaction turn is measured in its own epoch instead of
// averaged away. The compaction turn itself is labelled with the
// old epoch it ran against and counted in compaction_turns. A
// branched older-epoch turn still counts cumulatively but never
// pollutes the current epoch bucket. Unlabelled legacy turns keep
// the current bucket. Aggregate stats split epoch buckets by
// epoch label across sessions, never summed across epochs.

export const SESSION_TTL_CAP_MS = 86_400_000;
export const SESSION_DEFAULT_TTL_MS = 3_600_000;

export interface SessionPin {
  session_id: string;
  route: string;
  epoch: number;
  cache_key: string;
  expires_at_ms: number;
}

export interface EpochSessionStats {
  compaction_epoch: number;
  sessions: number;
  turns: number;
  input_tokens: number;
  cached_tokens: number;
  hit_rate_bps: number;
}

export interface AggregateSessionStats
  extends Omit<
    SessionStats,
    | "compaction_epoch"
    | "epoch_turns"
    | "epoch_input_tokens"
    | "epoch_cached_tokens"
    | "epoch_hit_rate_bps"
  > {
  sessions: number;
  route: string;
  /** Current-epoch buckets split by epoch label, ascending. */
  epoch_stats: EpochSessionStats[];
}

export interface SessionStats {
  turns: number;
  input_tokens: number;
  cached_tokens: number;
  window_input_tokens: number;
  window_cached_tokens: number;
  hit_rate_bps: number;
  /** Signed transcript compaction epoch of the current bucket
   * (0 = never compacted, or no labelled turn seen yet). */
  compaction_epoch: number;
  epoch_turns: number;
  epoch_input_tokens: number;
  epoch_cached_tokens: number;
  epoch_hit_rate_bps: number;
  /** Compaction turns recorded (labelled with the old epoch). */
  compaction_turns: number;
}

export const COMPACTION_EPOCH_CAP = 1_000_000;

interface SessionState {
  pin: SessionPin;
  turns: number;
  input: number;
  cached: number;
  windowInput: number;
  windowCached: number;
  compactionEpoch: number;
  epochTurns: number;
  epochInput: number;
  epochCached: number;
  compactionTurns: number;
  lastTurn: number;
  lastInput: number;
  lastCached: number;
  lastEpoch: number | null;
  lastCompactionTurn: boolean;
}

function exactKeys(v: unknown, keys: string[]): Record<string, unknown> | null {
  try {
    if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    if (Object.keys(o).some((k) => !keys.includes(k))) return null;
    const out: Record<string, unknown> = {};
    for (const k of keys) out[k] = o[k];
    return out;
  } catch {
    return null;
  }
}

function posInt(v: unknown): number | null {
  return Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : null;
}
function nonNegInt(v: unknown): number | null {
  return Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null;
}
const SANE_ID = /^[A-Za-z0-9][A-Za-z0-9._\-/:]*$/;
function saneId(v: unknown): v is string {
  return typeof v === "string" && v.length >= 1 && v.length <= 128 &&
    SANE_ID.test(v) && !v.includes("//") && !v.endsWith("/") &&
    !v.endsWith(":");
}

/** Map key: owner-bound when present, so identical client-chosen
 * session ids under different subjects never share state. */
function sessionKey(sessionId: string, owner: unknown): string | null {
  if (owner === undefined) return sessionId;
  return saneId(owner) ? `${owner}\0${sessionId}` : null;
}

/** Opaque cache key: FNV-1a over owner+session+route+epoch. */
function cacheKey(
  sessionId: string,
  route: string,
  epoch: number,
  owner?: string,
): string {
  let h = 0x811c9dc5;
  const s = owner === undefined
    ? `${sessionId}\0${route}\0${epoch}`
    : `${owner}\0${sessionId}\0${route}\0${epoch}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `ck_${h.toString(16).padStart(8, "0")}`;
}

export class SessionTracker {
  private sessions = new Map<string, SessionState>();
  private maxSessions: number;
  constructor(maxSessions = 10_000) {
    this.maxSessions =
      Number.isSafeInteger(maxSessions) && maxSessions >= 1 &&
      maxSessions <= 100_000
        ? maxSessions
        : 10_000;
  }
  get size(): number {
    return this.sessions.size;
  }

  /** Pin first route; same route returns existing pin (copy);
   * different route = fallback re-pin (epoch+1, window reset,
   * cumulative kept). Expired lease starts fresh. Refusals:
   * {ok:false,status,error}, ttl over cap refused not clamped. */
  pin(args: unknown):
    | { ok: true; pin: SessionPin }
    | { ok: false; status: number; error: string } {
    const a = exactKeys(args, ["session_id", "route", "now", "ttl_ms", "owner"]);
    if (!a) return { ok: false, status: 400, error: "invalid_session" };
    const sessionId = a.session_id;
    const route = a.route;
    const owner = a.owner;
    const now = posInt(a.now);
    const ttl = a.ttl_ms === undefined ? SESSION_DEFAULT_TTL_MS : posInt(a.ttl_ms);
    if (!saneId(sessionId) || !saneId(route) ||
        now === null || ttl === null ||
        !Number.isSafeInteger(now + ttl)) {
      return { ok: false, status: 400, error: "invalid_session" };
    }
    const key = sessionKey(sessionId, owner);
    if (key === null) {
      return { ok: false, status: 400, error: "invalid_session" };
    }
    if (ttl > SESSION_TTL_CAP_MS) {
      return { ok: false, status: 400, error: "ttl_over_cap" };
    }
    const existing = this.sessions.get(key);
    if (existing && existing.pin.expires_at_ms > now) {
      // Refresh LRU order on every live pin: capacity eviction
      // deletes the oldest-inserted entry, so an active session
      // that never re-pins was evicted ahead of idle newer ones
      // (bug hunt 2026-12-23).
      this.sessions.delete(key);
      this.sessions.set(key, existing);
      if (existing.pin.route === route) {
        // Active session: same-route pin extends the lease, so
        // cumulative/window cache stats survive past the first
        // ttl instead of resetting mid-session at expiry.
        existing.pin = { ...existing.pin, expires_at_ms: Math.max(existing.pin.expires_at_ms, now + ttl) };
        return { ok: true, pin: { ...existing.pin } };
      }
      const epoch = existing.pin.epoch + 1;
      existing.pin = {
        session_id: sessionId, route, epoch,
        cache_key: cacheKey(sessionId, route, epoch, owner as string),
        // Backwards clock: re-pin never shortens the live lease.
        expires_at_ms: Math.max(existing.pin.expires_at_ms, now + ttl),
      };
      existing.windowInput = 0;
      existing.windowCached = 0;
      return { ok: true, pin: { ...existing.pin } };
    }
    if (!existing && this.sessions.size >= this.maxSessions) {
      // Purge expired leases before evicting a live session:
      // expired entries otherwise occupy capacity forever and
      // force out active pins (bug hunt 2026-12-23).
      for (const [k, st] of this.sessions) {
        if (st.pin.expires_at_ms <= now) this.sessions.delete(k);
      }
      if (this.sessions.size >= this.maxSessions) {
        const oldest = this.sessions.keys().next().value;
        if (oldest !== undefined) this.sessions.delete(oldest);
      }
    }
    const pin: SessionPin = {
      session_id: sessionId, route, epoch: 1,
      cache_key: cacheKey(sessionId, route, 1, owner as string),
      expires_at_ms: now + ttl,
    };
    this.sessions.set(key, {
      pin, turns: 0, input: 0, cached: 0,
      windowInput: 0, windowCached: 0,
      compactionEpoch: 0, epochTurns: 0, epochInput: 0, epochCached: 0,
      compactionTurns: 0,
      lastTurn: 0, lastInput: 0, lastCached: 0,
      lastEpoch: null, lastCompactionTurn: false,
    });
    return { ok: true, pin: { ...pin } };
  }

  /** Record one turn's token counts (metadata only). Exact keys:
   * session_id, turn, input_tokens, cached_tokens, plus optional
   * compaction_epoch / compaction_turn labels. */
  recordTurn(args: unknown):
    | { ok: true; replay: boolean; stats: SessionStats }
    | { ok: false; status: number; error: string } {
    const a = exactKeys(args, [
      "session_id", "turn", "input_tokens", "cached_tokens", "owner", "now",
      "compaction_epoch", "compaction_turn",
    ]);
    if (!a) return { ok: false, status: 400, error: "invalid_turn" };
    const turn = posInt(a.turn);
    const input = posInt(a.input_tokens);
    const cached = nonNegInt(a.cached_tokens);
    const epoch = a.compaction_epoch === undefined
      ? null
      : nonNegInt(a.compaction_epoch);
    if (!saneId(a.session_id) || turn === null ||
        input === null || cached === null || cached > input ||
        input > 10_000_000 ||
        (a.compaction_epoch !== undefined &&
          (epoch === null || epoch > COMPACTION_EPOCH_CAP)) ||
        (a.compaction_turn !== undefined &&
          typeof a.compaction_turn !== "boolean")) {
      return { ok: false, status: 400, error: "invalid_turn" };
    }
    const compactionTurn = a.compaction_turn === true;
    const key = sessionKey(a.session_id, a.owner);
    if (key === null) {
      return { ok: false, status: 400, error: "invalid_turn" };
    }
    const st = this.sessions.get(key);
    if (!st) return { ok: false, status: 404, error: "session_not_found" };
    if (a.now !== undefined) {
      const now = posInt(a.now);
      if (now === null) return { ok: false, status: 400, error: "invalid_turn" };
      if (st.pin.expires_at_ms <= now) {
        this.sessions.delete(key);
        return { ok: false, status: 404, error: "session_not_found" };
      }
    }
    // Activity refreshes LRU order (mirrors pin): capacity
    // eviction deletes oldest-inserted, so a session recording
    // turns without re-pinning was evicted ahead of idle newer
    // ones and lost its pin/stats mid-session.
    this.sessions.delete(key);
    this.sessions.set(key, st);
    if (turn <= st.lastTurn) {
      if (turn === st.lastTurn && input === st.lastInput &&
          cached === st.lastCached && epoch === st.lastEpoch &&
          compactionTurn === st.lastCompactionTurn) {
        return { ok: true, replay: true, stats: this.stats(st) };
      }
      return { ok: false, status: 409, error: "turn_already_recorded" };
    }
    if (!Number.isSafeInteger(st.input + input) ||
        !Number.isSafeInteger(st.cached + cached) ||
        !Number.isSafeInteger(st.windowInput + input) ||
        !Number.isSafeInteger(st.epochInput + input) ||
        !Number.isSafeInteger(st.epochCached + cached)) {
      return { ok: false, status: 400, error: "invalid_turn" };
    }
    st.lastTurn = turn;
    st.lastInput = input;
    st.lastCached = cached;
    st.lastEpoch = epoch;
    st.lastCompactionTurn = compactionTurn;
    st.turns += 1;
    st.input += input;
    st.cached += cached;
    if (turn >= 5 && turn <= 20) {
      st.windowInput += input;
      st.windowCached += cached;
    }
    if (compactionTurn) st.compactionTurns += 1;
    // Epoch bucket: advancing to a new signed epoch resets it, so
    // post-compaction turns measure separately. A branched
    // older-epoch turn counts cumulatively only; an unlabelled
    // legacy turn keeps the current bucket.
    if (epoch !== null && epoch > st.compactionEpoch) {
      st.compactionEpoch = epoch;
      st.epochTurns = 0;
      st.epochInput = 0;
      st.epochCached = 0;
    }
    if (epoch === null || epoch === st.compactionEpoch) {
      st.epochTurns += 1;
      st.epochInput += input;
      st.epochCached += cached;
    }
    return { ok: true, replay: false, stats: this.stats(st) };
  }

  /** Auto-sequenced record for completions wiring (next turn). */
  recordUsage(
    sessionId: string,
    inputTokens: number,
    cachedTokens: number,
    owner?: string,
    now?: number,
    label?: { compactionEpoch?: number; compactionTurn?: boolean },
  ) {
    const key = sessionKey(sessionId, owner);
    const st = key === null ? undefined : this.sessions.get(key);
    if (!st) return { ok: false as const, status: 404, error: "session_not_found" };
    // Junk figures refuse, never clamp into a fake recorded turn
    // that pollutes cache stats (NaN -> 1 input / 100% hit).
    // recordTurn re-validates bounds; pass figures through exact.
    return this.recordTurn({
      session_id: sessionId,
      turn: st.lastTurn + 1,
      input_tokens: inputTokens,
      cached_tokens: cachedTokens,
      ...(owner !== undefined ? { owner } : {}),
      ...(now !== undefined ? { now } : {}),
      ...(label?.compactionEpoch !== undefined
        ? { compaction_epoch: label.compactionEpoch }
        : {}),
      ...(label?.compactionTurn !== undefined
        ? { compaction_turn: label.compactionTurn }
        : {}),
    });
  }

  statsFor(sessionId: string, owner?: string, now?: number): SessionStats | null {
    const key = sessionKey(sessionId, owner);
    const st = key === null ? undefined : this.sessions.get(key);
    if (!st) return null;
    if (now !== undefined) {
      if (!Number.isSafeInteger(now) || now <= 0) return null;
      if (st.pin.expires_at_ms <= now) {
        this.sessions.delete(key as string);
        return null;
      }
    }
    return this.stats(st);
  }

  /** Cross-session aggregate for one pinned route: sums every
   * live session currently pinned to `route` (any owner; counts
   * only, no ids leave). Expired leases are purged, never
   * counted, so a dead low session cannot hold the route's
   * alert open and a dead healthy one cannot resolve it.
   * Junk route/clock or an overflowing sum = null (caller
   * must not observe: no aggregate proof either way). */
  aggregateStats(route: unknown, now?: number): AggregateSessionStats | null {
    if (!saneId(route)) return null;
    if (now !== undefined && (!Number.isSafeInteger(now) || now <= 0)) {
      return null;
    }
    let sessions = 0;
    let turns = 0;
    let input = 0;
    let cached = 0;
    let windowInput = 0;
    let windowCached = 0;
    let compactionTurns = 0;
    const byEpoch = new Map<number, EpochSessionStats>();
    for (const [key, st] of this.sessions) {
      if (now !== undefined && st.pin.expires_at_ms <= now) {
        this.sessions.delete(key);
        continue;
      }
      if (st.pin.route !== route) continue;
      sessions += 1;
      turns += st.turns;
      input += st.input;
      cached += st.cached;
      windowInput += st.windowInput;
      windowCached += st.windowCached;
      compactionTurns += st.compactionTurns;
      // Epoch buckets split by label: sessions in different
      // compaction epochs never sum into one rate. Sessions with
      // no recorded epoch turn contribute no bucket.
      if (!Number.isSafeInteger(turns) || !Number.isSafeInteger(input) ||
          !Number.isSafeInteger(cached) ||
          !Number.isSafeInteger(windowInput) ||
          !Number.isSafeInteger(windowCached) ||
          !Number.isSafeInteger(compactionTurns)) {
        return null;
      }
      if (st.epochTurns === 0) continue;
      let bucket = byEpoch.get(st.compactionEpoch);
      if (!bucket) {
        bucket = {
          compaction_epoch: st.compactionEpoch, sessions: 0, turns: 0,
          input_tokens: 0, cached_tokens: 0, hit_rate_bps: 10_000,
        };
        byEpoch.set(st.compactionEpoch, bucket);
      }
      bucket.sessions += 1;
      bucket.turns += st.epochTurns;
      bucket.input_tokens += st.epochInput;
      bucket.cached_tokens += st.epochCached;
      if (!Number.isSafeInteger(turns) || !Number.isSafeInteger(input) ||
          !Number.isSafeInteger(cached) ||
          !Number.isSafeInteger(windowInput) ||
          !Number.isSafeInteger(windowCached) ||
          !Number.isSafeInteger(compactionTurns) ||
          !Number.isSafeInteger(bucket.turns) ||
          !Number.isSafeInteger(bucket.input_tokens) ||
          !Number.isSafeInteger(bucket.cached_tokens)) {
        return null;
      }
    }
    const epochStats = [...byEpoch.values()]
      .sort((x, y) => x.compaction_epoch - y.compaction_epoch);
    for (const bucket of epochStats) {
      bucket.hit_rate_bps = bucket.input_tokens === 0
        ? 10_000
        : Number(
          (BigInt(bucket.cached_tokens) * 10_000n) /
            BigInt(bucket.input_tokens),
        );
    }
    return {
      sessions,
      route,
      turns,
      input_tokens: input,
      cached_tokens: cached,
      window_input_tokens: windowInput,
      window_cached_tokens: windowCached,
      hit_rate_bps: input === 0
        ? 10_000
        : Number((BigInt(cached) * 10_000n) / BigInt(input)),
      compaction_turns: compactionTurns,
      epoch_stats: epochStats,
    };
  }

  private stats(st: SessionState): SessionStats {
    return {
      turns: st.turns,
      input_tokens: st.input,
      cached_tokens: st.cached,
      window_input_tokens: st.windowInput,
      window_cached_tokens: st.windowCached,
      hit_rate_bps: st.input === 0
        ? 10_000
        : Number((BigInt(st.cached) * 10_000n) / BigInt(st.input)),
      compaction_epoch: st.compactionEpoch,
      epoch_turns: st.epochTurns,
      epoch_input_tokens: st.epochInput,
      epoch_cached_tokens: st.epochCached,
      epoch_hit_rate_bps: st.epochInput === 0
        ? 10_000
        : Number((BigInt(st.epochCached) * 10_000n) / BigInt(st.epochInput)),
      compaction_turns: st.compactionTurns,
    };
  }
}
