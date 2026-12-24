// Compaction-epoch labelling of cache-turn recording (PR #222
// named limit, docs/CACHING.md rule 4): every recorded turn is
// labelled with the signed transcript's compaction epoch, the
// current-epoch bucket resets when the epoch advances so the
// mostly-cold first post-compaction turn measures separately,
// and cross-session aggregates split by epoch label.
import { test } from "node:test";
import assert from "node:assert/strict";
import { alertsFromCacheStats } from "../src/alerts.ts";
import { handleCompletions } from "../src/routes.ts";
import { SessionTracker } from "../src/session.ts";
import {
  compactionMarker,
  createTranscriptSigner,
  transcriptCompactionEpoch,
  transcriptPayload,
  type HistoryItem,
  type TranscriptSigner,
} from "../src/agent/envelope.ts";
import { AGENT_MANIFEST_ID } from "../src/agent/manifest.ts";

const user = (content: string): HistoryItem =>
  ({ role: "user", content, attachments: [] });
const assistant = (content: string): HistoryItem =>
  ({ role: "assistant", content, tool_calls: [] });

test("epoch bucket resets on advance; cumulative never resets", () => {
  const t = new SessionTracker();
  t.pin({ session_id: "s", route: "route-a", now: 1000, owner: "u1" });
  const rec = (turn: number, input: number, cached: number,
    epoch: number, compaction = false) =>
    t.recordTurn({
      session_id: "s", turn, input_tokens: input, cached_tokens: cached,
      owner: "u1", compaction_epoch: epoch, compaction_turn: compaction,
    });
  // Warm pre-compaction turns, then the compaction turn itself
  // (labelled with the old epoch it ran against).
  assert.equal(rec(1, 1000, 990, 0).ok, true);
  assert.equal(rec(2, 1000, 990, 0).ok, true);
  const compacted = rec(3, 1000, 980, 0, true);
  assert.equal(compacted.ok, true);
  if (compacted.ok) {
    assert.equal(compacted.stats.compaction_epoch, 0);
    assert.equal(compacted.stats.epoch_turns, 3);
    assert.equal(compacted.stats.compaction_turns, 1);
  }
  // First post-compaction turn is mostly cold: it lands in the
  // epoch-1 bucket alone, not averaged into epoch 0's rate.
  const cold = rec(4, 1000, 100, 1);
  assert.equal(cold.ok, true);
  if (cold.ok) {
    assert.equal(cold.stats.compaction_epoch, 1);
    assert.equal(cold.stats.epoch_turns, 1);
    assert.equal(cold.stats.epoch_input_tokens, 1000);
    assert.equal(cold.stats.epoch_cached_tokens, 100);
    assert.equal(cold.stats.epoch_hit_rate_bps, 1000);
    // Cumulative still covers every turn.
    assert.equal(cold.stats.turns, 4);
    assert.equal(cold.stats.input_tokens, 4000);
    assert.equal(cold.stats.cached_tokens, 3060);
    assert.equal(cold.stats.compaction_turns, 1);
  }
  // Warm again inside epoch 1.
  const warm = rec(5, 1000, 990, 1);
  assert.equal(warm.ok && warm.stats.epoch_turns, 2);
  assert.equal(warm.ok && warm.stats.epoch_hit_rate_bps, 5450);
  // A branched older-epoch turn counts cumulatively only and
  // never pollutes the current epoch bucket.
  const branch = rec(6, 1000, 0, 0);
  assert.equal(branch.ok, true);
  if (branch.ok) {
    assert.equal(branch.stats.turns, 6);
    assert.equal(branch.stats.compaction_epoch, 1);
    assert.equal(branch.stats.epoch_turns, 2);
    assert.equal(branch.stats.epoch_input_tokens, 2000);
  }
  // Unlabelled legacy turns keep the current bucket.
  const legacy = t.recordTurn({
    session_id: "s", turn: 7, input_tokens: 100, cached_tokens: 100,
    owner: "u1",
  });
  assert.equal(legacy.ok && legacy.stats.epoch_turns, 3);
  assert.equal(legacy.ok && legacy.stats.compaction_epoch, 1);
});

