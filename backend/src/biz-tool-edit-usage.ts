// BIZ tool/edit/usage wiring (nordicnode0010@gmail.com):
// tool-loop 34, edit-approval 30, usage-accounting 35 checks
// reported 2026-12-23. Selective repo-native landing: peer
// source not received HAL-side as files; this ports the
// reported intent into live paths, not verbatim.
//
// Invariants:
// - Tool loop: bounded steps, allowlisted tools only, writes
//   need edit approval, orphan/duplicate results refused,
//   sponsor/ad copy is never a tool or a segment.
// - Edit approval: project-relative paths only, secret files
//   and deletes never auto-approved, approval is scoped to
//   one content hash, single-use, and expires.
// - Usage accounting: reserve/settle/release idempotent,
//   settle clamped to reservation, BYOK/promo never touch
//   the pool, junk/overflow fails closed, aggregates only
//   (no prompt/code/path/identity fields accepted).
import { createHash } from "node:crypto";
import { hasUnsafeControls } from "./provider.ts";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const intOk = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= lo && v <= hi;
const sha = (s: string) =>
  createHash("sha256").update(s).digest("hex");

// ---------- tool loop ----------
export const TOOL_LOOP_MAX_STEPS = 32;
export const TOOL_RESULT_MAX_BYTES = 256 * 1024;
export const READ_TOOLS = [
  "read_file", "list_files", "search", "godot_headless_check",
] as const;
export const WRITE_TOOLS = ["edit_file", "create_file"] as const;
const ALL_TOOLS = new Set<string>([...READ_TOOLS, ...WRITE_TOOLS]);

export type ToolStepDecision = {
  allowed: boolean; reason: string; step: number;
  requires_edit_approval: boolean; executes: false;
};

