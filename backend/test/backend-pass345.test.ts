// PASS 345 selective (nordicnode0012@gmail.com Space59 tar
// 12ab165e, crosscheck 8fbea8fd, observe 9e274eed; repo-native,
// not verbatim): D1 alert raise/gate/ack bounded like observe.
import assert from "node:assert/strict";
import test from "node:test";
import { createD1AlertStore, type Alert } from "../src/alerts.ts";

const alert: Alert = {
  kind: "provider_cap_exceeded", severity: "critical",
  source: "provider_deepseek", scope: "deepseek",
  payload: { used_micro_usd: 1, cap_micro_usd: 0 },
};

function hungDb(rejectLate = false) {
  const hang = () => new Promise((_, reject) => {
    if (rejectLate) setTimeout(() => reject(new Error("late")), 30);
  });
  return {
    prepare: () => ({
      bind: () => ({ run: hang, all: hang, first: hang }),
    }),
  } as never;
}

test("hung D1 raise/gate/ack time out fail-closed", async () => {
  const store = createD1AlertStore(hungDb(), () => 1, {
    observeTimeoutMs: 5,
  });
  await assert.rejects(store.raise(alert), /alert_op_timed_out/);
  await assert.rejects(store.paidGateBlocked(), /alert_op_timed_out/);
  await assert.rejects(
    store.ack("k", "hal", "seen"), /alert_op_timed_out/);
});

test("late D1 rejection after timeout is swallowed", async () => {
  const store = createD1AlertStore(hungDb(true), () => 1, {
    observeTimeoutMs: 5,
  });
  await assert.rejects(store.paidGateBlocked(), /alert_op_timed_out/);
  await new Promise((r) => setTimeout(r, 60));
});

test("junk ack still refused without touching D1", async () => {
  const store = createD1AlertStore(hungDb(), () => 1, {
    observeTimeoutMs: 5,
  });
  assert.equal(await store.ack("k", "mallory", "x"), false);
});