test("junk epoch labels refuse; replay identity includes the label", () => {
  const t = new SessionTracker();
  t.pin({ session_id: "s", route: "route-a", now: 1000 });
  const base = {
    session_id: "s", turn: 1, input_tokens: 100, cached_tokens: 90,
  };
  for (const junk of [
    { compaction_epoch: -1 },
    { compaction_epoch: 1.5 },
    { compaction_epoch: 1_000_001 },
    { compaction_epoch: "1" },
    { compaction_turn: "yes" },
    { compaction_epoch: Number.NaN },
  ]) {
    assert.equal(t.recordTurn({ ...base, ...junk }).ok, false,
      JSON.stringify(junk));
  }
  assert.equal(t.statsFor("s")?.turns, 0);
  const ok = t.recordTurn({ ...base, compaction_epoch: 2 });
  assert.equal(ok.ok, true);
  // Identical replay uncounted; same turn, different label = 409.
  const replay = t.recordTurn({ ...base, compaction_epoch: 2 });
  assert.equal(replay.ok && replay.replay, true);
  assert.equal(t.recordTurn({ ...base, compaction_epoch: 3 }).ok, false);
  assert.equal(
    t.recordTurn({ ...base, compaction_epoch: 2, compaction_turn: true }).ok,
    false,
  );
  assert.equal(t.statsFor("s")?.turns, 1);
  assert.equal(t.statsFor("s")?.compaction_epoch, 2);
});

test("aggregate splits epoch buckets by label across sessions", () => {
  const t = new SessionTracker();
  const pin = (id: string, owner: string) =>
    t.pin({ session_id: id, route: "route-a", now: 1000, owner });
  pin("s1", "u1"); pin("s2", "u2"); pin("s3", "u3");
  // s1 epoch 0 warm; s2 epoch 1 cold-then-warm; s3 no turns.
  t.recordTurn({ session_id: "s1", turn: 1, input_tokens: 1000, cached_tokens: 990, owner: "u1", compaction_epoch: 0 });
  t.recordTurn({ session_id: "s2", turn: 1, input_tokens: 1000, cached_tokens: 100, owner: "u2", compaction_epoch: 1 });
  t.recordTurn({ session_id: "s2", turn: 2, input_tokens: 1000, cached_tokens: 990, owner: "u2", compaction_epoch: 1, compaction_turn: false });
  const agg = t.aggregateStats("route-a", 2000);
  assert.equal(agg?.sessions, 3);
  assert.equal(agg?.turns, 3);
  assert.deepEqual(agg?.epoch_stats, [
    {
      compaction_epoch: 0, sessions: 1, turns: 1,
      input_tokens: 1000, cached_tokens: 990, hit_rate_bps: 9900,
    },
    {
      compaction_epoch: 1, sessions: 1, turns: 2,
      input_tokens: 2000, cached_tokens: 1090, hit_rate_bps: 5450,
    },
  ]);
});

test("cache alert carries the epoch label; forged split refuses", () => {
  const low = {
    turns: 5, input_tokens: 5000, cached_tokens: 1000,
    window_input_tokens: 1000, window_cached_tokens: 100,
    hit_rate_bps: 2000,
    compaction_epoch: 1, epoch_turns: 1,
    epoch_input_tokens: 1000, epoch_cached_tokens: 100,
    epoch_hit_rate_bps: 1000, compaction_turns: 1,
  };
  const alerts = alertsFromCacheStats(low, "route-a");
  assert.equal(alerts?.length, 1);
  assert.equal(alerts?.[0]?.payload.compaction_epoch, 1);
  assert.equal(alerts?.[0]?.payload.epoch_turns, 1);
  assert.equal(alerts?.[0]?.payload.epoch_hit_rate_bps, 1000);
  assert.equal(alerts?.[0]?.payload.compaction_turns, 1);
  // Inconsistent epoch split = malformed, do-not-reconcile.
  assert.equal(alertsFromCacheStats(
    { ...low, epoch_cached_tokens: 2000 }, "route-a"), null);
  assert.equal(alertsFromCacheStats(
    { ...low, epoch_hit_rate_bps: 9999 }, "route-a"), null);
  assert.equal(alertsFromCacheStats(
    { ...low, compaction_epoch: -1 }, "route-a"), null);
  assert.equal(alertsFromCacheStats(
    { ...low, compaction_turns: 99 }, "route-a"), null);
});