export class ToolLoopSession {
  #step = 0;
  #pending = new Map<string, string>(); // callId -> tool
  #seen = new Set<string>();
  readonly maxSteps: number;
  constructor(maxSteps: unknown = TOOL_LOOP_MAX_STEPS) {
    this.maxSteps = intOk(maxSteps, 1, TOOL_LOOP_MAX_STEPS)
      ? maxSteps : 0; // junk cap = no steps, fail closed
  }
  get step() { return this.#step; }
  get pending() { return this.#pending.size; }

  propose(call: unknown): ToolStepDecision {
    const deny = (reason: string): ToolStepDecision => ({
      allowed: false, reason, step: this.#step,
      requires_edit_approval: false, executes: false,
    });
    if (!isRec(call)) return deny("tool_call_invalid");
    const { call_id: id, tool } = call;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id))
      return deny("tool_call_id_invalid");
    if (typeof tool !== "string" || !ALL_TOOLS.has(tool))
      return deny("tool_not_allowlisted");
    if (this.#seen.has(id)) return deny("tool_call_duplicate");
    if (this.#step >= this.maxSteps) return deny("tool_loop_step_cap");
    this.#seen.add(id);
    this.#pending.set(id, tool);
    this.#step += 1;
    return {
      allowed: true, reason: "tool_step_allowed", step: this.#step,
      requires_edit_approval:
        (WRITE_TOOLS as readonly string[]).includes(tool),
      executes: false,
    };
  }

  acceptResult(result: unknown): { accepted: boolean; reason: string } {
    if (!isRec(result)) return { accepted: false, reason: "tool_result_invalid" };
    const { call_id: id, bytes } = result;
    if (typeof id !== "string" || !this.#pending.has(id))
      return { accepted: false, reason: "tool_result_orphan" };
    if (!intOk(bytes, 0, TOOL_RESULT_MAX_BYTES))
      return { accepted: false, reason: "tool_result_too_large" };
    this.#pending.delete(id);
    return { accepted: true, reason: "tool_result_accepted" };
  }
}

export function toolLoopConfigView() {
  return {
    max_steps: TOOL_LOOP_MAX_STEPS,
    result_max_bytes: TOOL_RESULT_MAX_BYTES,
    read_tools: [...READ_TOOLS],
    write_tools: [...WRITE_TOOLS],
    write_requires_edit_approval: true,
    sponsor_copy_is_tool: false,
    executes_server_side: false,
  };
}

// ---------- edit approval ----------
const SECRET_NAME =
  /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12)|id_rsa.*|credentials.*|.*secret.*)$/i;
export const EDIT_MAX_BYTES = 1024 * 1024;
export const APPROVAL_TTL_MS = 5 * 60 * 1000;

export type EditDecision = {
  allowed: boolean; reason: string;
  requires_approval: boolean; approval_id: string | null;
};

export class EditApprovalGate {
  #grants = new Map<string, { hash: string; expires: number }>();
  #now: () => number;
  constructor(now: () => number = Date.now) { this.#now = now; }

  decide(edit: unknown): EditDecision {
    const deny = (reason: string): EditDecision => ({
      allowed: false, reason, requires_approval: false,
      approval_id: null,
    });
    if (!isRec(edit)) return deny("edit_invalid");
    const { path, kind, bytes, content_hash: hash } = edit;
    if (typeof path !== "string" || path.length === 0 ||
        path.length > 512 || path.startsWith("/") ||
        path.includes("\\") || path.split("/").includes("..") ||
        hasUnsafeControls(path))
      return deny("edit_path_not_project_relative");
    if (SECRET_NAME.test(path)) return deny("edit_secret_file_refused");
    if (kind !== "create" && kind !== "modify" && kind !== "delete")
      return deny("edit_kind_invalid");
    if (!intOk(bytes, 0, EDIT_MAX_BYTES))
      return deny("edit_too_large");
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash))
      return deny("edit_hash_invalid");
    // Deletes and every write need a human approval scoped to
    // this exact path+kind+hash; nothing auto-approves.
    const approvalId = sha(`${path}\0${kind}\0${hash}`).slice(0, 32);
    this.#grants.set(approvalId, {
      hash, expires: this.#now() + APPROVAL_TTL_MS,
    });
    return {
      allowed: false, reason: "edit_approval_required",
      requires_approval: true, approval_id: approvalId,
    };
  }

  approve(approvalId: unknown, contentHash: unknown): EditDecision {
    const deny = (reason: string): EditDecision => ({
      allowed: false, reason, requires_approval: true,
      approval_id: null,
    });
    if (typeof approvalId !== "string") return deny("approval_invalid");
    const grant = this.#grants.get(approvalId);
    if (!grant) return deny("approval_unknown");
    this.#grants.delete(approvalId); // single-use either way
    if (this.#now() > grant.expires) return deny("approval_expired");
    if (contentHash !== grant.hash) return deny("approval_hash_mismatch");
    return {
      allowed: true, reason: "edit_approved",
      requires_approval: false, approval_id: approvalId,
    };
  }
}

export function editApprovalConfigView() {
  return {
    max_bytes: EDIT_MAX_BYTES,
    approval_ttl_ms: APPROVAL_TTL_MS,
    auto_approve_writes: false,
    auto_approve_deletes: false,
    secret_files_refused: true,
    approval_scoped_to_content_hash: true,
    approval_single_use: true,
  };
}

// ---------- usage accounting ----------
export const USAGE_ROUTES = ["byok", "promo", "pool"] as const;
type Route = (typeof USAGE_ROUTES)[number];
const FORBIDDEN = new Set([
  "prompt", "code", "path", "email", "user", "user_id",
  "api_key", "token", "secret", "session_id", "repo",
]);

type Hold = { route: Route; reserved: number; settled: boolean };

export class UsageAccountant {
  #holds = new Map<string, Hold>();
  #settledMicros: Record<Route, number> = { byok: 0, promo: 0, pool: 0 };
  #tokens = { input: 0, cached: 0, output: 0 };
  #poolCapMicros: number;
  constructor(poolCapMicros: unknown) {
    // Junk cap = $0 pool, fail closed.
    this.#poolCapMicros = intOk(poolCapMicros, 0, Number.MAX_SAFE_INTEGER)
      ? poolCapMicros : 0;
  }

