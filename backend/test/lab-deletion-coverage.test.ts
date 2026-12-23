// Regression: deletion coverage is per sent batch. A batch sent to a
// lab after an earlier scoped revoke for the same (lab, scope, epoch)
// used to be treated as already covered, so the full revoke created
// no deletion request and those records stayed with the lab.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DeletionQueue } from "../src/lab-deletion-queue.ts";

test("batch sent after a scoped revoke still gets a deletion request", () => {
  const q = new DeletionQueue();
  q.grant("repo-a");
  q.enqueue("b-1", "repo-a", "lab-a", "session_traces", 10, 1);
  q.mark_sent("b-1", 2);
  const [, , first] = q.revoke("repo-a", 3, ["session_traces"]);
  assert.equal(first.length, 1);
  assert.equal(q.requests.get(first[0]!)!.record_count, 10);

  // Epoch is still active after a scoped revoke; another batch for
  // the same lab/scope is sent.
  q.enqueue("b-2", "repo-a", "lab-a", "session_traces", 20, 4);
  q.mark_sent("b-2", 5);

  const [, , second] = q.revoke("repo-a", 6);
  assert.equal(second.length, 1);
  const req = q.requests.get(second[0]!)!;
  assert.equal(req.record_count, 20);
  assert.equal(req.batch_count, 1);
  assert.equal(q.aggregate_report(6).records_pending_deletion, 30);
});

test("repeat scoped revokes never double-request the same batch", () => {
  const q = new DeletionQueue();
  q.grant("repo-a");
  q.enqueue("b-1", "repo-a", "lab-a", "tool_calls", 4, 1);
  q.mark_sent("b-1", 2);
  assert.equal(q.revoke("repo-a", 3, ["tool_calls"])[2].length, 1);
  assert.deepEqual(q.revoke("repo-a", 4, ["tool_calls"]), [0, 0, []]);
  assert.deepEqual(q.revoke("repo-a", 5)[2], []);
  assert.equal(q.requests.size, 1);
});
