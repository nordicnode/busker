import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  EditApprovalGate, ToolLoopSession, UsageAccountant,
  editApprovalConfigView, toolLoopConfigView,
  usageAccountingConfigView,
} from "../src/biz-tool-edit-usage.ts";

const hash = createHash("sha256").update("x").digest("hex");

test("tool loop: allowlist, write approval flag, duplicate, orphan", () => {
  const s = new ToolLoopSession(2);
  assert.equal(s.propose({ call_id: "a", tool: "read_file" }).allowed, true);
  const w = s.propose({ call_id: "b", tool: "edit_file" });
  assert.equal(w.requires_edit_approval, true);
  assert.equal(s.propose({ call_id: "c", tool: "read_file" }).reason,
    "tool_loop_step_cap");
  assert.equal(s.propose({ call_id: "a", tool: "read_file" }).reason,
    "tool_call_duplicate");
  assert.equal(new ToolLoopSession().propose(
    { call_id: "x", tool: "shell" }).reason, "tool_not_allowlisted");
  assert.equal(s.acceptResult({ call_id: "zz", bytes: 1 }).reason,
    "tool_result_orphan");
  assert.equal(s.acceptResult({ call_id: "a", bytes: 10 ** 9 }).reason,
    "tool_result_too_large");
  assert.equal(s.acceptResult({ call_id: "a", bytes: 10 }).accepted, true);
  assert.equal(new ToolLoopSession("junk").propose(
    { call_id: "a", tool: "read_file" }).allowed, false);
});

test("edit approval: paths, secrets, hash scope, single-use, expiry", () => {
  let now = 1000;
  const g = new EditApprovalGate(() => now);
  const edit = { path: "scripts/player.gd", kind: "modify",
    bytes: 100, content_hash: hash };
  assert.equal(g.decide({ ...edit, path: "../etc/passwd" }).reason,
    "edit_path_not_project_relative");
  assert.equal(g.decide({ ...edit, path: "/abs/x.gd" }).allowed, false);
  assert.equal(g.decide({ ...edit, path: ".env" }).reason,
    "edit_secret_file_refused");
  assert.equal(g.decide({ ...edit, path: "keys/id_rsa" }).allowed, false);
  const d = g.decide(edit);
  assert.equal(d.requires_approval, true);
  assert.equal(g.approve(d.approval_id, "0".repeat(64)).reason,
    "approval_hash_mismatch");
  // single-use: consumed even by the failed attempt
  assert.equal(g.approve(d.approval_id, hash).reason, "approval_unknown");
  const d2 = g.decide(edit);
  assert.equal(g.approve(d2.approval_id, hash).allowed, true);
  const d3 = g.decide({ ...edit, kind: "delete" });
  now += 6 * 60 * 1000;
  assert.equal(g.approve(d3.approval_id, hash).reason, "approval_expired");
});

test("usage: pool cap, promo zero, clamp, junk full hold, idempotent", () => {
  const u = new UsageAccountant(1000);
  assert.equal(u.reserve({ request_id: "r1", route: "pool",
    reserve_micros: 800 }).ok, true);
  assert.equal(u.reserve({ request_id: "r1", route: "pool",
    reserve_micros: 800 }).reason, "usage_reserve_idempotent");
  assert.equal(u.reserve({ request_id: "r2", route: "pool",
    reserve_micros: 300 }).reason, "pool_exhausted");
  assert.equal(u.reserve({ request_id: "p1", route: "promo",
    reserve_micros: 1 }).reason, "promo_must_be_zero");
  assert.equal(u.reserve({ request_id: "x", route: "pool",
    reserve_micros: 1, prompt: "hi" }).reason,
    "usage_content_field_refused");
  const s = u.settle({ request_id: "r1", actual_micros: 999999,
    input_tokens: 1000, cached_tokens: 950, output_tokens: 10 });
  assert.equal(s.charged_micros, 800); // clamped to reservation
  assert.equal(u.settle({ request_id: "r1", actual_micros: 1,
    input_tokens: 0, cached_tokens: 0, output_tokens: 0 }).reason,
    "usage_already_settled");
  u.reserve({ request_id: "r3", route: "pool", reserve_micros: 200 });
  const junk = u.settle({ request_id: "r3", actual_micros: "junk",
    input_tokens: 0, cached_tokens: 0, output_tokens: 0 });
  assert.equal(junk.charged_micros, 200); // full hold
  const sum = u.summary();
  assert.equal(sum.settled_micros.pool, 1000);
  assert.equal(sum.pool_remaining_micros, 0);
  assert.equal(sum.cache_hit_bps, 9500);
  // junk cap = $0 pool
  assert.equal(new UsageAccountant("junk").reserve(
    { request_id: "a", route: "pool", reserve_micros: 1 }).reason,
    "pool_exhausted");
  // BYOK never touches pool
  const b = new UsageAccountant(0);
  b.reserve({ request_id: "b1", route: "byok", reserve_micros: 500 });
  b.settle({ request_id: "b1", actual_micros: 400,
    input_tokens: 10, cached_tokens: 0, output_tokens: 1 });
  assert.equal(b.summary().settled_micros.pool, 0);
});

test("config views state the inert terms", () => {
  assert.equal(toolLoopConfigView().sponsor_copy_is_tool, false);
  assert.equal(toolLoopConfigView().executes_server_side, false);
  assert.equal(editApprovalConfigView().auto_approve_writes, false);
  assert.equal(usageAccountingConfigView().promo_always_zero, true);
  assert.equal(usageAccountingConfigView().byok_touches_pool, false);
});
