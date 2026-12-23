// Lab deletion-request queue (BIZ nordicnode0010@gmail.com).
// Selective TS port of exact paste
// busker-lab-deletion-queue-20261223-v1.py (11,843 B, sha256
// fdb4bc3b…) + tests (5,825 B, 30085121…, 38 passed). Inert,
// bookkeeping only, sends nothing: revoke drops queued, one deletion
// request per (lab,scope,epoch) per revoke for not-yet-covered sent
// batches, strict lifecycle, draft 30d SLA, aggregate counts only. Labs never sponsors. Complements
// lab-consent.ts (consent/scrub), does not duplicate it.
export class DeletionError extends Error {}
export const SCOPES = ["session_traces", "tool_calls", "outcomes"] as const;
export type Scope = typeof SCOPES[number];
export const RECIPIENT_LAB = "lab", DELETION_SLA_DAYS = 30;
export const STATUSES = ["pending", "sent_to_lab", "acknowledged",
  "completed", "failed"] as const;
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
function id(n: string, v: unknown): string {
  if (typeof v !== "string" || !ID.test(v))
    throw new DeletionError(`${n} must be an opaque slug id`);
  return v;
}
function int(n: string, v: unknown, lo = 0): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo)
    throw new DeletionError(`${n} must be an int >= ${lo}`);
  return v;
}
export class Batch {
  sent_day: number | null = null; dropped_day: number | null = null;
  batch_id: string; repo_ref: string; lab_ref: string; scope: Scope;
  epoch: number; record_count: number; queued_day: number;
  constructor(batch_id: string, repo_ref: string, lab_ref: string,
      scope: Scope, epoch: number, record_count: number,
      queued_day: number) {
    this.batch_id = batch_id; this.repo_ref = repo_ref;
    this.lab_ref = lab_ref; this.scope = scope; this.epoch = epoch;
    this.record_count = record_count; this.queued_day = queued_day; }
  get state() { return this.dropped_day !== null ? "dropped"
    : this.sent_day !== null ? "sent" : "queued"; }
}
export class DeletionRequest {
  status: typeof STATUSES[number] = "pending"; attempts = 0;
  sent_day: number | null = null; ack_day: number | null = null;
  completed_day: number | null = null;
  request_id: string; repo_ref: string; lab_ref: string; scope: Scope;
  epoch: number; batch_count: number; record_count: number;
  revoked_day: number; due_day: number;
  constructor(request_id: string, repo_ref: string, lab_ref: string,
      scope: Scope, epoch: number, batch_count: number,
      record_count: number, revoked_day: number, due_day: number) {
    this.request_id = request_id; this.repo_ref = repo_ref;
    this.lab_ref = lab_ref; this.scope = scope; this.epoch = epoch;
    this.batch_count = batch_count; this.record_count = record_count;
    this.revoked_day = revoked_day; this.due_day = due_day; }
  overdue(day: number) { return this.status !== "completed" && day > this.due_day; }
}
export class DeletionQueue {
  batches = new Map<string, Batch>();
  requests = new Map<string, DeletionRequest>();
  epochs = new Map<string, number>();
  revoked_epochs = new Set<string>(); // `${repo}\0${epoch}`
  // Sent batches already covered by a deletion request. Coverage is
  // per batch, not per (lab, scope, epoch): a batch sent after an
  // earlier scoped revoke for the same key still needs its own
  // deletion request.
  #covered_batches = new Set<string>();
  #seq = 0;
  grant(repoRef: string): number {
    id("repo_ref", repoRef);
    const current = this.epochs.get(repoRef) ?? 0;
    if (current && !this.revoked_epochs.has(`${repoRef}\0${current}`))
      return current;
    this.epochs.set(repoRef, current + 1);
    return current + 1;
  }
  #epoch(repoRef: string): number {
    const epoch = this.epochs.get(repoRef);
    if (epoch === undefined || this.revoked_epochs.has(`${repoRef}\0${epoch}`))
      throw new DeletionError("no active consent epoch for repo");
    return epoch;
  }
  enqueue(batchId: string, repoRef: string, labRef: string,
      scope: Scope, recordCount: number, day: number,
      recipientClass: string = RECIPIENT_LAB): Batch {
    id("batch_id", batchId); id("repo_ref", repoRef); id("lab_ref", labRef);
    if (recipientClass !== RECIPIENT_LAB)
      throw new DeletionError("recipient must be a lab, never sponsor");
    if (!SCOPES.includes(scope)) throw new DeletionError("bad scope");
    int("record_count", recordCount, 1); int("day", day);
    if (this.batches.has(batchId))
      throw new DeletionError(`duplicate batch_id ${batchId}`);
    const batch = new Batch(batchId, repoRef, labRef, scope,
      this.#epoch(repoRef), recordCount, day);
    this.batches.set(batchId, batch);
    return batch;
  }
  mark_sent(batchId: string, day: number): Batch {
    const batch = this.batches.get(batchId);
    if (!batch) throw new DeletionError("unknown batch_id");
    int("day", day);
    if (batch.state === "sent") return batch;
    if (batch.state === "dropped")
      throw new DeletionError("dropped batch must never send");
    if (this.revoked_epochs.has(`${batch.repo_ref}\0${batch.epoch}`))
      throw new DeletionError("consent revoked; batch must not send");
    if (day < batch.queued_day)
      throw new DeletionError("sent_day before queued_day");
    batch.sent_day = day;
    return batch;
  }
  revoke(repoRef: string, day: number,
      scopes: readonly Scope[] | null = null): [number, number, string[]] {
    id("repo_ref", repoRef); int("day", day);
    let wanted: ReadonlySet<Scope>;
    if (scopes !== null) {
      if (!scopes.length || scopes.some((s) => !SCOPES.includes(s)))
        throw new DeletionError("scopes subset of SCOPES or null");
      wanted = new Set(scopes);
    } else wanted = new Set(SCOPES);
    const epoch = this.epochs.get(repoRef);
    if (epoch === undefined) return [0, 0, []];
    if (this.revoked_epochs.has(`${repoRef}\0${epoch}`) && scopes === null)
      return [0, 0, []];
    const mine = [...this.batches.values()].filter((b) =>
      b.repo_ref === repoRef && b.epoch === epoch && wanted.has(b.scope));
    const dropped = mine.filter((b) => b.state === "queued");
    for (const b of dropped) b.dropped_day = day;
    const sent = mine.filter((b) => b.state === "sent");
    const groups = new Map<string, Batch[]>();
    for (const b of sent) {
      if (this.#covered_batches.has(b.batch_id)) continue;
      const key = `${b.lab_ref}\0${b.scope}\0${epoch}`;
      groups.set(key, [...(groups.get(key) ?? []), b]);
    }
    const newIds: string[] = [];
    for (const key of [...groups.keys()].sort()) {
      const group = groups.get(key)!;
      const first = group[0]!;
      const requestId = `del-${String(++this.#seq).padStart(4, "0")}`;
      this.requests.set(requestId, new DeletionRequest(requestId, repoRef,
        first.lab_ref, first.scope, epoch, group.length,
        group.reduce((s, b) => s + b.record_count, 0),
        day, day + DELETION_SLA_DAYS));
      for (const b of group) this.#covered_batches.add(b.batch_id);
      newIds.push(requestId);
    }
    if (scopes === null) this.revoked_epochs.add(`${repoRef}\0${epoch}`);
    return [dropped.length,
      dropped.reduce((s, b) => s + b.record_count, 0), newIds];
  }
  #request(requestId: string): DeletionRequest {
    const req = this.requests.get(requestId);
    if (!req) throw new DeletionError("unknown request_id");
    return req;
  }
  mark_request_sent(requestId: string, day: number): DeletionRequest {
    const req = this.#request(requestId); int("day", day);
    if (["sent_to_lab", "acknowledged", "completed"].includes(req.status))
      return req;
    req.status = "sent_to_lab"; req.attempts++; req.sent_day = day;
    return req;
  }
  acknowledge(requestId: string, day: number): DeletionRequest {
    const req = this.#request(requestId); int("day", day);
    if (req.status === "acknowledged" || req.status === "completed")
      return req;
    if (req.status !== "sent_to_lab")
      throw new DeletionError("cannot ack before request is sent");
    req.status = "acknowledged"; req.ack_day = day;
    return req;
  }
  complete(requestId: string, day: number): DeletionRequest {
    const req = this.#request(requestId); int("day", day);
    if (req.status === "completed") return req;
    if (req.status !== "acknowledged")
      throw new DeletionError("cannot complete before lab ack");
    req.status = "completed"; req.completed_day = day;
    return req;
  }
  fail(requestId: string, day: number): DeletionRequest {
    const req = this.#request(requestId); int("day", day);
    if (req.status === "completed")
      throw new DeletionError("completed request cannot fail");
    if (req.status === "pending")
      throw new DeletionError("unsent request cannot fail");
    req.status = "failed";
    return req;
  }
  pending_requests(day: number | null = null): DeletionRequest[] {
    let out = [...this.requests.values()].filter((r) => r.status !== "completed");
    if (day !== null) { int("day", day);
      out = out.filter((r) => day >= r.due_day); }
    return out.sort((a, b) => a.due_day - b.due_day ||
      a.request_id.localeCompare(b.request_id));
  }
  aggregate_report(day: number) {
    int("day", day);
    const byStatus: Record<string, number> = {};
    for (const s of STATUSES) byStatus[s] = 0;
    for (const r of this.requests.values()) byStatus[r.status]!++;
    const batches = [...this.batches.values()];
    const reqs = [...this.requests.values()];
    return {
      batches_queued: batches.filter((b) => b.state === "queued").length,
      batches_sent: batches.filter((b) => b.state === "sent").length,
      batches_dropped: batches.filter((b) => b.state === "dropped").length,
      records_dropped: batches.filter((b) => b.state === "dropped")
        .reduce((s, b) => s + b.record_count, 0),
      deletion_requests: reqs.length,
      requests_by_status: byStatus,
      requests_overdue: reqs.filter((r) => r.overdue(day)).length,
      records_pending_deletion: reqs.filter((r) => r.status !== "completed")
        .reduce((s, r) => s + r.record_count, 0),
      records_deleted_confirmed: reqs.filter((r) => r.status === "completed")
        .reduce((s, r) => s + r.record_count, 0),
      sla_days: DELETION_SLA_DAYS,
      identities_included: false,
      external_send_authorized: false,
    };
  }
}
