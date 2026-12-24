import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildGodotToolManifest, CachePrefixError, CachePrefixSession,
  GodotToolManifestError, planGodotHeadlessCheck, planSessionStart,
  validateGodotToolManifest,
} from "../src/biz-session-cache-godot.ts";

const godot = (kw = {}) => ({ godot_context_enabled: true,
  reason: "godot_project_detected", engine_major: 4,
  tags: ["godot_4", "has_gdscript", "has_scenes"],
  file_counts_by_extension: { ".gd": 12, ".tscn": 3 },
  suggested_waitlist_interest: "godot", waitlist_joined: false,
  contextual_topic: "godot", code_included: false,
  identities_included: false, spend_authorized: false,
  external_send_authorized: false, ...kw });
const route = (kind = "byok", kw = {}) => {
  const base: Record<string, unknown> = { route: kind, allowed: true,
    reason: "byok_direct_ready",
    attempts: [{ route: kind, allowed: true, reason: "byok_direct_ready" }],
    fallback_used: false, next_action: "inject_auth_at_call_time",
    key_source: "env", logging_badge: null, badge_required: false,
    pool_cents_to_reserve: 0, pool_cents_spent: 0,
    spend_authorized: false, external_send_authorized: false,
    identities_included: false };
  if (kind === "promo") Object.assign(base, {
    reason: "promo_opted_in_zero_price",
    next_action: "render_logging_badge", key_source: null,
    badge_required: true,
    logging_badge: "Free promo: provider may log prompts" });
  if (kind === "pool") Object.assign(base, {
    reason: "pool_received_funding_available",
    next_action: "reserve_pool_estimate", key_source: null,
    pool_cents_to_reserve: 100 });
  return { ...base, ...kw };
};
const line = (kind = "sponsor", kw = {}) => {
  const label = kind === "sponsor" ? "Sponsored" : "House";
  return { render: true, reason: "labelled_render",
    line: `${label}: Acme supports indie devs`, label, kind,
    spend_authorized: false, external_send_authorized: false,
    code_included: false, identities_included: false, ...kw };
};
const kill = (surface: string, allowed = true, reason = "all_clear") =>
  ({ surface, allowed, reason, fail_closed: true,
    spend_authorized: false, external_send_authorized: false,
    identities_included: false });
const KILLS = Object.fromEntries(
  ["sponsor_line", "pool_inference", "promo_models"]
    .map((s) => [s, kill(s)]));
const plan = (kw = {}) => planSessionStart({ godot_decision: godot(),
  route_decision: route(), line_decision: line(),
  kill_decisions: KILLS, ...kw });

test("session: byok start, godot coarse, labelled line", () => {
  const p = plan();
  assert.equal(p.start_allowed, true);
  assert.equal(p.next_action, "inject_auth_at_call_time");
  assert.equal(p.pool_cents_spent, 0);
  assert.equal((p.godot_context as Record<string, unknown>).enabled, true);
  assert.equal((p.godot_context as Record<string, unknown>).waitlist_joined, false);
  assert.ok(String(p.footer_line).startsWith("Sponsored: "));
  assert.ok(String(plan({ line_decision: line("house") }).footer_line)
    .startsWith("House: "));
});
test("session: byok not kill-gated, line silences KV down", () => {
  const p = plan({ kill_decisions: null });
  assert.equal(p.start_allowed, true);
  assert.equal((p.kill_reasons as Record<string, unknown>).byok, "byok_not_kill_gated");
  assert.equal(p.footer_line, null);
  assert.equal(p.line_reason, "kill_state_missing_denied");
});
test("session: promo badge, killed/missing blocks sanitised", () => {
  const p = plan({ route_decision: route("promo") });
  assert.equal(p.badge_required, true);
  assert.ok(String(p.logging_badge).includes("log"));
  const killed = plan({ route_decision: route("promo"),
    kill_decisions: { ...KILLS,
      promo_models: kill("promo_models", false, "surface_kill_active") } });
  assert.equal(killed.start_allowed, false);
  assert.equal(killed.reason, "kill_switch:surface_kill_active");
  assert.equal(killed.logging_badge, null);
  assert.equal(killed.footer_line, null);
  assert.equal(plan({ route_decision: route("promo"),
    kill_decisions: null }).reason, "kill_state_missing_denied");
});
test("session: pool reserve only, kill blocks, bad upstream closed", () => {
  const p = plan({ route_decision: route("pool") });
  assert.equal(p.pool_cents_to_reserve, 100);
  assert.equal(p.pool_cents_spent, 0);
  assert.equal(plan({ route_decision: route("pool"),
    kill_decisions: { ...KILLS,
      pool_inference: kill("pool_inference", false, "global_kill_active") } })
    .start_allowed, false);
  assert.equal(plan({ route_decision: null }).reason, "no_route_decision");
  assert.equal(plan({ route_decision: route("byok",
    { pool_cents_to_reserve: 5 }) }).start_allowed, false);
  assert.equal((plan({ godot_decision: godot({ tags: ["evil"] }) })
    .godot_context as Record<string, unknown>).enabled, false);
  assert.equal(plan({ line_decision: line("house",
    { line: "Sponsored: x" }) }).footer_line, null);
});

