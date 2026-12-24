# Prompt caching: design rules and acceptance gates

Mikey, 2026-12-23: harnesses such as DeepSeek Harness and OpenChamber
have really great caching, and Busker must have equally great caching.
This is not a nice-to-have. On DeepSeek V4.1 Flash off-peak a cache hit
costs $0.003/1M input tokens against $0.15 for a miss (plan 5.1), a
50x spread, and agent traffic is overwhelmingly re-sent history. At
the plan's median 8.6M tokens/day, moving the input cache-hit rate
from 85% to 95% cuts modelled inference cost from about $0.240/day to
about $0.114/day per user. The plan's 85% (B-018) is a floor we alert
below, not the target.

## Why the good harnesses hit so high

Provider prefix caches (DeepSeek's is automatic, no markers needed)
reuse a request only when it starts with the exact same tokens as a
stored prefix unit. DeepSeek Harness sessions are event-sourced,
append-only logs with a fixed system prompt, so each turn is literally
the previous request plus a tail: reported hit rates reach 97-99% on
long sessions. OpenChamber inherits OpenCode's append-only sessions;
its known cache bug is instructive too: its compaction request once
carried two extra tools the ordinary request filtered out, the tool
list diverged early, and compaction missed almost the whole cache.
Lesson: caching is a property of prompt *construction discipline*,
not a provider flag. Every rule below protects the prefix.

## Rules

### 1. The prompt is an append-only log

- Canonical order: versioned system prompt, tool definitions, project
  instructions snapshot, then conversation history. New material
  (user turns, tool results, diffs) is only ever appended at the tail.
- Never edit, reorder, re-truncate, or re-summarise earlier history
  in place. Tool results are truncated deterministically when first
  inserted, then frozen forever.
- Volatile content goes last or nowhere: timestamps, request/session
  IDs, git branch/status, budget remaining, usage meters, and ad
  content never enter the head of the prompt. Ads render in the CLI
  outside model output (plan hard rule) and must also stay out of the
  prompt entirely. Budget/cap notices are client-side UI; if the model
  genuinely must know, it is a tail segment, never a system edit.

### 2. Freeze the head for the life of a session

- System prompt version, tool set, tool order, and tool schema
  serialisation are fixed at session start. Enabling an MCP server,
  a skill, or a mode mid-session starts a new cache epoch and is
  surfaced as such, not silently absorbed.
- Serialisation is deterministic: stable JSON key order, tools sorted
  by name once at freeze time, no random IDs regenerated per turn.
  IDs already in history (tool-call IDs) stay as first written.
- The shared head (system + tools + Godot pack) is identical across
  users: no username, home path, repo name, or per-user personalisation
  in it, so providers' common-prefix detection can reuse it across
  sessions. Project instructions come after the shared head.

### 3. Don't re-send what history already holds

- A file read enters history once. Re-reads of unchanged ranges are
  deduplicated client-side; edits append diffs, not whole files.
- Prefer range reads over whole-file reads; the first insertion is
  the one we pay full price for, so keep it small.

### 4. Compaction is an epoch change, done rarely and cache-aware

- The compaction request itself must reuse the exact system prompt,
  tool list, and history prefix of ordinary turns (the OpenChamber
  bug above is the counterexample). Only the final instruction differs.
- After compaction the summary starts a new epoch; the next turn is
  expected to be mostly cold and is measured separately, not averaged
  away. Compact late and rarely: every compaction spends a cold start
  to buy context room, so the trigger must justify it.
- Implemented for the server-owned agent envelope
  (`backend/src/agent/envelope.ts`): bare `{type:"compact"}` input,
  eligible at 120 transcript items or 700k chars with no pending
  tool calls and proven gain (refused at parse, before any spend),
  exact prefix reuse plus one fixed final instruction, signed
  summary epoch retaining the most recent 8 items / 200k chars.
  Cache-turn recording labels every turn with the signed
  transcript's compaction epoch (`backend/src/session.ts`): stats
  keep a current-epoch bucket beside the cumulative totals, reset
  when the epoch advances, compaction turns are counted under the
  old epoch they ran against, branched older-epoch turns never
  pollute the current bucket, and cross-session aggregates split
  buckets by epoch label instead of summing across epochs. Cache
  alerts carry the epoch label when present.

### 5. Pin the route for the session

- A session stays on one provider/model/route. Per-turn load balancing
  across providers, accounts, keys, or regions fragments the cache.
  Fallback on failure is allowed and counted as an epoch reset.
- Where a provider supports cache keys, send a stable opaque key per
  session (hash, never a path or repo name).
- Subagents fork from the identical head; per-agent system prompts
  destroy the shared prefix. Parallel cold starts all miss, so stagger
  or warm the shared head before fanning out where latency allows.

### 6. The backend must not mutate the prompt

- The Worker forwards messages and tools exactly as the CLI built
  them: no injected headers, notices, or reordering between CLI and
  provider. Any server-side addition is a cache bug.
- No paid keep-alive pings to hold cache TTL unless measured math
  proves they pay; an idle resume paying one cold start is normal.

## Measurement (no content, ever)

- Every response's hit/miss token counts go to the usage ledger
  (plan 7.1 already has `cached_input_tokens`). Hit rate is
  hit / (hit + miss), reported per route, model, turn index, and
  compaction epoch; cold first turns and post-compaction turns are
  labelled, not hidden in the average.
- The CLI computes segment fingerprints locally (system, tools,
  instructions, each history segment) and can report the first
  divergent segment index/type between consecutive turns. That is
  enough to find cache breakers; prompt content and raw hashes of
  user content never leave the machine.
- Dashboard alerts when a route's sustained hit rate drops below 85%
  (plan 9.5 alerting), with prefix-divergence counts beside it so the
  cause is visible, not just the symptom.

## Acceptance gates (B-018, raised)

Scripted 20-turn session against the real route, before beta:

- Cumulative input cache-hit rate >= 90% including the cold first turn.
- Turns 5-20 hit rate >= 95%.
- Zero unexplained prefix divergences between consecutive turns.
- Compaction request prefix identical to ordinary turns up to the
  final instruction; post-compaction epoch measured separately.
- Session route pinning proven: no mid-session provider/model switch
  without a recorded failure.

Production target: median session over 10 turns at >= 90% hit rate.
Anything under 85% sustained is an incident against unit economics,
not a tuning note.