test("transcriptCompactionEpoch reads only the signed marker shape", () => {
  assert.equal(transcriptCompactionEpoch([]), 0);
  assert.equal(transcriptCompactionEpoch([user("hello")]), 0);
  assert.equal(transcriptCompactionEpoch([
    user(compactionMarker(3, 112)), assistant("[Session summary]\nx"),
  ]), 3);
  // Marker not first, or with attachments, is not an epoch.
  assert.equal(transcriptCompactionEpoch([
    user("hi"), user(compactionMarker(3, 112)),
  ]), 0);
  assert.equal(transcriptCompactionEpoch([{
    role: "user", content: compactionMarker(3, 112),
    attachments: [{ path: "a.gd", content: "x" }],
  }]), 0);
});

test("e2e: compaction turn labels old epoch, next turn new epoch", async () => {
  const signer = await createTranscriptSigner(
    "test-session-secret-0123456789abcdef",
  ) as TranscriptSigner;
  const sessionTracker = new SessionTracker();
  const replies = [
    // Compaction turn: warm prefix hit under epoch 0.
    { text: "Summary.", inputTokens: 1000, cachedTokens: 980 },
    // First post-compaction turn: mostly cold under epoch 1.
    { text: "Continuing.", inputTokens: 1000, cachedTokens: 100 },
  ];
  const deps = {
    loadKillSwitch: async () => ({
      paused: false, signupsEnabled: false, disabledRoutes: new Set<string>(),
    }),
    loadPool: async () => ({
      day: "2026-12-23", poolUsdMicros: 1_000_000,
      yesterdayRevenueUsdMicros: 0, creditsAllottedUsdMicros: 0,
      fixedInfraUsdMicros: 0, providers: [],
    }),
    budget: {
      reserve: async () => ({ allowed: true, reservationId: "res1" }),
      settle: async () => {},
    },
    today: () => "2026-12-23",
    newReservationId: () => "res1",
    authenticate: async () => ({ sub: "user-1", tier: "free", typ: "session" }),
    provider: {
      complete: async () => {
        const r = replies.shift() as typeof replies[number];
        return {
          text: r.text, model: "a/b", provider: "mock",
          costUsdMicros: 500, cachedTokens: r.cachedTokens,
          inputTokens: r.inputTokens, outputTokens: 5,
        };
      },
    },
    alerts: {
      observe: async () => {},
      paidGateBlocked: async () => false,
    },
    sessionTracker,
    poolEnabled: true,
    transcriptSigner: signer,
  };
  const history: HistoryItem[] = [];
  for (let i = 0; i < 60; i++) {
    history.push(user(`u${i} ${"x".repeat(20)}`));
    history.push(assistant(`a${i} ${"y".repeat(20)}`));
  }
  const req = (body: unknown) => new Request(
    "https://busker.test/v1/agent/completions",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  const mac = await signer.sign(transcriptPayload("user-1", "s1", history));
  const res = await handleCompletions(req({
    session_id: "s1", mode: "paid", max_cost_usd_micros: 10_000,
    agent: AGENT_MANIFEST_ID, history, history_mac: mac,
    input: { type: "compact" },
  }), deps as never);
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const body = await res.json() as Record<string, unknown>;
  let stats = sessionTracker.statsFor("s1", "user-1");
  assert.equal(stats?.compaction_epoch, 0);
  assert.equal(stats?.epoch_turns, 1);
  assert.equal(stats?.epoch_hit_rate_bps, 9800);
  assert.equal(stats?.compaction_turns, 1);

  const next = await handleCompletions(req({
    session_id: "s1", mode: "paid", max_cost_usd_micros: 10_000,
    agent: AGENT_MANIFEST_ID,
    history: body.history_replace, history_mac: body.history_mac,
    input: { type: "user_message", content: "keep going" },
  }), deps as never);
  assert.equal(next.status, 200, JSON.stringify(await next.clone().json()));
  stats = sessionTracker.statsFor("s1", "user-1");
  assert.equal(stats?.compaction_epoch, 1);
  assert.equal(stats?.epoch_turns, 1);
  assert.equal(stats?.epoch_input_tokens, 1000);
  assert.equal(stats?.epoch_cached_tokens, 100);
  assert.equal(stats?.epoch_hit_rate_bps, 1000);
  assert.equal(stats?.turns, 2);
  assert.equal(stats?.input_tokens, 2000);
  assert.equal(stats?.cached_tokens, 1080);
  assert.equal(stats?.compaction_turns, 1);
});