const head = () => [{ kind: "system", text: "You are Busker.\n" },
  { kind: "tools", text: "tools: read,edit\n" },
  { kind: "project_context", text: "Godot project, coarse.\n" }];
const session = () => {
  const s = new CachePrefixSession("pool", "provider-a", "model-a");
  s.freezeHead(head()); return s;
};
test("cache: freeze, append, exact bytes, deterministic hash", () => {
  const s = session();
  const p = s.appendTail({ kind: "user", text: "fix the scene\n" });
  assert.equal(p.reason, "tail_appended");
  assert.equal(p.cache_breakpoint_bytes,
    head().reduce((n, x) => n + x.text.length, 0));
  const a = s.assemble();
  assert.equal((a.prompt_bytes as Buffer).toString(),
    "You are Busker.\ntools: read,edit\nGodot project, coarse.\nfix the scene\n");
  assert.equal(session().assemble().head_hash, a.head_hash);
  assert.equal(String(a.head_hash).length, 64);
  assert.equal(s.freezeHead(head()).reason, "head_already_frozen");
  assert.equal(new CachePrefixSession("byok", "provider-a", "model-a")
    .appendTail({ kind: "user", text: "hi" }).reason, "head_not_frozen");
});
test("cache: zone rules, sponsor never segment", () => {
  const s = session();
  assert.throws(() => new CachePrefixSession("pool", "provider-a", "model-a")
    .freezeHead([{ kind: "user", text: "hi" }]), CachePrefixError);
  assert.throws(() => s.appendTail({ kind: "system", text: "x" }),
    CachePrefixError);
  assert.throws(() => s.appendTail({ kind: "sponsor", text: "Sponsored: hi" }),
    CachePrefixError);
  assert.throws(() => s.appendTail(
    { kind: "user", text: "hi", sponsor_ref: "s-a" }), CachePrefixError);
  assert.throws(() => s.appendTail({ kind: "user", text: "" }),
    CachePrefixError);
});
test("cache: append-only candidate gate + route pin", () => {
  const s = session();
  s.appendTail({ kind: "user", text: "fix the scene\n" });
  s.appendTail({ kind: "assistant", text: "done\n" });
  const tail = [{ kind: "user", text: "fix the scene\n" },
    { kind: "assistant", text: "done\n" }];
  assert.equal(s.checkCandidate(head(),
    [...tail, { kind: "user", text: "again\n" }]).extension_segments, 1);
  const bad = head(); bad[0] = { kind: "system", text: "You are Busker!\n" };
  assert.equal(s.checkCandidate(bad, tail).reason, "head_mutation_denied");
  assert.equal(s.checkCandidate(head(),
    [{ kind: "user", text: "fix the scene!\n" }, tail[1]]).reason,
    "tail_mutation_denied");
  assert.equal(s.checkCandidate(head(), [...tail].reverse()).reason,
    "tail_reorder_denied");
  assert.equal(s.checkCandidate(head(), tail.slice(0, 1)).reason,
    "tail_truncation_denied");
  assert.equal(s.requestRouteChange("byok").reason, "route_pinned_denied");
  assert.equal(s.requestRouteChange("pool", "provider-a", "model-a").allowed,
    true);
  assert.throws(() => new CachePrefixSession("card", "provider-a", "model-a"),
    CachePrefixError);
  assert.throws(() => new CachePrefixSession("pool", "a@b.example", "model-a"),
    CachePrefixError);
});
test("cache: compaction epoch, stale deny, aggregate clean", () => {
  const s = session();
  const old = s.assemble().head_hash;
  const p = s.compact(head(), "summary of prior work\n");
  assert.equal(p.epoch, 1);
  assert.equal(p.prev_head_hash, old);
  assert.notEqual(p.head_hash, old);
  assert.ok((s.assemble().prompt_bytes as Buffer).toString()
    .endsWith("summary of prior work\n"));
  assert.equal(s.appendTail({ kind: "user", text: "hi\n" }, 0).reason,
    "stale_epoch_denied");
  assert.equal(s.appendTail({ kind: "user", text: "hi\n" }, 1).allowed, true);
  const r = s.aggregateReport();
  assert.equal(r.route, "pool");
  assert.ok(!JSON.stringify(r).includes("Busker"));
  assert.ok(!JSON.stringify(r).includes("provider-a"));
});