  reserve(req: unknown): { ok: boolean; reason: string } {
    if (!isRec(req)) return { ok: false, reason: "usage_invalid" };
    if (Object.keys(req).some((k) => FORBIDDEN.has(k.toLowerCase())))
      return { ok: false, reason: "usage_content_field_refused" };
    const { request_id: id, route, reserve_micros: amount } = req;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id))
      return { ok: false, reason: "usage_request_id_invalid" };
    if (!(USAGE_ROUTES as readonly string[]).includes(route as string))
      return { ok: false, reason: "usage_route_invalid" };
    if (!intOk(amount, 0, Number.MAX_SAFE_INTEGER))
      return { ok: false, reason: "usage_amount_invalid" };
    const existing = this.#holds.get(id);
    if (existing) {
      return existing.route === route && existing.reserved === amount
        ? { ok: true, reason: "usage_reserve_idempotent" }
        : { ok: false, reason: "usage_request_id_conflict" };
    }
    if (route === "promo" && amount !== 0)
      return { ok: false, reason: "promo_must_be_zero" };
    if (route === "pool") {
      const held = [...this.#holds.values()]
        .filter((h) => h.route === "pool" && !h.settled)
        .reduce((s, h) => s + h.reserved, 0);
      if (this.#settledMicros.pool + held + amount > this.#poolCapMicros)
        return { ok: false, reason: "pool_exhausted" };
    }
    this.#holds.set(id, {
      route: route as Route, reserved: amount, settled: false,
    });
    return { ok: true, reason: "usage_reserved" };
  }

  settle(req: unknown): { ok: boolean; reason: string; charged_micros: number } {
    const fail = (reason: string) =>
      ({ ok: false, reason, charged_micros: 0 });
    if (!isRec(req)) return fail("usage_invalid");
    const hold = typeof req.request_id === "string"
      ? this.#holds.get(req.request_id) : undefined;
    if (!hold) return fail("usage_hold_unknown");
    if (hold.settled) return fail("usage_already_settled");
    const { actual_micros: actual, input_tokens: input,
      cached_tokens: cached, output_tokens: output } = req;
    if (!intOk(input, 0, Number.MAX_SAFE_INTEGER) ||
        !intOk(cached, 0, input) ||
        !intOk(output, 0, Number.MAX_SAFE_INTEGER))
      return fail("usage_tokens_invalid");
    // Junk actual charges the full hold (ADR-0009 shape);
    // a real actual is clamped to the reservation.
    const charged = hold.route === "promo" ? 0
      : intOk(actual, 0, Number.MAX_SAFE_INTEGER)
        ? Math.min(actual, hold.reserved) : hold.reserved;
    if (this.#settledMicros[hold.route] + charged >
        Number.MAX_SAFE_INTEGER)
      return fail("usage_overflow_refused");
    hold.settled = true;
    this.#settledMicros[hold.route] += charged;
    this.#tokens.input += input;
    this.#tokens.cached += cached;
    this.#tokens.output += output;
    return { ok: true, reason: "usage_settled", charged_micros: charged };
  }

  release(requestId: unknown): { ok: boolean; reason: string } {
    if (typeof requestId !== "string" || !this.#holds.has(requestId))
      return { ok: false, reason: "usage_hold_unknown" };
    const hold = this.#holds.get(requestId)!;
    if (hold.settled) return { ok: false, reason: "usage_already_settled" };
    this.#holds.delete(requestId);
    return { ok: true, reason: "usage_released" };
  }

  summary() {
    const { input, cached, output } = this.#tokens;
    return {
      settled_micros: { ...this.#settledMicros },
      pool_cap_micros: this.#poolCapMicros,
      pool_remaining_micros:
        Math.max(0, this.#poolCapMicros - this.#settledMicros.pool),
      tokens: { input, cached, output },
      cache_hit_bps: input === 0 ? null
        : Number((BigInt(cached) * 10000n) / BigInt(input)),
      open_holds: [...this.#holds.values()]
        .filter((h) => !h.settled).length,
      content_fields_accepted: false,
    };
  }
}

export function usageAccountingConfigView() {
  return {
    routes: [...USAGE_ROUTES],
    promo_always_zero: true,
    byok_touches_pool: false,
    settle_clamped_to_reservation: true,
    junk_actual_charges_full_hold: true,
    idempotent_reserve: true,
    aggregates_only: true,
  };
}