const tools = (m: { tools: Record<string, unknown>[] }) =>
  Object.fromEntries(m.tools.map((t) => [t.tool_ref, t])) as
    Record<string, Record<string, unknown>>;
test("godot tools: read-only default, opt-in per write tool", () => {
  const man = buildGodotToolManifest() as { tools: Record<string, unknown>[]; read_only_default: boolean; write_tools_enabled: string[] };
  const t = tools(man);
  assert.ok(t.godot_scene_read!.enabled && t.godot_headless_check!.enabled);
  assert.ok(["godot_scene_write", "godot_script_write",
    "godot_project_settings_write"].every((r) => !t[r]!.enabled &&
    t[r]!.reason === "write_opt_in_required" && t[r]!.requires_opt_in));
  assert.equal(man.read_only_default, true);
  assert.deepEqual(man.write_tools_enabled, []);
  const man2 = buildGodotToolManifest(["godot_script_write"]);
  assert.equal(tools(man2 as { tools: Record<string, unknown>[] }).godot_script_write!.enabled, true);
  assert.equal(tools(man2 as { tools: Record<string, unknown>[] }).godot_scene_write!.enabled, false);
  assert.throws(() => buildGodotToolManifest(["write"]),
    GodotToolManifestError);
  assert.throws(() => buildGodotToolManifest(["godot_scene_read"]),
    GodotToolManifestError);
  assert.throws(() => buildGodotToolManifest(
    ["godot_scene_write", "godot_scene_write"]), GodotToolManifestError);
});
test("godot tools: supplied manifest re-validated", () => {
  const good = structuredClone(buildGodotToolManifest(["godot_scene_write"]));
  assert.ok(validateGodotToolManifest(good, ["godot_scene_write"]));
  const bad = structuredClone(buildGodotToolManifest());
  tools(bad as { tools: Record<string, unknown>[] }).godot_scene_write!.enabled = true;
  assert.throws(() => validateGodotToolManifest(bad),
    GodotToolManifestError);
  const bad2 = structuredClone(buildGodotToolManifest());
  tools(bad2 as { tools: Record<string, unknown>[] }).godot_scene_read!.path = "scenes/main.tscn";
  assert.throws(() => validateGodotToolManifest(bad2),
    GodotToolManifestError);
  const bad3 = structuredClone(buildGodotToolManifest());
  (bad3 as Record<string, unknown>).paths_included = true;
  assert.throws(() => validateGodotToolManifest(bad3),
    GodotToolManifestError);
});
test("godot tools: headless check plan fail-closed", () => {
  const ctx = (kw = {}) => ({ godot_detected: true, major_version: 4,
    scene_count: 12, script_count: 30, timeout_seconds: 60, ...kw });
  const p = planGodotHeadlessCheck(ctx());
  assert.equal(p.allowed, true);
  assert.equal(p.executes, false);
  assert.equal(planGodotHeadlessCheck(ctx({ timeout_seconds: 9999 }))
    .timeout_seconds, 300);
  assert.equal(planGodotHeadlessCheck(ctx({ godot_detected: false })).reason,
    "no_godot_project_detected");
  assert.equal(planGodotHeadlessCheck(ctx({ major_version: null })).reason,
    "godot_version_unknown_denied");
  assert.throws(() => planGodotHeadlessCheck(
    { ...ctx(), path: "/home/x/project.godot" }), GodotToolManifestError);
  assert.throws(() => planGodotHeadlessCheck(ctx({ scene_count: true })),
    GodotToolManifestError);
});
